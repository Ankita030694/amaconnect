import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { moveInlineImages } from "@/lib/imageStore";
import dbConnect from "@/lib/dbConnect";
import { Article } from "@/lib/models";
import { sanitizeHtml, slugify } from "@/lib/sanitizeHtml";
import { injectCompanyWebsiteLinks } from "@/lib/companyLinks";
import {
  getArticlesFeed,
  invalidateArticleCache,
  normalizeArticleCategories,
} from "@/lib/articleService";

// GET: Fetch articles (paginated/filtered for public feed OR full list for admin)
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const pageParam = searchParams.get("page");
    const filterParam = searchParams.get("filter") || searchParams.get("category") || "All";

    if (pageParam) {
      const page = Math.max(1, parseInt(pageParam, 10) || 1);
      const feed = await getArticlesFeed({ page, filter: filterParam, pageSize: 10 });
      return NextResponse.json(feed);
    }

    await dbConnect();
    const list = await Article.find({})
      .sort({ isPinned: -1, order: 1, publishedAt: -1, createdAt: -1 })
      .exec();
    return NextResponse.json(list);
  } catch (error: any) {
    console.error("Error fetching articles:", error);
    return NextResponse.json(
      { error: error.message || "Failed to fetch articles" },
      { status: 500 }
    );
  }
}

// POST: Publish a new manual article (completely separate from CustomNews)
export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const body = await moveInlineImages(await request.json(), "articles");

    const {
      title,
      description,
      slug,
      content,
      urlToImage,
      publishedAt,
      source,
      author,
      personName,
      captionType,
      categories,
      isPinned,
      order,
      isCollaboration,
      collaboratorName,
      collaboratorLogo,
    } = body;

    if (!title || !description || !urlToImage || !content) {
      return NextResponse.json(
        { error: "Title, description, cover image, and article content are required." },
        { status: 400 }
      );
    }

    let finalSlug = slugify(slug || title) || `article-${Date.now()}`;
    const baseSlug = finalSlug;
    let counter = 2;
    while (await Article.exists({ slug: finalSlug })) {
      finalSlug = `${baseSlug}-${counter++}`;
    }

    const newArticle = new Article({
      title: String(title).trim(),
      description: String(description).trim(),
      slug: finalSlug,
      content: injectCompanyWebsiteLinks(sanitizeHtml(String(content))),
      urlToImage: String(urlToImage).trim(),
      publishedAt: publishedAt || new Date().toISOString(),
      source: String(source || "AMA Connect").trim(),
      author: String(author || "Vanshika Dhiman").trim(),
      personName: String(personName || "").trim(),
      captionType: captionType === "VIEW POINT" ? "VIEW POINT" : "ARTICLE",
      categories: normalizeArticleCategories(categories),
      isPinned: Boolean(isPinned),
      order: Number(order) || 1,
      isCollaboration: Boolean(isCollaboration),
      collaboratorName: Boolean(isCollaboration) ? String(collaboratorName || "").trim() : "",
      collaboratorLogo: Boolean(isCollaboration) ? String(collaboratorLogo || "").trim() : "",
    });

    const saved = await newArticle.save();
    invalidateArticleCache();

    try {
      revalidatePath("/articles");
      revalidatePath(`/articles/${saved.slug}`);
      revalidatePath("/sitemap.xml");
    } catch (revalErr) {
      console.warn("[Articles POST] Revalidate warning:", revalErr);
    }

    return NextResponse.json(saved, { status: 201 });
  } catch (error: any) {
    console.error("Error creating article:", error);
    return NextResponse.json(
      { error: error.message || "Failed to create article" },
      { status: 500 }
    );
  }
}
