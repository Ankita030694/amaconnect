import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import OpenAI from "openai";
import dbConnect from "@/lib/dbConnect";
import { CustomNews } from "@/lib/models";
import { sanitizeHtml, slugify } from "@/lib/sanitizeHtml";
import { injectCompanyWebsiteLinks } from "@/lib/companyLinks";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 300;

const PRIMARY_MODEL = "gpt-6.1-sol";
const HELPER_MODEL = "gpt-6-luna";

// Below this many characters of admin-supplied/scraped text we treat the input as a short
// topic or headline and run web search so the AI only reports verified facts.
const MIN_SOURCE_CHARS = 600;
const MIN_PARAGRAPHS = 3;
const MAX_PARAGRAPHS = 4;
const MAX_TARGET_WORDS = 280;
const MAX_URLS = 4;
const MAX_FETCHED_CHARS = 30000;

const ALLOWED_SPECIFIC_CATEGORIES = [
  "Legal Updates",
  "Supreme Court",
  "High Court",
  "Legislation",
  "Corporate",
  "Criminal",
] as const;

const ALLOWED_CATEGORY_SET = new Set<string>(ALLOWED_SPECIFIC_CATEGORIES);

const sanitizeText = (txt: string) =>
  (txt || "")
    .replace(/\u2014/g, "-")
    .replace(/\u2013/g, "-")
    .replace(/—/g, "-")
    .replace(/&amp;amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');

const stripHtmlToText = (html: string) =>
  html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Extracts structured article content from JSON-LD (<script type="application/ld+json">)
 * used by Bar & Bench, LiveLaw, Indian Express, The Hindu, etc., before scripts are stripped.
 */
function extractJsonLdArticle(html: string): string {
  const blocks: string[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  const inspectNode = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(inspectNode);
      return;
    }
    if (node["@graph"] && Array.isArray(node["@graph"])) {
      node["@graph"].forEach(inspectNode);
    }
    const type = String(node["@type"] || "").toLowerCase();
    if (
      type.includes("article") ||
      type.includes("newsarticle") ||
      type.includes("reportage") ||
      node.articleBody
    ) {
      const headline = node.headline || node.name || "";
      const description = node.description || "";
      const author = Array.isArray(node.author)
        ? node.author.map((a: any) => a?.name || a).filter(Boolean).join(", ")
        : node.author?.name || "";
      const datePublished = node.datePublished || "";
      const section = node.articleSection || "";
      const body = node.articleBody || "";
      if (body || headline) {
        blocks.push(
          [
            headline && `HEADLINE: ${stripHtmlToText(String(headline))}`,
            description && `SUBHEADLINE / STANDFIRST: ${stripHtmlToText(String(description))}`,
            author && `AUTHOR: ${stripHtmlToText(String(author))}`,
            datePublished && `PUBLISHED: ${datePublished}`,
            section && `SECTION: ${section}`,
            body && `FULL ARTICLE BODY:\n${stripHtmlToText(String(body))}`,
          ]
            .filter(Boolean)
            .join("\n")
        );
      }
    }
  };

  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      inspectNode(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  return blocks.join("\n\n");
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

async function fetchArticleText(url: string): Promise<string | null> {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) return null;

    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(15000),
      redirect: "follow",
    });
    if (!res.ok) return null;
    const html = await res.text();
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() || "";
    const metaDesc =
      html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ||
      html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["']/i)?.[1] ||
      "";
    const jsonLdText = extractJsonLdArticle(html);
    const bodyText = stripHtmlToText(html).slice(0, MAX_FETCHED_CHARS);

    const combined = [
      `SOURCE URL: ${url}`,
      title && `PAGE TITLE: ${stripHtmlToText(title)}`,
      metaDesc && `META DESCRIPTION: ${stripHtmlToText(metaDesc)}`,
      jsonLdText && `STRUCTURED ARTICLE DATA:\n${jsonLdText}`,
      bodyText && `PAGE TEXT:\n${bodyText}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    if (combined.length < 300) return null;
    return combined.slice(0, MAX_FETCHED_CHARS + 8000);
  } catch {
    return null;
  }
}

const countWords = (html: string) =>
  (html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean).length;

/**
 * Cleans an array of paragraph strings so each entry contains ONLY safe inline HTML
 * (no nested <p>, headings, lists, blockquotes, tables, or wrappers).
 */
function cleanParagraphList(rawParagraphs: unknown): string[] {
  const list: string[] = Array.isArray(rawParagraphs)
    ? rawParagraphs.map((p) => String(p ?? ""))
    : typeof rawParagraphs === "string"
      ? rawParagraphs
        .split(/(?:<\/p>\s*<p[^>]*>|\n{2,})/i)
        .map((p) => p.trim())
      : [];

  return list
    .map((raw) => {
      const text = sanitizeText(raw)
        .replace(/<\/?(p|div|section|article|h[1-6]|ul|ol|li|blockquote|table|thead|tbody|tr|th|td|br|hr)\b[^>]*>/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      return sanitizeHtml(text).trim();
    })
    .filter((p) => countWords(p) >= 5);
}

const paragraphsToHtml = (paragraphs: string[]) =>
  paragraphs.map((p) => `<p>${p}</p>`).join("");

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const apiKey = process.env.HELLO_DROP_CHOO || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "OpenAI API configuration secret (HELLO_DROP_CHOO) is not set." },
      { status: 500 }
    );
  }

  const openai = new OpenAI({ apiKey });

  try {
    const body = await request.json();
    const writeup: string = typeof body.writeup === "string" ? body.writeup.trim() : "";

    if (!writeup) {
      return NextResponse.json({ error: "Writeup or Context is required" }, { status: 400 });
    }

    const today = new Date().toLocaleDateString("en-IN", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    });

    // ------------------------------------------------------------------
    // STEP 1: Collect verified source material (pasted text + linked pages + web search if short)
    // ------------------------------------------------------------------
    const urls = Array.from(new Set(writeup.match(/https?:\/\/[^\s<>"')]+/g) || [])).slice(0, MAX_URLS);
    const userText = writeup.replace(/https?:\/\/[^\s<>"')]+/g, " ").replace(/\s+/g, " ").trim();

    console.log(
      `[AI News Generator] Step 1: collecting source material (${urls.length} url(s), ${userText.length} chars of text)...`
    );

    const fetchedResults = await Promise.all(urls.map(fetchArticleText));
    const fetchedPages = fetchedResults.filter(Boolean) as string[];
    const sources: string[] = urls.filter((_, i) => !!fetchedResults[i]);

    let sourceMaterial = "";
    let mode: "provided" | "researched" = "provided";

    const providedChars = userText.length + fetchedPages.reduce((n, p) => n + p.length, 0);

    if (providedChars >= MIN_SOURCE_CHARS) {
      sourceMaterial = [userText && `ADMIN-PROVIDED TEXT:\n${userText}`, ...fetchedPages]
        .filter(Boolean)
        .join("\n\n---\n\n");
    } else {
      // Short topic / headline or unscrapable link: fetch strictly verified facts via web search
      mode = "researched";
      console.log("[AI News Generator] Researching verified facts with web search...");

      const research = await openai.responses.create({
        model: PRIMARY_MODEL,
        reasoning: { effort: "low" },
        tools: [
          {
            type: "web_search_preview",
            search_context_size: "high",
            user_location: { type: "approximate", country: "IN", timezone: "Asia/Kolkata" },
          },
        ],
        tool_choice: "required",
        input: [
          {
            role: "system",
            content: `You are a Legal News Fact- Checker for AMA Connect(India).Today's date is ${today}.
Use web search to find the ACTUAL, specific news report, court order, or legal development matching the exact topic/ link provided by the editor.
Prioritize authoritative sources: Bar & Bench, LiveLaw, SCC Online, Supreme Court / High Court portals, The Hindu, Indian Express, Economic Times, PTI / ANI, and PIB.

Compile a CONCISE, VERIFIED FACT SHEET(200 - 400 words) containing ONLY facts directly about this exact topic:
      1. CORE EVENT: Exact court / authority / entity, bench / coram(only if reported), parties / names, date, and what happened.
2. ESSENTIAL DETAILS: Key facts, specific issue, cited statutory provision / order(only if reported), and any short verbatim quote if present.
3. OUTCOME / NEXT STEP: Final order, direction, or immediate status.

STRICT RULES:
- Stay 100% locked to the exact topic requested. Do NOT pull in unrelated cases, broad legal history, or extra commentary.
- Report ONLY verifiable facts from the search results. NEVER invent case numbers, names, dates, sections, or quotes.
- If no verifiable news report exists for this exact topic, reply with exactly: NO_NEWS_FOUND`,
          },
          {
            role: "user",
            content: `Exact topic / headline / link to verify: ${userText || writeup}${
              fetchedPages.length ? `\n\nExtracted page content:\n${fetchedPages.join("\n\n")}` : ""
            }`,
          },
        ],
      });

  const notes = (research.output_text || "").trim();
  if (!notes || (/NO_NEWS_FOUND/i.test(notes) && providedChars < 200)) {
    return NextResponse.json(
      {
        error:
          "No actual news report could be found for this topic. Paste the real article text or a link to the news report and try again.",
      },
      { status: 422 }
    );
  }

  for (const item of research.output || []) {
    if (item.type === "message") {
      for (const part of item.content || []) {
        if (part.type === "output_text") {
          for (const ann of part.annotations || []) {
            if (ann.type === "url_citation" && ann.url) {
              const clean = ann.url.replace(/[?&]utm_[^&]+/g, "");
              if (!sources.includes(clean)) sources.push(clean);
            }
          }
        }
      }
    }
  }

  sourceMaterial = [
    notes && `VERIFIED RESEARCH NOTES(${ today }): \n${ notes }`,
    userText && `ADMIN - PROVIDED TEXT: \n${ userText }`,
    ...fetchedPages,
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");
}

// ------------------------------------------------------------------
// STEP 2: Generate Strictly Concise 3-4 Paragraph News Report + Aligned Metadata
// ------------------------------------------------------------------
console.log(
  `[AI News Generator] Step 2: generating strictly concise 3-4 paragraph news brief with ${ PRIMARY_MODEL }(mode: ${ mode })...`
);

  const draftCompletion = await openai.chat.completions.create({
    model: PRIMARY_MODEL,
    reasoning_effort: "low",
    max_completion_tokens: 4096,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
          content: `You are a Senior Legal News Editor at AMA Connect(https://www.amaconnect.in/), an Indian legal news platform. Today's date is ${today}.

            Your job is to produce an EXTREMELY CONCISE, TO - THE - POINT, FACT - ONLY legal news brief strictly locked to the exact topic in the SOURCE MATERIAL.

================================================================================
MANDATORY HARD RULES (ZERO EXCEPTIONS):
================================================================================
1. **STRICTLY 3 OR 4 PARAGRAPHS ONLY ("paragraphs" array of length 3 or 4)**:
   - Return an array of **EXACTLY 3 or 4** short, crisp paragraph strings.
   - Each paragraph MUST be **2 to 3 concise sentences (~40 to 65 words)**.
   - Total body length MUST stay strictly around **140 to 250 words** (never exceed 275 words).
   - Paragraph breakdown:
     * Paragraph 1 (Lede): What happened, which Court/Authority/Entity acted, and the exact ruling or core development.
     * Paragraph 2 (Essential Facts): Only the key factual details, parties, bench/coram, or core dispute strictly tied to this topic.
     * Paragraph 3 (Reasoning / Key Point): The core legal reasoning, key statutory provision cited, or primary verified quote/observation from the source.
     * Paragraph 4 (Outcome / Next Step - OPTIONAL): Include ONLY if the source has a distinct verified operative direction, next date, or immediate outcome. If 3 paragraphs cover all essential facts cleanly, return ONLY 3 paragraphs - NEVER pad or stretch to 4.

2. **ZERO HALLUCINATIONS & STRICT TOPIC LOCK**:
   - Every single name, judge, court, case number, date, figure, Act/section, and direct quote MUST come explicitly from the SOURCE MATERIAL.
   - If a detail is NOT in the SOURCE MATERIAL, OMIT IT completely. Never guess, infer, or add external background from memory.
   - Stay 100% locked to the exact topic requested. ZERO tangential history, ZERO broad legal explainers, ZERO speculation, ZERO filler phrases (never write "In a landmark development", "In a significant move", "It is worth noting", "This highlights", etc.).
   - Never mention AMA Connect or add any promotional/CTA sentence. Keep it 100% neutral third-person news reporting.

3. **STRICT TOPIC-MATCHED HEADLINE, SUMMARY & CATEGORY TAGS**:
   - "title": Crisp, factual, active-voice news headline (60 to 105 characters) that directly mirrors the exact topic and core fact.
   - "description": Concise 1-to-2 sentence summary (120 to 220 characters) covering only the essential takeaway.
   - "slug": Clean URL-friendly kebab-case slug derived from the headline.
   - "categories": Choose ONLY the **1 (or at most 2 if both directly apply)** exact matching category tag(s) strictly from:
     * "Supreme Court" - ONLY if directly about the Supreme Court of India.
     * "High Court" - ONLY if directly about an Indian High Court.
     * "Legislation" - ONLY if directly about a Bill, Act, Parliament, ordinance, statutory amendment, or official notification/rule.
     * "Corporate" - ONLY if directly about corporate law, NCLT/NCLAT, IBC, SEBI, CCI, M&A, companies, or law firm corporate deals.
     * "Criminal" - ONLY if directly about criminal law, bail, FIR, arrest, BNS/BNSS/BSA, IPC/CrPC, or criminal proceedings.
     * "Legal Updates" - Use when it is a general legal/regulatory/tribunal update or does not strictly fit the narrower tags above.
     Do NOT add loosely related extra tags.

4. **CLEAN FORMATTING**:
   - Inside each paragraph string, use plain text (you may use <strong> sparingly for key court/party names, and <a href="https://..."> ONLY for verified official URLs present in SOURCE MATERIAL).
   - Do NOT include <p>, <h1>-<h6>, <ul>, <ol>, <li>, <blockquote>, <table>, bullet points, or a "Sources" section inside "paragraphs".
   - Never use em dashes (—). Use normal hyphens (-), colons, or commas.
   - Set "insufficient": true ONLY if the SOURCE MATERIAL contains no verifiable news or real topic.

Return ONLY this valid JSON object:
{
  "insufficient": false,
  "reason": "",
  "title": "...",
  "description": "...",
  "slug": "...",
  "categories": ["..."],
  "paragraphs": [
    "Paragraph 1...",
    "Paragraph 2...",
    "Paragraph 3..."
  ]
}`,
        },
        {
          role: "user",
          content: `${userText ? `EXACT TOPIC / EDITOR INPUT:\n${userText}\n\n` : ""}SOURCE MATERIAL (use ONLY verified facts from below):\n\n${sourceMaterial}`,
        },
      ],
    } as any);

    let parsed: any;
    try {
      parsed = JSON.parse(draftCompletion.choices[0]?.message?.content || "{}");
    } catch {
      return NextResponse.json(
        { error: "The AI returned an invalid response. Please try again." },
        { status: 502 }
      );
    }

    if (parsed.insufficient) {
      return NextResponse.json(
        {
          error: `Not enough verifiable news information to write this report${
            parsed.reason ? `: ${sanitizeText(String(parsed.reason))}` : "."
          } Paste the actual article text or a link and try again.`,
        },
        { status: 422 }
      );
    }

    let paragraphs = cleanParagraphList(parsed.paragraphs);
    let currentWordCount = countWords(paragraphsToHtml(paragraphs));

    // ------------------------------------------------------------------
    // STEP 2B: Strict Guardrail Pass (only if paragraph count isn't 3-4 or words > MAX_TARGET_WORDS)
    // ------------------------------------------------------------------
    if (
      paragraphs.length < MIN_PARAGRAPHS ||
      paragraphs.length > MAX_PARAGRAPHS ||
      currentWordCount > MAX_TARGET_WORDS
    ) {
      console.log(
        `[AI News Generator] Step 2B guardrail: normalizing ${paragraphs.length} para(s) / ${currentWordCount} words strictly to 3-4 concise paragraphs...`
      );

      const normalizeCompletion = await openai.chat.completions.create({
        model: HELPER_MODEL,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `You are a strict copy editor. Rewrite the DRAFT NEWS below into EXACTLY 3 or 4 crisp, factual paragraphs (total 140 to 240 words, 2 to 3 sentences per paragraph).
RULES:
- Use ONLY facts already present in the DRAFT NEWS and SOURCE MATERIAL. NEVER invent or add any new fact, name, date, section, or quote.
- Remove every redundant word, filler phrase, or tangential background detail.
- No headings, no bullet lists, no blockquotes, no <p> tags inside strings, no em dashes (—).
- Return ONLY JSON: { "paragraphs": ["...", "...", "..."] } with 3 or 4 strings.`,
          },
          {
            role: "user",
            content: `SOURCE MATERIAL:\n${sourceMaterial.slice(0, 12000)}\n\n---\n\nDRAFT NEWS TO TIGHTEN INTO 3-4 PARAGRAPHS:\n${paragraphs.join("\n\n")}`,
          },
        ],
      } as any);

      try {
        const normalized = JSON.parse(normalizeCompletion.choices[0]?.message?.content || "{}");
        const candidate = cleanParagraphList(normalized.paragraphs);
        if (candidate.length >= MIN_PARAGRAPHS && candidate.length <= MAX_PARAGRAPHS) {
          paragraphs = candidate;
          currentWordCount = countWords(paragraphsToHtml(paragraphs));
        }
      } catch {
        // Fall through to deterministic guardrail below
      }
    }

    // Final deterministic hard cap so output never exceeds 4 paragraphs
    if (paragraphs.length > MAX_PARAGRAPHS) {
      paragraphs = paragraphs.slice(0, MAX_PARAGRAPHS);
    }

    const title = sanitizeText(String(parsed.title || "")).trim();
    const description = sanitizeText(String(parsed.description || "")).trim();

    let htmlContent = injectCompanyWebsiteLinks(sanitizeHtml(paragraphsToHtml(paragraphs)));

    const plainLength = htmlContent.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
    if (!title || !description || paragraphs.length === 0 || plainLength < 200) {
      return NextResponse.json(
        { error: "The AI response was incomplete (missing title, summary or article body). Please try again." },
        { status: 502 }
      );
    }

    // Validate categories strictly against allowed dashboard categories (max 2 specific + "All")
    const specificCategories = Array.isArray(parsed.categories)
      ? Array.from(
          new Set(
            parsed.categories
              .map((c: unknown) => String(c || "").trim())
              .map((c: string) => (c.toLowerCase() === "legal update" ? "Legal Updates" : c))
              .filter((c: string) => ALLOWED_CATEGORY_SET.has(c))
          )
        ).slice(0, 2)
      : [];

    const categories =
      specificCategories.length > 0 ? ["All", ...specificCategories] : ["All", "Legal Updates"];

    // Slug: sanitize and guarantee uniqueness
    let baseSlug = slugify(String(parsed.slug || "")) || slugify(title);
    if (!baseSlug) baseSlug = `news-${Date.now()}`;
    let slug = baseSlug;
    try {
      await dbConnect();
      let n = 2;
      while (await CustomNews.exists({ slug })) {
        slug = `${baseSlug}-${n++}`;
        if (n > 50) {
          slug = `${baseSlug}-${Date.now()}`;
          break;
        }
      }
    } catch (dbErr) {
      console.error("[AI News Generator] Slug uniqueness check failed:", dbErr);
    }

    const safeSources = sources.filter((u) => /^https?:\/\//i.test(u));
    const finalWordCount = countWords(htmlContent);
    const paragraphCount = paragraphs.length;

    console.log(
      `[AI News Generator] Flow complete (${mode}, ${paragraphCount} paragraphs, ${finalWordCount} words, ${safeSources.length} source(s)).`
    );

    return NextResponse.json({
      title,
      description,
      slug,
      content: htmlContent,
      categories,
      wordCount: finalWordCount,
      paragraphCount,
      mode,
      sources: safeSources,
    });
  } catch (error: any) {
    console.error("[AI News Generator] Error:", error);
    return NextResponse.json(
      { error: error.message || "Failed to generate news content" },
      { status: 500 }
    );
  }
}
