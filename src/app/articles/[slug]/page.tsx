import React, { cache } from "react";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import Script from "next/script";
import dbConnect from "@/lib/dbConnect";
import { Article } from "@/lib/models";
import Footer from "@/components/Footer";
import AppDownloadCTA from "@/components/AppDownloadCTA";
import { sanitizeHtml, slugify } from "@/lib/sanitizeHtml";
import { injectCompanyWebsiteLinks } from "@/lib/companyLinks";
import {
  getCachedArticleBySlug,
  setCachedArticleBySlug,
} from "@/lib/articleService";
import ArticleDetail from "./articledetail";

export const dynamic = "force-dynamic";

const BASE_URL = "https://www.amaconnect.in";

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getArticleBySlug = cache(async (rawSlug: string) => {
  const cleanSlug = decodeURIComponent(rawSlug || "").trim();
  if (!cleanSlug) return null;

  const cached = getCachedArticleBySlug(cleanSlug);
  if (cached) return cached;

  try {
    await dbConnect();
    let doc: any = await Article.findOne({
      slug: { $in: [rawSlug, cleanSlug, cleanSlug.toLowerCase()] },
    }).lean();

    if (!doc) {
      doc = await Article.findOne({
        slug: { $regex: new RegExp(`^${escapeRegex(cleanSlug)}$`, "i") },
      }).lean();
    }

    if (!doc) {
      const candidates = await Article.find({}, { title: 1, slug: 1 }).lean();
      const matched = candidates.find(
        (c: any) =>
          slugify(c.slug || "") === slugify(cleanSlug) ||
          slugify(c.title || "") === slugify(cleanSlug)
      );
      if (matched?._id) {
        doc = await Article.findById(matched._id).lean();
      }
    }

    if (doc) {
      const data = JSON.parse(JSON.stringify(doc));
      const formatted = {
        ...data,
        content: injectCompanyWebsiteLinks(
          sanitizeHtml(data.content || `<p>${data.description || ""}</p>`)
        ),
      };
      setCachedArticleBySlug(cleanSlug, formatted);
      return formatted;
    }
    return null;
  } catch (err) {
    console.error(`[getArticleBySlug] Error for slug "${cleanSlug}":`, err);
    return null;
  }
});

const getRelatedArticles = async (excludeId: string) => {
  try {
    await dbConnect();
    const related = await Article.find(
      { _id: { $ne: excludeId } },
      { content: 0 }
    )
      .sort({ isPinned: -1, publishedAt: -1, createdAt: -1 })
      .limit(4)
      .lean();

    return JSON.parse(JSON.stringify(related));
  } catch (err) {
    console.error("Error fetching related articles:", err);
    return [];
  }
};

type Props = {
  params: Promise<{ slug: string }>;
};

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const article = await getArticleBySlug(slug);
  if (!article) return { title: "Article Not Found | AMA Connect" };

  const url = `${BASE_URL}/articles/${article.slug}`;
  const title = `${article.title} | AMA Connect Articles`;

  return {
    title,
    description: article.description,
    alternates: { canonical: url },
    openGraph: {
      title: article.title,
      description: article.description,
      url,
      siteName: "AMA Connect",
      type: "article",
      publishedTime: article.publishedAt,
      authors: [article.personName || article.author || "AMA Connect"],
      images: article.urlToImage
        ? [{ url: article.urlToImage, width: 1200, height: 675, alt: article.title }]
        : [],
    },
    twitter: {
      card: "summary_large_image",
      title: article.title,
      description: article.description,
      images: article.urlToImage ? [article.urlToImage] : [],
    },
  };
}

function generateSchema(article: any) {
  const url = `${BASE_URL}/articles/${article.slug}`;
  const published = (() => {
    const d = new Date(article.publishedAt);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  })();

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${url}#article`,
        mainEntityOfPage: { "@type": "WebPage", "@id": url },
        headline: article.title,
        description: article.description,
        image: article.urlToImage ? [article.urlToImage] : undefined,
        datePublished: published,
        dateModified: published,
        inLanguage: "en-IN",
        articleSection:
          article.captionType === "VIEW POINT"
            ? "View Point"
            : article.categories?.find((c: string) => c !== "All") || "Article",
        author: {
          "@type": "Person",
          name: article.personName || article.author || "AMA Connect",
        },
        publisher: {
          "@type": "Organization",
          name: "AMA Connect",
          logo: { "@type": "ImageObject", url: `${BASE_URL}/logo2.svg` },
        },
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${url}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: BASE_URL },
          { "@type": "ListItem", position: 2, name: "Articles", item: `${BASE_URL}/articles` },
          { "@type": "ListItem", position: 3, name: article.title, item: url },
        ],
      },
    ],
  };
}

export default async function ArticlePage(props: Props) {
  const { slug } = await props.params;
  const article = await getArticleBySlug(slug);

  if (!article) {
    notFound();
  }

  const relatedArticles = await getRelatedArticles(article._id);
  const schema = generateSchema(article);

  return (
    <div className="flex flex-col min-h-dvh bg-[#F8FAFC]">
      <Script
        id="article-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <main className="flex-grow pt-0">
        <ArticleDetail article={article} relatedArticles={relatedArticles} />
      </main>
      <AppDownloadCTA />
      <Footer />
    </div>
  );
}
