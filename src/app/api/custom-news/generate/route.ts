import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import OpenAI from "openai";
import dbConnect from "@/lib/dbConnect";
import { CustomNews } from "@/lib/models";
import { sanitizeHtml, slugify } from "@/lib/sanitizeHtml";
import { COMPANY_LINK_RULES, injectCompanyWebsiteLinks } from "@/lib/companyLinks";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 300;

const PRIMARY_MODEL = "gpt-6.1-sol";
const HELPER_MODEL = "gpt-6-luna";

// Thresholds for classifying admin input vs. brief topic/headline lookup
const MIN_ADMIN_DESCRIPTION_WORDS = 18;
const MIN_ADMIN_DESCRIPTION_CHARS = 100;
const MIN_FETCHED_SOURCE_CHARS = 450;
const RICH_INPUT_CHARS = 420;
const MIN_PARAGRAPHS = 3;
const MAX_PARAGRAPHS = 6;
const MAX_URLS = 4;
const MAX_FETCHED_CHARS = 30000;
const MAX_REFERENCE_LINKS = 3;

const ALLOWED_SPECIFIC_CATEGORIES = [
  "Legal Updates",
  "Supreme Court",
  "High Court",
  "Legislation",
  "Corporate",
  "Criminal",
] as const;

const ALLOWED_CATEGORY_SET = new Set<string>(ALLOWED_SPECIFIC_CATEGORIES);

const KNOWN_SOURCE_LABELS: Array<{ match: RegExp; label: string }> = [
  { match: /(?:^|\.)barandbench\.com$/i, label: "Bar & Bench" },
  { match: /(?:^|\.)livelaw\.in$/i, label: "LiveLaw" },
  { match: /(?:^|\.)scconline\.com$/i, label: "SCC Online" },
  { match: /(?:^|\.)legallyindia\.com$/i, label: "Legally India" },
  { match: /(?:^|\.)sci\.gov\.in$/i, label: "Supreme Court of India" },
  { match: /(?:^|\.)sebi\.gov\.in$/i, label: "SEBI" },
  { match: /(?:^|\.)rbi\.org\.in$/i, label: "Reserve Bank of India (RBI)" },
  { match: /(?:^|\.)pib\.gov\.in$/i, label: "Press Information Bureau (PIB)" },
  { match: /(?:^|\.)mca\.gov\.in$/i, label: "Ministry of Corporate Affairs (MCA)" },
  { match: /(?:^|\.)meity\.gov\.in$/i, label: "MeitY" },
  { match: /(?:^|\.)ibbi\.gov\.in$/i, label: "IBBI" },
  { match: /(?:^|\.)cci\.gov\.in$/i, label: "Competition Commission of India (CCI)" },
  { match: /(?:^|\.)egazette\.gov\.in$/i, label: "eGazette of India" },
  { match: /(?:^|\.)indiacode\.nic\.in$/i, label: "India Code" },
  { match: /(?:^|\.)thehindu\.com$/i, label: "The Hindu" },
  { match: /(?:^|\.)indianexpress\.com$/i, label: "The Indian Express" },
  { match: /(?:^|\.)economictimes\.indiatimes\.com$/i, label: "The Economic Times" },
  { match: /(?:^|\.)livemint\.com$/i, label: "Mint" },
  { match: /(?:^|\.)business-standard\.com$/i, label: "Business Standard" },
  { match: /(?:^|\.)moneycontrol\.com$/i, label: "Moneycontrol" },
  { match: /(?:^|\.)reuters\.com$/i, label: "Reuters" },
  { match: /(?:^|\.)aljazeera\.com$/i, label: "Al Jazeera" },
  { match: /(?:^|\.)bbc\.(?:com|co\.uk)$/i, label: "BBC News" },
  { match: /(?:^|\.)ndtv\.com$/i, label: "NDTV" },
  { match: /(?:^|\.)hindustantimes\.com$/i, label: "Hindustan Times" },
];

const sanitizeText = (txt: string) =>
  (txt || "")
    .replace(/\u2014/g, "-")
    .replace(/\u2013/g, "-")
    .replace(/—/g, "-")
    .replace(/&amp;amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');

const escapeHtmlText = (txt: string) =>
  (txt || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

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
        .replace(
          /<\/?(p|div|section|article|h[1-6]|ul|ol|li|blockquote|table|thead|tbody|tr|th|td|br|hr)\b[^>]*>/gi,
          " "
        )
        .replace(/\s+/g, " ")
        .trim();
      return sanitizeHtml(text).trim();
    })
    .filter((p) => countWords(p) >= 5);
}

const paragraphsToHtml = (paragraphs: string[]) =>
  paragraphs.map((p) => `<p>${p}</p>`).join("");

function extractUrlCitations(responseOutput: any[]): string[] {
  const found: string[] = [];
  for (const item of responseOutput || []) {
    if (item?.type === "message") {
      for (const part of item.content || []) {
        if (part?.type === "output_text") {
          for (const ann of part.annotations || []) {
            if (ann?.type === "url_citation" && typeof ann.url === "string") {
              const clean = ann.url.replace(/[?&]utm_[^&]+/gi, "").replace(/[?&]$/, "").trim();
              if (/^https?:\/\//i.test(clean) && !found.includes(clean)) {
                found.push(clean);
              }
            }
          }
        }
      }
    }
  }
  return found;
}

function formatSourceLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

    for (const entry of KNOWN_SOURCE_LABELS) {
      if (entry.match.test(host)) return entry.label;
    }

    for (const rule of COMPANY_LINK_RULES) {
      try {
        const ruleHost = new URL(rule.url).hostname.replace(/^www\./i, "").toLowerCase();
        if (host === ruleHost || host.endsWith(`.${ruleHost}`)) {
          return rule.name;
        }
      } catch {
        // ignore invalid company rule URL
      }
    }

    return host;
  } catch {
    return "Source";
  }
}

/**
 * Builds a crisp, clickable bottom "Reference / Source:" paragraph whenever verified
 * external source URLs exist, deduplicating identical URLs and avoiding private hosts.
 */
function buildReferenceFooterHtml(urls: string[]): string {
  const uniqueLinks: Array<{ url: string; label: string }> = [];
  const seenUrls = new Set<string>();
  const seenLabels = new Map<string, number>();

  for (const raw of urls) {
    try {
      const parsed = new URL(raw);
      if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) continue;
      const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
      if (
        host === "google.com" ||
        host.endsWith(".google.com") ||
        host === "bing.com" ||
        host === "duckduckgo.com" ||
        host === "t.co"
      ) {
        continue;
      }
      const normalized = parsed.toString().replace(/#.*$/, "");
      if (seenUrls.has(normalized)) continue;
      seenUrls.add(normalized);

      const baseLabel = formatSourceLabel(normalized);
      const count = (seenLabels.get(baseLabel) || 0) + 1;
      seenLabels.set(baseLabel, count);
      const displayLabel = count > 1 ? `${baseLabel} (${count})` : baseLabel;

      uniqueLinks.push({ url: normalized, label: displayLabel });
      if (uniqueLinks.length >= MAX_REFERENCE_LINKS) break;
    } catch {
      // skip invalid URL
    }
  }

  if (uniqueLinks.length === 0) return "";

  const anchors = uniqueLinks
    .map(
      ({ url, label }) =>
        `<a href="${escapeHtmlText(url)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtmlText(label)}</a>`
    )
    .join(", ");

  return `<p><strong>Reference / Source:</strong> ${anchors}</p>`;
}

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
    // STEP 1: Deeply classify admin input, fetch any linked pages, and gather
    //         strictly verified supporting reference information.
    // ------------------------------------------------------------------
    const urls = Array.from(new Set(writeup.match(/https?:\/\/[^\s<>"')]+/g) || [])).slice(
      0,
      MAX_URLS
    );
    const userText = writeup
      .replace(/https?:\/\/[^\s<>"')]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const userWordCount = countWords(userText);

    console.log(
      `[AI News Generator] Step 1: analyzing admin input (${urls.length} url(s), ${userText.length} chars / ${userWordCount} words)...`
    );

    const fetchedResults = await Promise.all(urls.map(fetchArticleText));
    const fetchedPages = fetchedResults.filter(Boolean) as string[];
    const fetchedChars = fetchedPages.reduce((n, p) => n + p.length, 0);

    // Preserve admin-provided valid URLs as top-priority reference links
    const sources: string[] = [];
    for (const u of urls) {
      const clean = u.replace(/[?&]utm_[^&]+/gi, "").replace(/[?&]$/, "").trim();
      if (/^https?:\/\//i.test(clean) && !sources.includes(clean)) {
        sources.push(clean);
      }
    }

    const hasSubstantialAdminText =
      userWordCount >= MIN_ADMIN_DESCRIPTION_WORDS ||
      userText.length >= MIN_ADMIN_DESCRIPTION_CHARS;
    const hasScrapedArticle = fetchedChars >= MIN_FETCHED_SOURCE_CHARS;

    let supplementaryReferenceNotes = "";
    let mode: "provided" | "researched" = "provided";

    if (!hasSubstantialAdminText && !hasScrapedArticle) {
      // Case A: Short headline / brief topic / unscrapable link -> full fact-checking search
      mode = "researched";
      console.log("[AI News Generator] Case A: short topic/link -> researching verified facts...");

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
            content: `You are a Legal News Fact-Checker for AMA Connect (India). Today's date is ${today}.
Use web search to find the ACTUAL, specific news report, court order, or legal development matching the exact topic/link provided by the editor.
Prioritize authoritative sources: Bar & Bench, LiveLaw, SCC Online, Supreme Court / High Court portals, SEBI/RBI/PIB/official portals, The Hindu, Indian Express, Economic Times, PTI / ANI.

Compile a VERIFIED FACT SHEET (220-420 words) containing ONLY verified facts directly about this exact topic:
1. CORE EVENT: Exact court / authority / firm / entity, bench / coram (only if reported), parties / names, date, deal value / figures, and what happened.
2. ESSENTIAL DETAILS: Key facts, specific issue, cited statutory provision / section / order (only if reported), and any short verbatim quote if present.
3. REFERENCE CONTEXT & OUTCOME: Final order, operative direction, immediate status, and brief verified legal/regulatory reference context directly relevant to this topic.

STRICT RULES:
- Stay 100% locked to the exact topic requested. Do NOT pull in unrelated cases or broad filler history.
- Report ONLY verifiable facts from search results. NEVER invent case numbers, names, dates, sections, or quotes.
- If no verifiable news report exists for this exact topic, reply with exactly: NO_NEWS_FOUND`,
          },
          {
            role: "user",
            content: `Exact topic / headline / link to verify: ${userText || writeup}${
              fetchedPages.length
                ? `\n\nExtracted page content:\n${fetchedPages.join("\n\n")}`
                : ""
            }`,
          },
        ],
      });

      const notes = (research.output_text || "").trim();
      if (!notes || (/NO_NEWS_FOUND/i.test(notes) && userWordCount < 15 && fetchedPages.length === 0)) {
        return NextResponse.json(
          {
            error:
              "No actual news report could be found for this topic. Paste the article text, detailed description, or a verified link and try again.",
          },
          { status: 422 }
        );
      }

      supplementaryReferenceNotes = notes;
      for (const citedUrl of extractUrlCitations(research.output || [])) {
        if (!sources.includes(citedUrl)) sources.push(citedUrl);
      }
    } else if (hasSubstantialAdminText) {
      // Case B: Admin provided real description/notes/press release -> admin input is 100% primary truth.
      // Run a non-blocking supplementary reference lookup for brief verified supporting context & official reference links.
      mode = "provided";
      console.log(
        "[AI News Generator] Case B: substantial admin description provided -> running supplementary reference lookup..."
      );

      try {
        const refLookup = await openai.responses.create({
          model: HELPER_MODEL,
          reasoning: { effort: "low" },
          tools: [
            {
              type: "web_search_preview",
              search_context_size: "medium",
              user_location: { type: "approximate", country: "IN", timezone: "Asia/Kolkata" },
            },
          ],
          tool_choice: "auto",
          input: [
            {
              role: "system",
              content: `You are a Supplementary Legal Reference Researcher for AMA Connect (India). Today's date is ${today}.
The admin has ALREADY provided the primary news facts. Your ONLY job is to find BRIEF, STRICTLY VERIFIED supporting reference context (80 to 160 words max) that adds helpful legal, regulatory, statutory, or entity background directly relevant to the admin's input.

Examples of helpful supplementary reference info:
- Exact statutory/regulatory background of an Act, section, circular, or regulator (e.g. SEBI/RBI/DPDP/IBC/BNS) mentioned by the admin.
- Brief verified factual background on the court, company, law firm, or prior milestone directly connected to this development.
- Corroborating official/authoritative source links if this development or referenced statute/order is publicly available.

HARD RULES:
- NEVER contradict, alter, or override ANY fact, name, figure, or date given by the admin.
- The admin's input may be an exclusive or newly released announcement not yet in search results. That is COMPLETELY FINE — do NOT claim it didn't happen and do NOT pull in unrelated news stories.
- If no directly relevant reference background is found, reply with exactly: NO_EXTRA_REFERENCE`,
            },
            {
              role: "user",
              content: `ADMIN-PROVIDED INFORMATION:\n${userText.slice(0, 6000)}`,
            },
          ],
        });

        const refText = (refLookup.output_text || "").trim();
        if (refText && !/NO_EXTRA_REFERENCE/i.test(refText)) {
          supplementaryReferenceNotes = refText;
          for (const citedUrl of extractUrlCitations(refLookup.output || [])) {
            if (!sources.includes(citedUrl)) sources.push(citedUrl);
          }
        }
      } catch (refErr: any) {
        // Non-blocking: admin input is already complete and authoritative
        console.warn(
          "[AI News Generator] Supplementary reference lookup skipped:",
          refErr?.message || refErr
        );
      }
    }

    // Build clearly separated material blocks so the editor model treats ADMIN INPUT as #1 authority
    const materialBlocks: string[] = [];
    if (userText) {
      materialBlocks.push(
        `=== PRIMARY SOURCE (100% MANDATORY — ADMIN-PROVIDED INFORMATION) ===\n${userText}`
      );
    }
    if (fetchedPages.length > 0) {
      materialBlocks.push(
        `=== LINKED SOURCE PAGE CONTENT ===\n${fetchedPages.join("\n\n---\n\n")}`
      );
    }
    if (supplementaryReferenceNotes) {
      materialBlocks.push(
        `=== ${
          mode === "researched"
            ? `VERIFIED RESEARCH FACTS (${today})`
            : `VERIFIED SUPPLEMENTARY REFERENCE INFO (${today} — supportive background only, NEVER override primary admin input)`
        } ===\n${supplementaryReferenceNotes}`
      );
    }
    const sourceMaterial = materialBlocks.join("\n\n");

    const isRichInput =
      userText.length >= RICH_INPUT_CHARS || fetchedChars >= 1200;
    const paragraphGuidance = isRichInput
      ? "Write 4 to 6 crisp, well-structured paragraphs (~260 to 520 words) so EVERY SINGLE fact, name, figure, quote, and detail from the admin's input is cleanly preserved alongside concise supporting reference context."
      : "Write 3 to 4 crisp, well-structured paragraphs (~160 to 300 words), expanding to 5 paragraphs ONLY if needed to retain 100% of the admin's provided facts plus brief reference context.";

    // ------------------------------------------------------------------
    // STEP 2: Deep Admin-Input Analysis + 100%-Fidelity Reframing Draft
    // ------------------------------------------------------------------
    console.log(
      `[AI News Generator] Step 2: deeply analyzing input & reframing news with ${PRIMARY_MODEL} (mode: ${mode}, rich: ${isRichInput})...`
    );

    const draftCompletion = await openai.chat.completions.create({
      model: PRIMARY_MODEL,
      reasoning_effort: "low",
      max_completion_tokens: 4096,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `You are a Senior Legal News Editor at AMA Connect (https://www.amaconnect.in/), an Indian legal news platform. Today's date is ${today}.

Your job is to DEEPLY ANALYZE all information provided by the admin, reframe it into crisp, authoritative, publication-ready legal news journalism, retain 100% of the admin's facts without omitting a single detail, and cleanly integrate brief verified supporting reference context where available.

================================================================================
MANDATORY HARD RULES (ZERO EXCEPTIONS):
================================================================================
1. **DEEP ANALYSIS & 100% ADMIN INPUT RETENTION (HIGHEST PRIORITY)**:
   - FIRST, carefully inspect the "PRIMARY SOURCE (ADMIN-PROVIDED INFORMATION)" section (and any linked source page) and extract EVERY SINGLE atomic fact into the "adminFactInventory" JSON array:
     * Every person name & exact designation/role (lawyers, partners, associates, judges, counsel, executives, founders, officials)
     * Every organization, law firm, company, investor, court, tribunal, or regulator
     * Every figure, deal valuation (₹ / $ / %), timeline, date, case number, Act/section, and location
     * Every specific legal point, argument, order, outcome, deal structure, or quote mentioned by the admin
   - SECOND, reframe those facts into clean, well-structured, neutral third-person news prose in "paragraphs".
   - **100% COVERAGE REQUIREMENT**: EVERY SINGLE fact in "adminFactInventory" MUST appear accurately in "paragraphs". NEVER drop, skip, blur, or over-summarize away names, team members, designations, numbers, quotes, dates, or specific points provided by the admin!
   - Reframe cleanly (do NOT dump raw unedited notes/bullets verbatim), while keeping the admin's exact meaning, angle, and 100% of their details intact.

2. **ADAPTIVE PARAGRAPH LENGTH (3 TO 6 CRISP PARAGRAPHS)**:
   - ${paragraphGuidance}
   - Each paragraph MUST be readable and crisp (2 to 4 clear sentences).
   - Logical journalistic structure:
     * Paragraph 1 (Lede): Clear, active-voice summary of the core development/announcement/ruling directly framed from the admin's input.
     * Middle Paragraphs (Full Detail Coverage): Thoroughly and cleanly cover 100% of the admin-provided facts — parties, deal/case specifics, counsel/team members & roles, figures, arguments/reasoning, dates, and quotes.
     * Supporting Reference Context (woven cleanly where helpful): Include 1 concise paragraph (or integrated sentences) adding strictly verified reference context from the VERIFIED SUPPLEMENTARY REFERENCE INFO / linked source (e.g., relevant statutory/regulatory context, background of the provision/court/entity, or practical legal significance strictly grounded in verified info) — NEVER overshadowing or contradicting the admin's input.

3. **ZERO HALLUCINATIONS & ZERO CONTRADICTIONS**:
   - The admin's provided facts are 100% authoritative. NEVER alter, contradict, or replace admin-supplied names, numbers, dates, or claims.
   - Any supporting reference detail MUST come strictly from the provided source/reference blocks. NEVER invent case numbers, sections, dates, names, quotes, or URLs from memory.
   - Avoid filler clichés ("In a landmark development", "In a significant move", "It is worth noting", "This underscores").
   - Never mention "AMA Legal Solutions" and never add promotional CTA sentences.

4. **STRICT TOPIC-MATCHED HEADLINE, SUMMARY & CATEGORY TAGS**:
   - "title": Crisp, factual, active-voice news headline (55 to 110 characters) directly reflecting the admin's exact core news angle.
   - "description": Concise 1-to-2 sentence summary (120 to 230 characters) capturing the primary takeaway.
   - "slug": Clean URL-friendly kebab-case slug derived from the headline.
   - "categories": Choose ONLY the **1 (or at most 2 if both directly apply)** exact matching category tag(s) strictly from:
     * "Supreme Court" - ONLY if directly about the Supreme Court of India.
     * "High Court" - ONLY if directly about an Indian High Court.
     * "Legislation" - ONLY if directly about a Bill, Act, Parliament, ordinance, statutory amendment, or official notification/rule.
     * "Corporate" - ONLY if directly about corporate law, NCLT/NCLAT, IBC, SEBI, CCI, M&A, companies, funding/investments, or law firm corporate deals.
     * "Criminal" - ONLY if directly about criminal law, bail, FIR, arrest, BNS/BNSS/BSA, IPC/CrPC, or criminal proceedings.
     * "Legal Updates" - Use when it is a general legal/regulatory/tribunal update or does not strictly fit the narrower tags above.

5. **CLEAN INLINE FORMATTING**:
   - Inside each paragraph string, use clean prose (you may use <strong> sparingly for key party/firm/court names, and <a href="https://..."> ONLY for verified URLs present in the source blocks).
   - Do NOT include <p>, <h1>-<h6>, <ul>, <ol>, <li>, <blockquote>, <table>, bullet symbols, or a "Reference / Source:" line inside "paragraphs" (the system appends the formatted Reference / Source footer automatically).
   - Never use em dashes (—). Use standard hyphens (-), colons, or commas.
   - Set "insufficient": true ONLY if BOTH the admin input AND the reference material contain zero usable news facts.

Return ONLY this valid JSON object:
{
  "insufficient": false,
  "reason": "",
  "adminFactInventory": ["Fact 1...", "Fact 2..."],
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
          content: sourceMaterial,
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

    if (parsed.insufficient && !hasSubstantialAdminText) {
      return NextResponse.json(
        {
          error: `Not enough verifiable news information to write this report${
            parsed.reason ? `: ${sanitizeText(String(parsed.reason))}` : "."
          } Paste the actual article text, detailed description, or a link and try again.`,
        },
        { status: 422 }
      );
    }

    const adminFactInventory: string[] = Array.isArray(parsed.adminFactInventory)
      ? parsed.adminFactInventory
          .map((f: unknown) => sanitizeText(String(f ?? "")).trim())
          .filter(Boolean)
      : [];

    let paragraphs = cleanParagraphList(parsed.paragraphs);

    // ------------------------------------------------------------------
    // STEP 2B: 100% Admin-Fact Coverage & Structure Verification Pass
    // Ensures ZERO details from admin input were omitted while keeping 3-6 crisp paragraphs.
    // ------------------------------------------------------------------
    const needsCoverageAudit =
      userText.length >= 60 ||
      paragraphs.length < MIN_PARAGRAPHS ||
      paragraphs.length > MAX_PARAGRAPHS;

    if (needsCoverageAudit) {
      console.log(
        `[AI News Generator] Step 2B coverage audit: verifying 100% admin fact retention (${adminFactInventory.length} inventoried facts, ${paragraphs.length} para(s))...`
      );

      try {
        const auditCompletion = await openai.chat.completions.create({
          model: HELPER_MODEL,
          reasoning_effort: "low",
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: `You are a strict Legal News Fact-Coverage Auditor.
Compare the ADMIN-PROVIDED INFORMATION (and Fact Inventory) against the DRAFT ARTICLE paragraphs.

YOUR AUDIT CHECKLIST:
1. Check EVERY single name, role/designation, firm/company/court, number/amount, date, Act/section, quote, and point from ADMIN-PROVIDED INFORMATION.
2. If ANY detail from the admin's input is missing, altered, or diluted in the DRAFT ARTICLE, weave EVERY missing admin fact cleanly and naturally into the paragraphs so 100% of admin information is accurately represented.
3. Preserve brief verified supporting reference context already present in the draft, but NEVER invent any new fact not present in the source material.
4. Keep the final article cleanly structured in **3 to 6** crisp, well-paced journalistic paragraphs (no headings, no bullet lists, no <p> tags inside strings, no "Reference / Source:" line, no em dashes —).
5. If 100% of admin facts are ALREADY accurately covered AND paragraph count is between 3 and 6, set "allAdminFactsCovered": true and return the draft paragraphs unchanged.

Return ONLY valid JSON:
{
  "allAdminFactsCovered": true,
  "missingFactsAdded": [],
  "paragraphs": ["Paragraph 1...", "Paragraph 2...", "Paragraph 3..."]
}`,
            },
            {
              role: "user",
              content: `${
                userText
                  ? `ADMIN-PROVIDED INFORMATION (100% MUST BE PRESENT):\n${userText.slice(0, 8000)}\n\n`
                  : ""
              }${
                adminFactInventory.length
                  ? `EXTRACTED FACT INVENTORY:\n- ${adminFactInventory.join("\n- ")}\n\n`
                  : ""
              }${
                supplementaryReferenceNotes
                  ? `VERIFIED REFERENCE CONTEXT:\n${supplementaryReferenceNotes.slice(0, 4000)}\n\n`
                  : ""
              }DRAFT ARTICLE PARAGRAPHS:\n${paragraphs
                .map((p, i) => `[P${i + 1}] ${p}`)
                .join("\n\n")}`,
            },
          ],
        } as any);

        const audited = JSON.parse(auditCompletion.choices[0]?.message?.content || "{}");
        const candidate = cleanParagraphList(audited.paragraphs);
        if (candidate.length >= MIN_PARAGRAPHS && candidate.length <= MAX_PARAGRAPHS) {
          paragraphs = candidate;
          if (Array.isArray(audited.missingFactsAdded) && audited.missingFactsAdded.length > 0) {
            console.log(
              `[AI News Generator] Step 2B restored ${audited.missingFactsAdded.length} missing admin fact(s).`
            );
          }
        }
      } catch (auditErr: any) {
        console.warn("[AI News Generator] Step 2B audit skipped:", auditErr?.message || auditErr);
      }
    }

    // Strip any stray AI-written "Reference / Source:" paragraph so our formatted footer never duplicates
    paragraphs = paragraphs.filter(
      (p) => !/^(?:<strong>)?\s*(?:references?|sources?|reference\s*\/\s*source)\s*:/i.test(p.trim())
    );

    // Final deterministic safety cap so output stays cleanly within 6 paragraphs without dropping facts
    if (paragraphs.length > MAX_PARAGRAPHS) {
      const head = paragraphs.slice(0, MAX_PARAGRAPHS - 1);
      const mergedTail = paragraphs.slice(MAX_PARAGRAPHS - 1).join(" ");
      paragraphs = [...head, mergedTail];
    }

    const title = sanitizeText(String(parsed.title || "")).trim();
    const description = sanitizeText(String(parsed.description || "")).trim();

    // Inject verified company website links on article body paragraphs ONLY
    const bodyHtml = injectCompanyWebsiteLinks(sanitizeHtml(paragraphsToHtml(paragraphs)));

    // Append clean clickable "Reference / Source:" line at the bottom when source URLs exist
    const safeSources = sources.filter((u) => /^https?:\/\//i.test(u));
    const referenceFooterHtml = buildReferenceFooterHtml(safeSources);
    const htmlContent = sanitizeHtml(
      referenceFooterHtml ? `${bodyHtml}${referenceFooterHtml}` : bodyHtml
    );

    const plainLength = bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
    if (!title || !description || paragraphs.length === 0 || plainLength < 140) {
      return NextResponse.json(
        {
          error:
            "The AI response was incomplete (missing title, summary or article body). Please try again.",
        },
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

    const finalWordCount = countWords(bodyHtml);
    const paragraphCount = paragraphs.length;

    console.log(
      `[AI News Generator] Flow complete (${mode}, ${paragraphCount} paragraphs, ${finalWordCount} words, ${adminFactInventory.length} inventoried facts, ${safeSources.length} reference source(s)).`
    );

    return NextResponse.json({
      title,
      description,
      slug,
      content: htmlContent,
      categories,
      wordCount: finalWordCount,
      paragraphCount,
      adminFactsCount: adminFactInventory.length,
      hasReferenceFooter: Boolean(referenceFooterHtml),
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
