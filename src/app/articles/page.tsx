import { Metadata } from "next";
import Footer from "@/components/Footer";
import AppDownloadCTA from "@/components/AppDownloadCTA";
import ArticlesContent from "./ArticlesContent";
import { getArticlesFeed, ArticleSummary } from "@/lib/articleService";

export const revalidate = 300;

export const metadata: Metadata = {
  title: "Legal Articles & View Points | AMA Connect",
  description:
    "Original legal articles, practitioner view points, statutory commentary, and judicial analysis published by advocates and legal experts on AMA Connect.",
  alternates: {
    canonical: "https://www.amaconnect.in/articles",
  },
  openGraph: {
    title: "Legal Articles & View Points | AMA Connect",
    description:
      "Original legal articles, practitioner view points, statutory commentary, and judicial analysis published by advocates and legal experts on AMA Connect.",
    url: "https://www.amaconnect.in/articles",
    siteName: "AMA Connect",
    type: "website",
  },
};

export default async function ArticlesPage() {
  let initialArticles: ArticleSummary[] = [];
  let initialHasMore = false;

  try {
    const feed = await getArticlesFeed({ page: 1, filter: "All", pageSize: 10 });
    initialArticles = feed.articles;
    initialHasMore = feed.hasMore;
  } catch (err) {
    console.error("[ArticlesPage] Error loading articles:", err);
  }

  return (
    <main className="flex-1 flex flex-col min-h-dvh bg-[#F5F3EE] font-sans">
      {/* PAGE HERO HEADER */}
      <section className="pt-10 lg:pt-16 pb-6 px-4 sm:px-6 lg:px-8 max-w-[1280px] mx-auto w-full">
        <div className="flex flex-col md:flex-row md:justify-between md:items-end gap-6 border-b border-[#E8E4DE] pb-8">
          <div className="max-w-3xl">
            <span className="font-semibold uppercase tracking-[0.2em] text-[11px] text-[#C9A227] bg-[#C9A227]/10 px-3.5 py-1 rounded-full border border-[#C9A227]/30">
              ARTICLES &amp; EXPERT VIEW POINTS
            </span>
            <h1 className="font-playfair font-bold text-3xl sm:text-4xl lg:text-5xl text-[#1E1E1E] mt-4 mb-3 leading-tight">
              Legal Articles &amp; <span className="text-[#C9A227] italic font-normal">View Points</span>
            </h1>
            <p className="text-base sm:text-lg text-[#6B6560] leading-relaxed">
              Independent legal commentary, opinion pieces, and practitioner view points authored by advocates and legal professionals across India.
            </p>
          </div>
          <div className="text-xs font-semibold text-[#9C958C] bg-white px-4 py-2 rounded-xl border border-[#E8E4DE] shadow-2xs shrink-0">
            Edition:{" "}
            {new Date().toLocaleDateString("en-US", {
              month: "long",
              day: "2-digit",
              year: "numeric",
            })}
          </div>
        </div>
      </section>

      {/* ARTICLES FEED & INTERACTIVE FILTERS */}
      <ArticlesContent initialArticles={initialArticles} initialHasMore={initialHasMore} />

      <AppDownloadCTA />
      <Footer />
    </main>
  );
}
