import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import sharp from "sharp";
import { authOptions } from "@/lib/auth";
import dbConnect from "@/lib/dbConnect";
import { ImageFile } from "@/lib/models";
import { COMPANY_LINK_RULES } from "@/lib/companyLinks";
import { composeNewsPoster } from "@/lib/newsImageComposer";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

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

async function fetchImageBufferSafely(url: string, minDim = 32): Promise<Buffer | null> {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) return null;

    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });

    if (!res.ok) return null;

    const contentType = (res.headers.get("content-type") || "").toLowerCase();

    // If the admin pasted a publisher article or website URL instead of a direct image URL,
    // prioritize official publisher logo from JSON-LD (NewsMediaOrganization/Organization/publisher.logo)
    // before falling back to apple-touch-icon / favicon / og:image.
    if (contentType.includes("text/html")) {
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
        html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1],
      ].filter(Boolean) as string[];

      for (const relHref of Array.from(new Set(candidateMatches))) {
        try {
          const absUrl = new URL(relHref, parsed.origin).toString();
          const extracted = await fetchImageBufferSafely(absUrl, minDim);
          if (extracted) return extracted;
        } catch {
          // try next candidate
        }
      }
      return null;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100 || buf.length > 10 * 1024 * 1024) return null;

    const meta = await sharp(buf, { density: 300 }).metadata();
    if (!meta.width || !meta.height || meta.width < minDim || meta.height < minDim) {
      return null;
    }
    return buf;
  } catch {
    return null;
  }
}

/**
 * Resolves a collaborator publisher's logo from:
 * 1) Uploaded MongoDB ImageFile (/api/images/<id>)
 * 2) Local public/ asset path (/...)
 * 3) Base64 data URI
 * 4) Direct image URL or publisher website URL
 * 5) Auto-lookup from COMPANY_LINK_RULES / sourceUrl favicon if only Publisher Name was entered
 */
async function resolveCollaboratorLogoBuffer(params: {
  collaboratorLogo?: string;
  collaboratorName?: string;
  sourceUrl?: string;
  requestOrigin?: string;
}): Promise<Buffer | null> {
  const rawLogo = (params.collaboratorLogo || "").trim();
  const collabName = (params.collaboratorName || "").trim();

  // 1. MongoDB stored image (/api/images/<24-hex-id>)
  const apiImgMatch = rawLogo.match(/^\/api\/images\/([a-f0-9]{24})/i);
  if (apiImgMatch) {
    try {
      await dbConnect();
      const doc = await ImageFile.findById(apiImgMatch[1]).lean();
      if (doc && (doc as any).data) {
        const rawData = (doc as any).data;
        return Buffer.isBuffer(rawData)
          ? rawData
          : Buffer.from(rawData.buffer || rawData);
      }
    } catch {
      return null;
    }
  }

  // 2. Local public/ asset path (fetched from same origin so Vercel serverless NFT
  // does not trace the entire 80MB+ public/ folder into this API function)
  if (rawLogo.startsWith("/") && !rawLogo.startsWith("//") && !rawLogo.includes("..")) {
    const baseOrigin = params.requestOrigin || "https://www.amaconnect.in";
    try {
      const assetUrl = new URL(rawLogo, baseOrigin);
      if (assetUrl.origin === new URL(baseOrigin).origin) {
        const res = await fetch(assetUrl.toString(), {
          signal: AbortSignal.timeout(8000),
          redirect: "error",
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length >= 100 && buf.length <= 10 * 1024 * 1024) {
            const meta = await sharp(buf, { density: 300 }).metadata();
            if (meta.width && meta.height && meta.width >= 32 && meta.height >= 32) {
              return buf;
            }
          }
        }
      }
    } catch {
      // fall through cleanly to other resolution strategies
    }
  }

  // 3. Base64 data URI
  if (rawLogo.startsWith("data:image/")) {
    const parts = rawLogo.split(",");
    if (parts.length === 2) {
      try {
        return Buffer.from(parts[1], "base64");
      } catch {
        return null;
      }
    }
  }

  // 4. Direct remote URL (or publisher webpage URL)
  if (/^https?:\/\//i.test(rawLogo)) {
    const fetched = await fetchImageBufferSafely(rawLogo, 32);
    if (fetched) return fetched;
  }

  // 5. Auto-discover from known publisher/company registry or sourceUrl when only Publisher Name is given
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
      // Try exact article/page URL first (extracts JSON-LD NewsMediaOrganization logo),
      // then site origin, then high-res favicon
      const fromPage = await fetchImageBufferSafely(domainUrl, 48);
      if (fromPage) return fromPage;

      const origin = new URL(domainUrl).origin;
      if (origin !== domainUrl) {
        const fromSite = await fetchImageBufferSafely(origin, 48);
        if (fromSite) return fromSite;
      }

      const fromFavicon = await fetchImageBufferSafely(
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=256`,
        48
      );
      if (fromFavicon) return fromFavicon;
    } catch {
      // fall through cleanly to monogram badge fallback in composer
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
): Promise<{ buffer: Buffer | null; isFallback: boolean; warning?: string }> {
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
        signal: AbortSignal.timeout(90000),
      });

      const data = await openAiResponse.json().catch(() => ({}));

      if (openAiResponse.ok) {
        const firstItem = data.data?.[0];
        if (firstItem?.b64_json) {
          return {
            buffer: Buffer.from(firstItem.b64_json, "base64"),
            isFallback: false,
          };
        }
        if (firstItem?.url) {
          const downloaded = await fetchImageBufferSafely(firstItem.url, 128);
          if (downloaded) {
            return { buffer: downloaded, isFallback: false };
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
    const fallbackBuf = await fetchImageBufferSafely(pollinationsUrl, 128);
    if (fallbackBuf) {
      return {
        buffer: fallbackBuf,
        isFallback: true,
        warning: "Used fallback illustration engine with exact AMA Connect poster layout.",
      };
    }
  } catch (err: any) {
    console.warn("[News Image Generator] Pollinations fallback error:", err?.message || err);
  }

  // 3. Guaranteed clean vector fallback inside composeNewsPoster
  return {
    buffer: null,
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
    const [illustrationResult, collaboratorLogoBuffer] = await Promise.all([
      generateTopicIllustration(illustrationPrompt, apiKey),
      isCollaboration
        ? resolveCollaboratorLogoBuffer({
            collaboratorLogo,
            collaboratorName,
            sourceUrl,
            requestOrigin: req.nextUrl.origin,
          })
        : Promise.resolve(null),
    ]);

    // Deterministically composite the 1200x675 clean light/ivory editorial poster card
    const poster = await composeNewsPoster({
      headline: title,
      category,
      illustrationBuffer: illustrationResult.buffer,
      isCollaboration,
      collaboratorName,
      collaboratorLogoBuffer,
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
      collaboratorLogoResolved: Boolean(collaboratorLogoBuffer),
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
