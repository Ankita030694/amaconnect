"use client";

import React, { useEffect, useState, useMemo, memo } from "react";
import Link from "next/link";
import { authorBios } from "@/lib/authorBios";
import BlogCompanyOverview from "@/components/BlogCompanyOverview";

const FALLBACK_IMAGE = "/logo_qa.png";

const getValidImageSrc = (imageSrc: string | undefined | null): string => {
  if (!imageSrc || imageSrc.trim() === "") return FALLBACK_IMAGE;
  return imageSrc;
};

const handleImageError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const target = e.target as HTMLImageElement;
  if (target.src !== FALLBACK_IMAGE && !target.src.endsWith(FALLBACK_IMAGE)) {
    target.src = FALLBACK_IMAGE;
  }
};

export interface ArticleDetailItem {
  _id: string;
  title: string;
  description: string;
  slug: string;
  content: string;
  urlToImage: string;
  publishedAt: string;
  source: string;
  author: string;
  personName?: string;
  captionType?: "ARTICLE" | "VIEW POINT";
  categories?: string[];
}

interface ArticleDetailProps {
  article: ArticleDetailItem;
  relatedArticles: ArticleDetailItem[];
}

const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.ama.ama_legal_solutions";
const APP_STORE_URL =
  "https://apps.apple.com/in/app/ama-legal-solutions/id6755156186";

const formatDate = (iso: string) => {
  if (!iso) return "Recent Publication";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
};

const processContent = (html: string) => {
  if (!html) return { content: "", sections: [] as { id: string; title: string }[] };

  const sanitized = html.replace(/&amp;amp;/g, "&").replace(/&amp;/g, "&");
  const sections: { id: string; title: string }[] = [];
  const used = new Set<string>();

  let content = sanitized.replace(/<(h[23])(.*?)>(.*?)<\/\1>/gi, (match, tag, attrs, title) => {
    const cleanTitle = title.replace(/<[^>]*>/g, "").trim();
    let id = cleanTitle.toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-");
    if (!id) return match;
    let unique = id;
    let n = 2;
    while (used.has(unique)) unique = `${id}-${n++}`;
    id = unique;
    used.add(id);
    sections.push({ id, title: cleanTitle });
    if (attrs.includes("id=")) return match;
    return `<${tag} id="${id}"${attrs}>${title}</${tag}>`;
  });

  content = content.replace(
    /<table([^>]*)>([\s\S]*?)<\/table>/gi,
    (_match, attrs, tableInner) =>
      `<div class="blog-table-responsive my-6 w-full max-w-full overflow-x-auto rounded-xl border border-slate-200 shadow-xs"><table${attrs}>${tableInner}</table></div>`
  );

  return { content, sections };
};

const ArticleDetail = memo(function ArticleDetail({
  article,
  relatedArticles,
}: ArticleDetailProps) {
  const [currentUrl, setCurrentUrl] = useState("");
  const [activeId, setActiveId] = useState("");

  const { content: processedContent, sections: tocSections } = useMemo(
    () => processContent(article.content || `<p>${article.description}</p>`),
    [article.content, article.description]
  );

  const wordCount = useMemo(
    () => (article.content || "").replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length,
    [article.content]
  );
  const readTime = `${Math.max(1, Math.ceil(wordCount / 200))} Min Read`;

  const displayCategories = useMemo(() => {
    const filtered = (article.categories || []).filter((c) => c && c !== "All");
    return filtered.length > 0 ? filtered : ["Legal Updates"];
  }, [article.categories]);

  const bylineName = article.personName || article.author || "AMA Connect";
  const authorBio = bylineName ? authorBios[bylineName] : undefined;

  useEffect(() => {
    setCurrentUrl(window.location.href);
  }, []);

  useEffect(() => {
    if (tocSections.length === 0) return;
    const handleScroll = () => {
      const headingElements = tocSections
        .map(({ id }) => document.getElementById(id))
        .filter(Boolean) as HTMLElement[];
      let currentActiveId = "";
      for (const el of headingElements) {
        if (el.getBoundingClientRect().top <= 150) {
          currentActiveId = el.id;
        } else {
          break;
        }
      }
      if (!currentActiveId && headingElements.length > 0 && window.scrollY < 300) {
        currentActiveId = headingElements[0].id;
      }
      if (currentActiveId && currentActiveId !== activeId) {
        setActiveId(currentActiveId);
      }
    };
    const timeoutId = setTimeout(handleScroll, 100);
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener("scroll", handleScroll);
    };
  }, [tocSections, activeId]);

  const handleLinkClick = React.useCallback((e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    e.preventDefault();
    const el = document.getElementById(id);
    if (el) {
      const y = el.getBoundingClientRect().top + window.scrollY - 95;
      window.scrollTo({ top: y, behavior: "smooth" });
      window.history.pushState(null, "", `#${id}`);
      setActiveId(id);
    }
  }, []);

  const handleShare = (platform: string) => {
    let shareUrl = "";
    if (platform === "facebook") {
      shareUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(currentUrl)}`;
    } else if (platform === "twitter") {
      shareUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(article.title)}&url=${encodeURIComponent(currentUrl)}`;
    } else if (platform === "linkedin") {
      shareUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(currentUrl)}`;
    } else {
      return;
    }
    window.open(shareUrl, "_blank", "width=600,height=400");
  };

  return (
    <div className="min-h-dvh bg-[#F5F2EB] text-gray-800 pb-16">
      {/* Hero Section */}
      <div className="w-full bg-white pt-12 lg:pt-20 pb-12 px-4 sm:px-6 lg:px-8 border-b border-slate-100">
        <div className="max-w-[1200px] mx-auto">
          <nav className="flex text-xs sm:text-sm font-semibold text-slate-500 gap-1.5 sm:gap-2 items-center mb-6 flex-wrap">
            <Link href="/" className="hover:text-[#D4AF37] transition-colors">Home</Link>
            <span className="text-slate-300">/</span>
            <Link href="/articles" className="hover:text-[#D4AF37] transition-colors">Articles</Link>
            <span className="text-slate-300">/</span>
            <span className="text-[#B8860B] font-bold line-clamp-1 max-w-[260px] sm:max-w-[520px]">
              {article.title}
            </span>
          </nav>

          <div className="flex flex-col lg:flex-row gap-10 items-center mt-6">
            <div className="flex-1 flex flex-col items-start text-left">
              <div className="flex flex-wrap items-center gap-2 mb-4">
                <Link
                  href={`/articles?filter=${encodeURIComponent(
                    article.captionType === "VIEW POINT" ? "View Point" : "Article"
                  )}`}
                  className="inline-flex items-center px-3 py-1 bg-[#30261C] border-l-4 border-[#C9A227] text-[#FAF6EE] rounded-sm text-xs font-extrabold uppercase tracking-wider"
                >
                  {article.captionType || "ARTICLE"}
                </Link>
                {displayCategories.map((cat) => (
                  <Link
                    key={cat}
                    href={`/articles?filter=${encodeURIComponent(cat)}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#B8860B]/10 hover:bg-[#B8860B]/20 border border-[#B8860B]/25 text-[#B8860B] rounded-full text-xs font-extrabold uppercase tracking-wider transition-colors"
                  >
                    {cat}
                  </Link>
                ))}
              </div>

              <h1 className="text-[32px] md:text-[42px] lg:text-[48px] font-extrabold leading-[1.2] text-[#382E26] mb-6">
                {article.title}
              </h1>

              {article.description && (
                <p className="text-[16px] md:text-[18px] text-gray-600 mb-8 leading-relaxed">
                  {article.description}
                </p>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center gap-6 mt-2">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-[#382E26] flex items-center justify-center text-white font-bold text-[16px] overflow-hidden shrink-0 border-2 border-[#D4AF37]/40">
                    {authorBio?.image ? (
                      <img src={authorBio.image} alt={bylineName} className="w-full h-full object-cover" />
                    ) : (
                      bylineName.substring(0, 2).toUpperCase()
                    )}
                  </div>
                  <div>
                    <div className="text-[16px] font-bold text-[#382E26]">{bylineName}</div>
                    <div className="text-[12px] text-gray-500">
                      {article.source || "AMA Connect"} • Published Contributor
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <div className="px-3 py-1.5 rounded-full border border-gray-200 text-[13px] text-gray-600 font-medium bg-white whitespace-nowrap">
                    {formatDate(article.publishedAt)}
                  </div>
                  <div className="px-3 py-1.5 rounded-full border border-gray-200 text-[13px] text-gray-600 font-medium bg-white whitespace-nowrap">
                    {readTime}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex-1 w-full max-w-[580px] lg:max-w-none lg:pl-8 flex justify-center">
              <div className="relative w-full aspect-[16/9] rounded-3xl overflow-hidden shadow-xl border border-[#382E26]/10 bg-[#FAF8F3] flex items-center justify-center p-1.5 sm:p-2">
                <img
                  src={getValidImageSrc(article.urlToImage)}
                  alt={article.title}
                  className="w-full h-full object-contain rounded-2xl"
                  onError={handleImageError}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main 3-Column Content Layout */}
      <div className="container mx-auto px-4 max-w-[1600px] pt-8 pb-8">
        <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr_280px] gap-8 items-start">
          {/* Left TOC */}
          <div className="hidden lg:block sticky top-24">
            {tocSections.length > 0 && (
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-3xs">
                <h4 className="text-xs font-extrabold text-slate-900 uppercase tracking-wider mb-4 border-b border-slate-50 pb-2">
                  On This Page
                </h4>
                <ul className="space-y-3">
                  {tocSections.map((section, idx) => (
                    <li key={idx}>
                      <a
                        href={`#${section.id}`}
                        onClick={(e) => handleLinkClick(e, section.id)}
                        className={`text-xs font-bold transition-colors block leading-snug ${
                          section.id === activeId
                            ? "text-[#B8860B]"
                            : "text-slate-500 hover:text-[#B8860B]"
                        }`}
                      >
                        {section.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Center Article Content */}
          <div className="min-w-0">
            {tocSections.length > 0 && (
              <div className="lg:hidden bg-[#FDFBF7] p-5 rounded-2xl border border-[#D4AF37]/20 shadow-3xs mb-8">
                <h4 className="text-xs font-extrabold text-[#B8860B] uppercase tracking-wider mb-3">
                  On This Page
                </h4>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {tocSections.map((section, idx) => (
                    <a
                      key={idx}
                      href={`#${section.id}`}
                      onClick={(e) => handleLinkClick(e, section.id)}
                      className={`text-xs font-bold transition-colors ${
                        section.id === activeId
                          ? "text-[#B8860B]"
                          : "text-slate-600 hover:text-[#B8860B]"
                      }`}
                    >
                      # {section.title}
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white p-6 md:p-12 rounded-3xl border border-slate-100 shadow-3xs space-y-10">
              <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center border-b border-slate-100 pb-6 gap-4">
                <div className="text-xs md:text-sm text-slate-500 font-medium">
                  By <span className="text-[#B8860B] font-bold">{bylineName}</span> &bull;{" "}
                  <span className="font-semibold text-slate-700">{article.source || "AMA Connect"}</span>{" "}
                  &bull; Published: {formatDate(article.publishedAt)}
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-bold text-slate-700">Share:</span>
                  <button
                    onClick={() => handleShare("facebook")}
                    className="w-8 h-8 rounded-full bg-[#1877F2] text-white flex items-center justify-center hover:opacity-90 transition cursor-pointer"
                    title="Share on Facebook"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24"><path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" /></svg>
                  </button>
                  <button
                    onClick={() => handleShare("twitter")}
                    className="w-8 h-8 rounded-full bg-black text-white flex items-center justify-center hover:opacity-85 transition cursor-pointer"
                    title="Share on X / Twitter"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24"><path d="M23 3a10.9 10.9 0 0 1-3.14 1.53 4.48 4.48 0 0 0-7.86 3v1A10.66 10.66 0 0 1 3 4s-4 9 5 13a11.64 11.64 0 0 1-7 2c9 5 20 0 20-11.5a4.5 4.5 0 0 0-.08-.83A7.72 7.72 0 0 0 23 3z" /></svg>
                  </button>
                  <button
                    onClick={() => handleShare("linkedin")}
                    className="w-8 h-8 rounded-full bg-[#0A66C2] text-white flex items-center justify-center hover:opacity-90 transition cursor-pointer"
                    title="Share on LinkedIn"
                  >
                    <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" /><rect x="2" y="9" width="4" height="12" /><circle cx="4" cy="4" r="2" /></svg>
                  </button>
                </div>
              </div>

              <div
                className="prose prose-lg max-w-none text-slate-700 leading-relaxed tiptap-content"
                dangerouslySetInnerHTML={{ __html: processedContent }}
              />

              <style jsx global>{`
                .tiptap-content { overflow-wrap: break-word; word-wrap: break-word; max-width: 100%; }
                .tiptap-content h1 { font-size: 2em; font-weight: 900; margin-top: 1.5em; margin-bottom: 0.8em; color: #B8860B; }
                .tiptap-content h2 { font-size: 1.65em; font-weight: 800; margin-top: 1.6em; margin-bottom: 0.75em; color: #B8860B; border-left: 4px solid #B8860B; padding-left: 0.75rem; line-height: 1.35; scroll-margin-top: 100px; }
                .tiptap-content h3 { font-size: 1.35em; font-weight: 800; margin-top: 1.3em; margin-bottom: 0.6em; color: #413832; scroll-margin-top: 100px; }
                .tiptap-content h4 { font-size: 1.15em; font-weight: 700; margin-top: 1.1em; margin-bottom: 0.5em; color: #382E26; }
                .tiptap-content p { margin-bottom: 1.2em; line-height: 1.8; color: #334155; text-align: left; }
                .tiptap-content ul { list-style-type: disc; padding-left: 1.5em; margin-bottom: 1.2em; }
                .tiptap-content ol { list-style-type: decimal; padding-left: 1.5em; margin-bottom: 1.2em; }
                .tiptap-content li { margin-bottom: 0.5em; color: #334155; line-height: 1.75; text-align: left; }
                .tiptap-content blockquote { border-left: 4px solid #D2A02A; font-style: italic; color: #475569; background: #fffaf0; padding: 1.25rem 1.5rem; margin: 1.5rem 0; border-radius: 0.75rem; }
                .tiptap-content strong { color: #1e293b; font-weight: 700; }
                .tiptap-content img { border-radius: 0.75rem; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); margin: 2rem 0; max-width: 100%; height: auto; }
                .tiptap-content a { color: #B8860B; text-decoration: underline; text-underline-offset: 2px; font-weight: 600; }
                .blog-table-responsive { width: 100%; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
                .tiptap-content table { width: 100%; border-collapse: separate !important; border-spacing: 0 !important; border: 1px solid #CBD5E1 !important; border-radius: 12px !important; overflow: hidden !important; margin: 2rem 0; font-size: 0.95em; }
                .tiptap-content th { background: #FAF6EC; padding: 0.85rem 1rem; text-align: left; font-weight: 700; border-bottom: 1px solid #CBD5E1; border-right: 1px solid #E2E8F0; color: #2D2219; }
                .tiptap-content td { padding: 0.85rem 1rem; border-bottom: 1px solid #E2E8F0; border-right: 1px solid #E2E8F0; color: #334155; }
              `}</style>

              <BlogCompanyOverview />

              {relatedArticles && relatedArticles.length > 0 && (
                <section className="border-t border-slate-100 pt-12">
                  <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-8">
                    Related Articles
                  </h2>
                  <div className="grid md:grid-cols-2 gap-6">
                    {relatedArticles.map((item) => (
                      <Link key={item._id} href={`/articles/${item.slug}`} className="group">
                        <div className="bg-white border border-slate-150 rounded-2xl overflow-hidden hover:shadow-lg transition-all h-full flex flex-col">
                          <div className="relative w-full aspect-[16/9] bg-[#FAF8F3] border-b border-slate-100 overflow-hidden flex items-center justify-center">
                            <img
                              src={getValidImageSrc(item.urlToImage)}
                              alt={item.title}
                              className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform duration-500"
                              loading="lazy"
                              onError={handleImageError}
                            />
                          </div>
                          <div className="p-5 flex-grow flex flex-col justify-between">
                            <div>
                              <div className="text-[11px] font-bold text-[#B8860B] mb-1.5">
                                {formatDate(item.publishedAt)}
                              </div>
                              <h3 className="text-base sm:text-lg font-extrabold text-slate-900 mb-2 group-hover:text-[#B8860B] transition-colors line-clamp-2">
                                {item.title}
                              </h3>
                              <p className="text-xs text-slate-400 font-semibold mb-4 uppercase">
                                By {item.personName || item.author || "AMA Connect"}
                              </p>
                            </div>
                            <span className="text-[#B8860B] font-extrabold text-xs sm:text-sm flex items-center mt-auto">
                              Read Article →
                            </span>
                          </div>
                        </div>
                      </Link>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>

          {/* Right Sidebar */}
          <div className="space-y-5 sticky top-24">
            <div className="bg-[#413832] rounded-[20px] p-5 text-center shadow-lg relative overflow-hidden flex flex-col items-center">
              <h3 className="text-white text-base font-bold mb-2">Download AMA Connect App</h3>
              <p className="text-slate-300 text-xs mb-4 leading-relaxed">
                Legal articles, lawyer interviews, communities &amp; AMA sessions in one app.
              </p>
              <a
                href={PLAY_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center bg-[#B8860B] hover:bg-[#9E7307] text-white py-2.5 rounded-xl font-bold text-xs transition-colors mb-2"
              >
                Get it on Google Play
              </a>
              <a
                href={APP_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center bg-white/10 hover:bg-white/15 border border-white/15 text-white py-2.5 rounded-xl font-bold text-xs transition-colors"
              >
                Download on App Store
              </a>
            </div>

            <div className="bg-white rounded-[20px] p-5 border border-slate-100 shadow-3xs">
              <h3 className="text-[11px] font-extrabold text-slate-400 uppercase tracking-widest border-b border-slate-100 pb-2 mb-3">
                Contributor
              </h3>
              <h4 className="font-extrabold text-slate-900 text-sm leading-snug">{bylineName}</h4>
              <p className="text-xs text-slate-500 leading-relaxed mt-1">
                Published on AMA Connect. For editorial submissions, write to{" "}
                <a
                  href="mailto:proposals@amalegalsolutions.com"
                  className="text-[#B8860B] font-semibold hover:underline"
                >
                  proposals@amalegalsolutions.com
                </a>
                .
              </p>
              <div className="flex flex-wrap gap-1.5 mt-3">
                {displayCategories.map((cat) => (
                  <Link
                    key={cat}
                    href={`/articles?filter=${encodeURIComponent(cat)}`}
                    className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-[#FAF6EC] text-[#B8860B] border border-[#E9DFCA] hover:bg-[#F2E8D2] transition-colors"
                  >
                    {cat}
                  </Link>
                ))}
              </div>
              <Link
                href="/articles"
                className="inline-flex items-center justify-center gap-1 w-full border border-slate-200 text-slate-700 hover:border-[#B8860B] hover:text-[#B8860B] text-center py-2.5 rounded-xl text-xs font-extrabold transition-all shadow-3xs mt-4"
              >
                Browse All Articles →
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

export default ArticleDetail;
