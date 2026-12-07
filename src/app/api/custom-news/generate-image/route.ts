import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import dbConnect from "@/lib/dbConnect";
import { ImageFile } from "@/lib/models";
import { COMPANY_LINK_RULES } from "@/lib/companyLinks";
import {
  composeNewsPoster,
  detectImageBufferInfo,
  type DetectedImageInfo,
} from "@/lib/newsImageComposer";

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
 * Ensures any WebP buffer is converted to PNG only if sharp is loadable on this runtime;
 * otherwise returns null so next/og (which natively accepts PNG/JPEG/GIF/SVG) never fails.
 */
async function normalizeAssetForOg(
  buf: Buffer,
  minDim: number
): Promise<ResolvedImageAsset | null> {
  if (!buf || buf.length < 64 || buf.length > 10 * 1024 * 1024) return null;

  const info = detectImageBufferInfo(buf);
  if (!info || info.width < minDim || info.height < minDim) return null;

  if (info.mimeType === "image/webp") {
    try {
      const sharpMod = (await import("sharp")).default;
      const converted = await sharpMod(buf).png().toBuffer();
      const pngInfo = detectImageBufferInfo(converted);
      if (pngInfo && pngInfo.width >= minDim && pngInfo.height >= minDim) {
        return {
          buffer: converted,
          mimeType: pngInfo.mimeType,
          width: pngInfo.width,
          height: pngInfo.height,
        };
      }
    } catch {
      // sharp unavailable on this serverless runtime; skip WebP cleanly
      return null;
    }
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
  timeoutMs = 8000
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

    // If the URL points to an HTML page (depth 0 only), discover official publisher logo
    if (contentType.includes("text/html")) {
      if (depth >= 1) return null;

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
          const extracted = await fetchImageAssetSafely(absUrl, minDim, depth + 1, 6000);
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
 * Resolves a collaborator publisher's logo from:
 * 1) Uploaded MongoDB ImageFile (/api/images/<id>)
 * 2) Same-origin public asset path (/...)
 * 3) Base64 data URI
 * 4) Direct image URL or publisher webpage URL
 * 5) Auto-lookup from COMPANY_LINK_RULES or sourceUrl (JSON-LD / icons / high-res favicon)
 */
async function resolveCollaboratorLogo(params: {
  collaboratorLogo?: string;
  collaboratorName?: string;
  sourceUrl?: string;
  requestOrigin?: string;
}): Promise<ResolvedImageAsset | null> {
  const rawLogo = (params.collaboratorLogo || "").trim();
  const collabName = (params.collaboratorName || "").trim();

  // 1. MongoDB stored image (/api/images/<24-hex-id>)
  const apiImgMatch = rawLogo.match(/^\/api\/images\/([a-f0-9]{24})/i);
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
        const asset = await normalizeAssetForOg(buf, 24);
        if (asset) return asset;
      }
    } catch {
      return null;
    }
  }

  // 2. Same-origin public asset path (/...) fetched via HTTP (no fs NFT tracing)
  if (rawLogo.startsWith("/") && !rawLogo.startsWith("//") && !rawLogo.includes("..")) {
    const baseOrigin = params.requestOrigin || "https://www.amaconnect.in";
    try {
      const assetUrl = new URL(rawLogo, baseOrigin);
      if (assetUrl.origin === new URL(baseOrigin).origin) {
        const res = await fetch(assetUrl.toString(), {
          signal: AbortSignal.timeout(6000),
          redirect: "error",
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const asset = await normalizeAssetForOg(buf, 24);
          if (asset) return asset;
        }
      }
    } catch {
      // fall through cleanly
    }
  }

  // 3. Base64 data URI
  if (rawLogo.startsWith("data:image/")) {
    const parts = rawLogo.split(",");
    if (parts.length === 2) {
      try {
        const buf = Buffer.from(parts[1], "base64");
        const asset = await normalizeAssetForOg(buf, 24);
        if (asset) return asset;
      } catch {
        return null;
      }
    }
  }

  // 4. Direct remote URL (image or publisher webpage)
  if (/^https?:\/\//i.test(rawLogo)) {
    const fetched = await fetchImageAssetSafely(rawLogo, 32, 0, 7000);
    if (fetched) return fetched;
  }

  // 5. Auto-discover from known publisher/company registry or sourceUrl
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
      const fromPage = await fetchImageAssetSafely(domainUrl, 48, 0, 6000);
      if (fromPage) return fromPage;

      const origin = new URL(domainUrl).origin;
      if (origin !== domainUrl) {
        const fromSite = await fetchImageAssetSafely(origin, 48, 0, 6000);
        if (fromSite) return fromSite;
      }

      const fromFavicon = await fetchImageAssetSafely(
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=256`,
        48,
        1,
        5000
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
    params.title && `News topic: "${params.title}"`,
    params.description && `Context: "${params.description.slice(0, 260)}"`,
    params.category && `Legal domain: ${params.category}`,
    params.customVisualPrompt && `Visual direction: ${params.customVisualPrompt}`,
  ]
    .filter(Boolean)
    .join(". ");

  return [
    `Clean modern editorial legal illustration strictly representing this exact topic: ${topicContext}.`,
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
          const downloaded = await fetchImageAssetSafely(firstItem.url, 128, 1, 15000);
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
    const fallbackAsset = await fetchImageAssetSafely(pollinationsUrl, 128, 1, 15000);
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

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const apiKey = process.env.HELLO_DROP_CHOO || process.env.OPENAI_API_KEY;

  try {
    const body = await req.json().catch(() => ({}));
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const category =
      typeof body.category === "string" && body.category.trim()
        ? body.category.trim()
        : "Legal Updates";
    const customVisualPrompt =
      typeof body.customVisualPrompt === "string" ? body.customVisualPrompt.trim() : "";

    const isCollaboration = Boolean(body.isCollaboration);
    const collaboratorName =
      typeof body.collaboratorName === "string" ? body.collaboratorName.trim() : "";
    const collaboratorLogo =
      typeof body.collaboratorLogo === "string" ? body.collaboratorLogo.trim() : "";
    const sourceUrl =
      typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";

    if (!title) {
      return NextResponse.json(
        { error: "Please enter or generate the news Headline (Title) before generating the news image." },
        { status: 400 }
      );
    }

    if (isCollaboration && !collaboratorName) {
      return NextResponse.json(
        { error: "Please enter the Collaborator Publisher Name when Collaboration mode is enabled." },
        { status: 400 }
      );
    }

    const illustrationPrompt = buildTopicIllustrationPrompt({
      title,
      description,
      category,
      customVisualPrompt,
    });

    // Run topic illustration generation & collaborator logo resolution in parallel
    const [illustrationResult, collaboratorLogoAsset] = await Promise.all([
      generateTopicIllustration(illustrationPrompt, apiKey),
      isCollaboration
        ? resolveCollaboratorLogo({
            collaboratorLogo,
            collaboratorName,
            sourceUrl,
            requestOrigin: req.nextUrl.origin,
          })
        : Promise.resolve(null),
    ]);

    // Deterministically composite the 1200x675 clean light/ivory editorial poster card via next/og
    const poster = await composeNewsPoster({
      headline: title,
      category,
      illustrationBuffer: illustrationResult.asset?.buffer ?? null,
      illustrationMimeType: illustrationResult.asset?.mimeType,
      isCollaboration,
      collaboratorName,
      collaboratorLogoBuffer: collaboratorLogoAsset?.buffer ?? null,
      collaboratorLogoMimeType: collaboratorLogoAsset?.mimeType,
      collaboratorLogoWidth: collaboratorLogoAsset?.width,
      collaboratorLogoHeight: collaboratorLogoAsset?.height,
    });

    // Save permanently to MongoDB ImageFile collection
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
      isCollaboration,
      collaboratorLogoResolved: Boolean(collaboratorLogoAsset),
      isFallback: illustrationResult.isFallback,
      warning: illustrationResult.warning,
    });
  } catch (error: any) {
    console.error("[News Image Generator] Error:", error);
    return NextResponse.json(
      { error: error.message || "Failed to generate news image" },
      { status: 500 }
    );
  }
}
