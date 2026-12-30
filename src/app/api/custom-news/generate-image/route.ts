import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import dbConnect from "@/lib/dbConnect";
import { ImageFile } from "@/lib/models";
import { COMPANY_LINK_RULES } from "@/lib/companyLinks";
import {
  composeNewsPoster,
  detectImageBufferInfo,
  inferNewsBadgeFromContent,
  type DetectedImageInfo,
} from "@/lib/newsImageComposer";
import {
  cleanCollaboratorLogoBuffer,
  cleanPersonPhotoBuffer,
} from "@/lib/imageBackgroundCleaner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface ResolvedImageAsset {
  buffer: Buffer;
  mimeType: DetectedImageInfo["mimeType"];
  width: number;
  height: number;
}

const isPrivateHost = (hostname: string) => {
  const h = hostname.toLowerCase();
  return (
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h === "0.0.0.0" ||
    h === "[::1]"
  );
};

/**
 * Validates that an image buffer is a format natively supported by next/og (PNG, JPEG, GIF, SVG).
 * Intentionally avoids importing root `sharp` so it never triggers native binary failures on Vercel
 * or libvips ABI collisions with Next.js's internal `next/og` renderer.
 */
async function normalizeAssetForOg(
  buf: Buffer,
  minDim: number
): Promise<ResolvedImageAsset | null> {
  if (!buf || buf.length < 64 || buf.length > 10 * 1024 * 1024) return null;

  const info = detectImageBufferInfo(buf);
  if (!info || info.width < minDim || info.height < minDim) return null;

  if (info.mimeType === "image/webp") {
    return null;
  }

  return {
    buffer: buf,
    mimeType: info.mimeType,
    width: info.width,
    height: info.height,
  };
}

async function fetchImageAssetSafely(
  url: string,
  minDim = 32,
  depth = 0,
  timeoutMs = 8000,
  allowHtmlLogoDiscovery = true
): Promise<ResolvedImageAsset | null> {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) return null;

    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "image/png,image/jpeg,image/svg+xml,image/gif,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });

    if (!res.ok) return null;

    const contentType = (res.headers.get("content-type") || "").toLowerCase();

    // If the URL points to an HTML page (depth 0 only), optionally discover official publisher logo
    if (contentType.includes("text/html")) {
      if (!allowHtmlLogoDiscovery || depth >= 1) return null;

      const html = await res.text();
      const jsonLdLogoCandidates: string[] = [];
      const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
      let ldMatch: RegExpExecArray | null;

      const collectLogoUrls = (node: any) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(collectLogoUrls);
          return;
        }
        if (Array.isArray(node["@graph"])) node["@graph"].forEach(collectLogoUrls);
        const type = String(node["@type"] || "").toLowerCase();
        if (type.includes("organization") && node.logo) {
          const urlVal = typeof node.logo === "string" ? node.logo : node.logo?.url;
          if (typeof urlVal === "string" && urlVal.trim()) jsonLdLogoCandidates.push(urlVal.trim());
        }
        if (node.publisher?.logo) {
          const urlVal =
            typeof node.publisher.logo === "string"
              ? node.publisher.logo
              : node.publisher.logo?.url;
          if (typeof urlVal === "string" && urlVal.trim()) jsonLdLogoCandidates.push(urlVal.trim());
        }
      };

      while ((ldMatch = ldRegex.exec(html)) !== null) {
        try {
          collectLogoUrls(JSON.parse(ldMatch[1].trim()));
        } catch {
          // ignore malformed JSON-LD
        }
      }

      const candidateMatches = [
        ...jsonLdLogoCandidates,
        html.match(/<link[^>]*rel=["'][^"']*apple-touch-icon[^"']*["'][^>]*href=["']([^"']+)["']/i)?.[1],
        html.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["'][^"']*apple-touch-icon[^"']*["']/i)?.[1],
        html.match(/<link[^>]*rel=["'][^"']*icon[^"']*["'][^>]*href=["']([^"']+)["']/i)?.[1],
        html.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["'][^"']*icon[^"']*["']/i)?.[1],
      ].filter(Boolean) as string[];

      for (const relHref of Array.from(new Set(candidateMatches)).slice(0, 5)) {
        try {
          const absUrl = new URL(relHref, parsed.origin).toString();
          const extracted = await fetchImageAssetSafely(absUrl, minDim, depth + 1, 6000, false);
          if (extracted) return extracted;
        } catch {
          // try next candidate
        }
      }
      return null;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    return await normalizeAssetForOg(buf, minDim);
  } catch {
    return null;
  }
}

/**
 * Shared image asset resolver supporting:
 * 1) Uploaded MongoDB ImageFile (/api/images/<24-hex-id>)
 * 2) Same-origin public asset path (/...) via HTTP (no fs NFT tracing)
 * 3) Base64 data URI
 * 4) Direct remote HTTP(S) image URL
 */
async function resolveDirectImageAsset(params: {
    rawInput?: string;
    requestOrigin?: string;
    minDim?: number;
    allowHtmlLogoDiscovery?: boolean;
  }): Promise<ResolvedImageAsset | null> {
  const raw = (params.rawInput || "").trim();
  if (!raw) return null;
  const minDim = params.minDim ?? 24;

  // 1. MongoDB stored image (/api/images/<24-hex-id>)
  const apiImgMatch = raw.match(/^\/api\/images\/([a-f0-9]{24})/i);
  if (apiImgMatch) {
    try {
      await dbConnect();
      // Do NOT use .lean() here so Mongoose always hydrates `doc.data` as an exact Node Buffer
      const doc = await ImageFile.findById(apiImgMatch[1]);
      if (doc && doc.data) {
        const rawData: any = doc.data;
        const buf = Buffer.isBuffer(rawData)
          ? rawData
          : rawData?.buffer && typeof rawData?.position === "number"
            ? Buffer.from(rawData.buffer.subarray(0, rawData.position))
            : Buffer.from(rawData);
        const asset = await normalizeAssetForOg(buf, minDim);
        if (asset) return asset;
      }
    } catch {
      return null;
    }
  }

  // 2. Same-origin public asset path (/...) fetched via HTTP (no fs NFT tracing)
    if (raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("..")) {
      const baseOrigin = params.requestOrigin || "https://www.amaconnect.in";
      try {
        const assetUrl = new URL(raw, baseOrigin);
        if (assetUrl.origin === new URL(baseOrigin).origin) {
          const res = await fetch(assetUrl.toString(), {
            signal: AbortSignal.timeout(7000),
            redirect: "error",
          });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            const asset = await normalizeAssetForOg(buf, minDim);
            if (asset) return asset;
          }
        }
      } catch {
        // fall through cleanly
      }
    }

    // 3. Base64 data URI
      if (raw.startsWith("data:image/")) {
        const parts = raw.split(",");
        if (parts.length === 2) {
          try {
            const buf = Buffer.from(parts[1], "base64");
            const asset = await normalizeAssetForOg(buf, minDim);
            if (asset) return asset;
          } catch {
            return null;
          }
        }
      }

        // 4. Direct remote URL
        if (/^https?:\/\//i.test(raw)) {
          const fetched = await fetchImageAssetSafely(
            raw,
            Math.max(minDim, 32),
            0,
            8000,
            Boolean(params.allowHtmlLogoDiscovery)
          );
          if (fetched) return fetched;
        }

        return null;
      }

      /**
       * Resolves a collaborator publisher's logo from direct upload/URL or auto-discovery
       * via COMPANY_LINK_RULES / sourceUrl (JSON-LD -> icons -> high-res favicon).
       */
      async function resolveCollaboratorLogo(params: {
        collaboratorLogo?: string;
        collaboratorName?: string;
        sourceUrl?: string;
        requestOrigin?: string;
      }): Promise<ResolvedImageAsset | null> {
        const direct = await resolveDirectImageAsset({
          rawInput: params.collaboratorLogo,
          requestOrigin: params.requestOrigin,
          minDim: 24,
          allowHtmlLogoDiscovery: true,
        });
        if (direct) return direct;

        const collabName = (params.collaboratorName || "").trim();
        let domainUrl = "";
        if (collabName) {
          const matchedRule = COMPANY_LINK_RULES.find(
            (r) =>
              r.name.toLowerCase() === collabName.toLowerCase() ||
              r.pattern.test(collabName)
          );
          if (matchedRule) {
            domainUrl = matchedRule.url;
          }
        }
        if (!domainUrl && params.sourceUrl && /^https?:\/\//i.test(params.sourceUrl)) {
          domainUrl = params.sourceUrl;
        }

        if (domainUrl) {
          try {
            const hostname = new URL(domainUrl).hostname;
            const fromPage = await fetchImageAssetSafely(domainUrl, 48, 0, 6000, true);
            if (fromPage) return fromPage;

            const origin = new URL(domainUrl).origin;
            if (origin !== domainUrl) {
              const fromSite = await fetchImageAssetSafely(origin, 48, 0, 6000, true);
              if (fromSite) return fromSite;
            }

            const fromFavicon = await fetchImageAssetSafely(
              `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=256`,
              48,
              1,
        5000,
              false
            );
            if (fromFavicon) return fromFavicon;
          } catch {
            // fall through cleanly to monogram badge in composer
          }
        }

        return null;
      }

      function buildTopicIllustrationPrompt(params: {
        title: string;
        description?: string;
        category?: string;
        customVisualPrompt?: string;
      }): string {
        const topicContext = [
          params.customVisualPrompt && `Primary visual direction: ${params.customVisualPrompt}`,
          params.title && `News topic: "${params.title}"`,
          params.description && `Context: "${params.description.slice(0, 260)}"`,
          params.category && `Domain: ${params.category}`,
        ]
          .filter(Boolean)
          .join(". ");

        return [
          `Clean modern editorial news illustration strictly representing this exact topic: ${topicContext}.`,
          `Style: Crisp flat-shaded editorial vector art on a soft warm ivory/cream background (#FAF6EE).`,
          `Color palette MUST strictly use Dark Mocha Brown (#30261C), Regal Ochre Gold (#C9A227 / #D4AF37), warm amber, terracotta, and ivory highlights. NO harsh neon blue colors.`,
          `Composition: Single cohesive, centered symbolic visual metaphor strictly matched to the exact news topic with generous clean ivory breathing margin around all four edges so NO part of the subject is ever cropped or cut off.`,
          `CRITICAL HARD NEGATIVE RULES: STRICTLY NO TEXT, NO WORDS, NO LETTERS, NO NUMBERS, NO TYPOGRAPHY, NO HEADLINES, NO LOGOS, NO WATERMARKS, NO SIGNATURES, NO "AMA LEGAL SOLUTIONS" ANYWHERE IN THE ARTWORK. Pure visual illustration only.`,
        ].join(" ");
      }

      async function generateTopicIllustration(
        prompt: string,
        apiKey?: string
      ): Promise<{ asset: ResolvedImageAsset | null; isFallback: boolean; warning?: string }> {
        // 1. Primary: OpenAI gpt-image-2 (1024x1024 exact 1:1 square for zero-crop framing)
        if (apiKey) {
          try {
            console.log(
              `[News Image Generator] Requesting gpt-image-2 topic illustration: "${prompt.slice(0, 120)}..."`
            );
            const openAiResponse = await fetch("https://api.openai.com/v1/images/generations", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify({
                model: "gpt-image-2",
                prompt,
                n: 1,
                size: "1024x1024",
              }),
              signal: AbortSignal.timeout(55000),
            });

            const data = await openAiResponse.json().catch(() => ({}));

            if (openAiResponse.ok) {
              const firstItem = data.data?.[0];
              if (firstItem?.b64_json) {
                const asset = await normalizeAssetForOg(
                  Buffer.from(firstItem.b64_json, "base64"),
                  128
                );
                if (asset) {
                  return { asset, isFallback: false };
                }
              }
              if (firstItem?.url) {
                const downloaded = await fetchImageAssetSafely(firstItem.url, 128, 1, 15000, false);
                if (downloaded) {
                  return { asset: downloaded, isFallback: false };
                }
              }
            } else {
              console.warn(
                `[News Image Generator] gpt-image-2 notice: ${data.error?.message || openAiResponse.status}`
              );
            }
          } catch (err: any) {
            console.warn("[News Image Generator] OpenAI illustration error:", err?.message || err);
          }
        }

        // 2. Fallback: Pollinations.ai clean text-free illustration
        try {
          const shortPrompt = encodeURIComponent(
            `clean modern editorial vector illustration with zero text and zero logos, warm ivory mocha brown and ochre gold palette, centered subject, representing: ${prompt.slice(0, 220)}`
          );
          const pollinationsUrl = `https://image.pollinations.ai/prompt/${shortPrompt}?width=1024&height=1024&nologo=true&seed=${Math.floor(Math.random() * 1000000)}`;
          const fallbackAsset = await fetchImageAssetSafely(pollinationsUrl, 128, 1, 15000, false);
          if (fallbackAsset) {
            return {
              asset: fallbackAsset,
              isFallback: true,
              warning: "Used fallback illustration engine with exact AMA Connect poster layout.",
            };
          }
        } catch (err: any) {
          console.warn("[News Image Generator] Pollinations fallback error:", err?.message || err);
        }

        // 3. Guaranteed clean vector fallback inside composeNewsPoster
        return {
          asset: null,
          isFallback: true,
          warning: "Used clean AMA Connect vector emblem with exact headline and branding.",
        };
      }

      /**
       * Strictly determines a short, accurate 1-2 word topic badge for the news poster.
       * Uses instant deterministic classification first; if no narrow topic matched and an
       * OpenAI API key is configured, runs a fast 3.5s micro-classifier so badges NEVER show
       * mismatched "LEGAL UPDATES" on Markets, Entertainment, Sports, Aviation, Healthcare, etc.
       */
      async function resolveStrictNewsBadge(params: {
        title: string;
        description: string;
        category: string;
        explicitBadge?: string;
        skipAiBadge?: boolean;
        apiKey?: string;
      }): Promise<string> {
        const cleanedExplicit = (params.explicitBadge || "")
          .replace(/["'`\n\r.]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .toUpperCase();
        if (cleanedExplicit.length >= 2) {
          return cleanedExplicit.slice(0, 24);
        }

        const inferred = inferNewsBadgeFromContent(
          params.title,
          params.description,
          params.category
        );
        if (inferred.isSpecificMatch || params.skipAiBadge) {
          return inferred.label;
        }

        if (params.apiKey) {
          try {
            const res = await fetch("https://api.openai.com/v1/chat/completions", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${params.apiKey}`,
              },
              body: JSON.stringify({
                model: "gpt-6-luna",
                max_completion_tokens: 24,
                messages: [
                  {
                    role: "system",
                    content:
                      "Return ONLY a concise 1-to-2 word uppercase news section badge (max 20 chars, plain text, no quotes or punctuation) that strictly matches the news topic. Examples: COMMODITIES, MARKETS, ENTERTAINMENT, SPORTS, LAW FIRM NEWS, DEAL STREET, SUPREME COURT, HIGH COURT, REGULATORY, TECH & AI, AVIATION, HEALTHCARE, WORLD NEWS, REAL ESTATE, TAX & GST, CORPORATE, CRIMINAL LAW. Never output LEGAL UPDATES unless the story is genuinely about a general legal update.",
                  },
                  {
                    role: "user",
                    content: `Headline: ${params.title}\nSummary: ${params.description.slice(0, 260)}`,
                  },
                ],
              }),
              signal: AbortSignal.timeout(3500),
            });

            if (res.ok) {
              const data = await res.json().catch(() => ({}));
              const raw = String(data?.choices?.[0]?.message?.content || "")
                .replace(/["'`\n\r.]+/g, " ")
                .replace(/\s+/g, " ")
                .trim()
                .toUpperCase();
              if (raw.length >= 3 && raw.length <= 24) {
                return raw;
              }
            }
          } catch {
            // Fall through cleanly to deterministic badge
          }
        }

        return inferred.label;
      }

      export async function POST(req: NextRequest) {
        const session = await getServerSession(authOptions);
        if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const apiKey = process.env.HELLO_DROP_CHOO || process.env.OPENAI_API_KEY;

        try {
          const body = await req.json().catch(() => ({}));
          const title = typeof body.title === "string" ? body.title.trim() : "";
          const rawDescription = typeof body.description === "string" ? body.description.trim() : "";
          const rawArticleText = typeof body.articleText === "string" ? body.articleText.trim() : "";
          const description = rawDescription || rawArticleText;
          const category =
            typeof body.category === "string" && body.category.trim()
              ? body.category.trim()
              : "Legal Updates";
          const customVisualPrompt =
            typeof body.customVisualPrompt === "string" ? body.customVisualPrompt.trim() : "";
          const imageMode = body.imageMode === "standalone" ? "standalone" : "poster";
          const explicitBadge = typeof body.badgeLabel === "string" ? body.badgeLabel.trim() : "";
          const skipAiBadge = Boolean(body.skipAiBadge);
          const layoutVariant =
            body.layoutVariant === "article_spotlight"
              ? "article_spotlight"
              : body.layoutVariant === "article_split"
                ? "article_split"
                : "auto";
          const authorName =
            typeof body.authorName === "string" ? body.authorName.trim() : "";
          const rawPersonCount = Number(body.personCount);
          const personNames: string[] = Array.isArray(body.personNames)
            ? body.personNames.map((n: unknown) => String(n || "").trim())
            : [];
          const personCount = Math.max(
            1,
            Math.round(rawPersonCount || personNames.filter(Boolean).length || 1)
          );

          const baseImage = typeof body.baseImage === "string" ? body.baseImage.trim() : "";
          const isCollaboration = Boolean(body.isCollaboration);
          const collaboratorName =
            typeof body.collaboratorName === "string" ? body.collaboratorName.trim() : "";
          const collaboratorLogo =
            typeof body.collaboratorLogo === "string" ? body.collaboratorLogo.trim() : "";
          const sourceUrl =
            typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";

          if (imageMode === "standalone") {
            if (!customVisualPrompt && !title) {
              return NextResponse.json(
                { error: "Please enter an image prompt or article Headline before generating an AI image." },
                { status: 400 }
              );
            }

            const standalonePrompt = buildTopicIllustrationPrompt({
              title,
              description,
              category,
              customVisualPrompt,
            });
            const standaloneResult = await generateTopicIllustration(standalonePrompt, apiKey);

            if (!standaloneResult.asset) {
              return NextResponse.json(
                { error: "Failed to generate standalone AI image. Please refine your prompt and try again." },
                { status: 502 }
              );
            }

            await dbConnect();
            const ext = standaloneResult.asset.mimeType === "image/jpeg" ? "jpg" : "png";
            const savedStandalone = await new ImageFile({
              filename: `article-ai-${Date.now()}.${ext}`,
              contentType: standaloneResult.asset.mimeType,
              data: standaloneResult.asset.buffer,
              created: new Date(),
            }).save();

            return NextResponse.json({
              success: true,
              imageUrl: `/api/images/${savedStandalone._id}`,
              width: standaloneResult.asset.width,
              height: standaloneResult.asset.height,
              layoutMode: "standalone",
              isFallback: standaloneResult.isFallback,
              warning: standaloneResult.warning,
            });
          }

          if (!title && layoutVariant !== "article_spotlight") {
            return NextResponse.json(
              { error: "Please enter or generate the news Headline (Title) before generating the news image." },
              { status: 400 }
            );
          }

          if (
            layoutVariant === "article_spotlight" &&
            !baseImage &&
            !title &&
            !customVisualPrompt &&
            personNames.every((n) => !n)
          ) {
            return NextResponse.json(
              { error: "Please upload a person photo or enter person details before generating the article image." },
              { status: 400 }
            );
          }

          if (isCollaboration && !collaboratorName && !collaboratorLogo) {
            return NextResponse.json(
              {
                error:
                  "Please upload/paste a Collaborator Logo or enter the Publisher Name when Collaboration mode is enabled.",
              },
              { status: 400 }
            );
          }

          const effectiveCollaboration = Boolean(
            isCollaboration && (collaboratorName || collaboratorLogo)
          );

          // Step 1: Resolve optional base photo, collaborator logo, and strict news-specific badge in parallel
          const [rawBaseImageAsset, rawCollaboratorLogoAsset, badgeLabel] = await Promise.all([
            baseImage
              ? resolveDirectImageAsset({
                  rawInput: baseImage,
                  requestOrigin: req.nextUrl.origin,
                  minDim: 64,
                  allowHtmlLogoDiscovery: false,
                })
              : Promise.resolve(null),
            effectiveCollaboration
              ? resolveCollaboratorLogo({
                  collaboratorLogo,
                  collaboratorName,
                  sourceUrl,
                  requestOrigin: req.nextUrl.origin,
                })
              : Promise.resolve(null),
            resolveStrictNewsBadge({
              title,
              description,
              category,
              explicitBadge,
              skipAiBadge,
              apiKey,
            }),
          ]);

          // Step 1B: Merge backgrounds seamlessly with poster #FFFFFF canvas (strip studio/box tints
          // on person photos & logos, and recolor white-on-color logos cleanly to dark #1E1711).
          const shouldCleanBasePhoto =
            layoutVariant === "article_spotlight" || layoutVariant === "article_split";

          const [baseImageAsset, collaboratorLogoAsset] = await Promise.all([
            rawBaseImageAsset && shouldCleanBasePhoto
              ? cleanPersonPhotoBuffer(
                  rawBaseImageAsset.buffer,
                  rawBaseImageAsset.mimeType,
                  apiKey
                )
              : Promise.resolve(rawBaseImageAsset),
            rawCollaboratorLogoAsset
              ? cleanCollaboratorLogoBuffer(
                  rawCollaboratorLogoAsset.buffer,
                  rawCollaboratorLogoAsset.mimeType
                )
              : Promise.resolve(null),
          ]);

          const warnings: string[] = [];
          if (baseImage && !baseImageAsset) {
            warnings.push(
              "Provided base photo could not be decoded (please upload PNG/JPEG); generated clean editorial poster instead."
            );
          }

          // Step 2: Generate AI topic visual ONLY for Mode 3 (no base photo & no collaborator).
          let illustrationResult: {
            asset: ResolvedImageAsset | null;
            isFallback: boolean;
            warning?: string;
          } = { asset: null, isFallback: false };

          const needsTopicIllustration = !baseImageAsset && !effectiveCollaboration;
          if (needsTopicIllustration) {
            const illustrationPrompt = buildTopicIllustrationPrompt({
              title,
              description,
              category: badgeLabel || category,
              customVisualPrompt,
            });
            illustrationResult = await generateTopicIllustration(illustrationPrompt, apiKey);
            if (illustrationResult.warning) {
              warnings.push(illustrationResult.warning);
            }
          }

          // Step 3: Deterministically composite the 1200x675 poster via next/og
          const poster = await composeNewsPoster({
            headline: title || personNames.filter(Boolean).join(" & ") || "AMA Connect",
            subtitle: description,
            category,
            badgeLabel,
            layoutVariant,
            authorName,
            personCount,
            personNames,
            baseImageBuffer: baseImageAsset?.buffer ?? null,
            baseImageMimeType: baseImageAsset?.mimeType,
            baseImageWidth: baseImageAsset?.width,
            baseImageHeight: baseImageAsset?.height,
            illustrationBuffer: illustrationResult.asset?.buffer ?? null,
            illustrationMimeType: illustrationResult.asset?.mimeType,
            isCollaboration: effectiveCollaboration,
            collaboratorName,
            collaboratorLogoBuffer: collaboratorLogoAsset?.buffer ?? null,
            collaboratorLogoMimeType: collaboratorLogoAsset?.mimeType,
            collaboratorLogoWidth: collaboratorLogoAsset?.width,
            collaboratorLogoHeight: collaboratorLogoAsset?.height,
          });

          // Step 4: Save permanently to MongoDB ImageFile collection
          await dbConnect();
          const savedImage = await new ImageFile({
            filename: `news-poster-${Date.now()}.png`,
            contentType: poster.contentType,
            data: poster.buffer,
            created: new Date(),
          }).save();

          return NextResponse.json({
            success: true,
            imageUrl: `/api/images/${savedImage._id}`,
            width: poster.width,
            height: poster.height,
            layoutMode: poster.layoutMode,
            badgeLabel: poster.badgeLabel,
            baseImageUsed: Boolean(baseImageAsset),
            isCollaboration: effectiveCollaboration,
            collaboratorLogoResolved: Boolean(collaboratorLogoAsset),
            isFallback: illustrationResult.isFallback,
            warning: warnings.length > 0 ? warnings.join(" ") : undefined,
          });
        } catch (error: any) {
          console.error("[News Image Generator] Error:", error);
          return NextResponse.json(
            { error: error.message || "Failed to generate news image" },
            { status: 500 }
          );
        }
      }
