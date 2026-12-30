import dbConnect from "@/lib/dbConnect";
import { Article } from "@/lib/models";

export interface ArticleSummary {
  _id?: string;
  title: string;
  description: string;
  slug: string;
  urlToImage: string;
  publishedAt: string;
  source: string;
  author: string;
  personName?: string;
  captionType?: "ARTICLE" | "VIEW POINT";
  categories: string[];
  isPinned?: boolean;
  order?: number;
}

export const ARTICLE_FILTER_PILLS = [
  "All",
  "Article",
  "View Point",
  "Legal Updates",
  "Supreme Court",
  "High Court",
  "Legislation",
  "Corporate",
  "Criminal",
] as const;

let cachedArticlesList: ArticleSummary[] | null = null;
let lastArticlesFetchTime = 0;
const ARTICLES_CACHE_TTL = 45 * 1000;

const articleDetailCache = new Map<string, { data: any; timestamp: number }>();
const ARTICLE_DETAIL_TTL = 2 * 60 * 1000;

export function getCachedArticleBySlug(slugKey: string): any | null {
  const entry = articleDetailCache.get(slugKey);
  if (entry && Date.now() - entry.timestamp < ARTICLE_DETAIL_TTL) {
    return entry.data;
  }
  return null;
}

export function setCachedArticleBySlug(slugKey: string, data: any) {
  articleDetailCache.set(slugKey, { data, timestamp: Date.now() });
}

export function invalidateArticleCache(slug?: string) {
  cachedArticlesList = null;
  lastArticlesFetchTime = 0;
  if (slug) {
    articleDetailCache.delete(slug);
    articleDetailCache.delete(slug.toLowerCase());
  } else {
    articleDetailCache.clear();
  }
}

export function normalizeArticleCategories(categories: unknown): string[] {
  const raw = Array.isArray(categories) ? categories : ["All"];
  const normalized = raw
    .map((c) => String(c || "").trim())
    .filter(Boolean)
    .map((c) => (c.toLowerCase() === "legal update" ? "Legal Updates" : c));
  return Array.from(new Set(["All", ...normalized]));
}

async function fetchAllArticlesFast(): Promise<ArticleSummary[]> {
  const now = Date.now();
  if (cachedArticlesList && now - lastArticlesFetchTime < ARTICLES_CACHE_TTL) {
    return cachedArticlesList;
  }

  try {
    await dbConnect();
    const docs = await Article.find({}, { content: 0 })
      .sort({ isPinned: -1, order: 1, publishedAt: -1, createdAt: -1 })
      .lean();

    const formatted: ArticleSummary[] = docs.map((doc: any) => ({
      _id: String(doc._id),
      title: doc.title || "",
      description: doc.description || "",
      slug: doc.slug || "",
      urlToImage: doc.urlToImage || "",
      publishedAt: doc.publishedAt || (doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString()),
      source: doc.source || "AMA Connect",
      author: doc.author || "AMA Connect Editorial Desk",
      personName: doc.personName || "",
      captionType: doc.captionType === "VIEW POINT" ? "VIEW POINT" : "ARTICLE",
      categories: normalizeArticleCategories(doc.categories),
      isPinned: Boolean(doc.isPinned),
      order: typeof doc.order === "number" && doc.order > 0 ? doc.order : 1,
    }));

    // Respect exact 1-indexed order for pinned items among unpinned newest-first items
    const pinned = formatted.filter((a) => a.isPinned);
    const unpinned = formatted
      .filter((a) => !a.isPinned)
      .sort((a, b) => (new Date(b.publishedAt).getTime() || 0) - (new Date(a.publishedAt).getTime() || 0));

    const merged = [...unpinned];
    pinned.forEach((item) => {
      const idx = Math.max(0, (item.order || 1) - 1);
      merged.splice(idx, 0, item);
    });

    cachedArticlesList = merged;
    lastArticlesFetchTime = now;
    return merged;
  } catch (err) {
    console.error("[articleService] Error fetching articles:", err);
    return cachedArticlesList || [];
  }
}

export async function getArticlesFeed({
  page = 1,
  filter = "All",
  pageSize = 10,
}: {
  page?: number;
  filter?: string;
  pageSize?: number;
}): Promise<{ articles: ArticleSummary[]; hasMore: boolean }> {
  const all = await fetchAllArticlesFast();
  const target = (filter || "All").trim().toLowerCase();

  const filtered = all.filter((art) => {
    if (!target || target === "all") return true;
    if (target === "article") return (art.captionType || "ARTICLE") === "ARTICLE";
    if (target === "view point") return art.captionType === "VIEW POINT";

    return (art.categories || []).some((c) => {
      const cLow = c.toLowerCase();
      if (cLow === target) return true;
      if (target === "legal updates" && cLow === "legal update") return true;
      return false;
    });
  });

  const start = (page - 1) * pageSize;
  const end = start + pageSize;
  return {
    articles: filtered.slice(start, end),
    hasMore: end < filtered.length,
  };
}
