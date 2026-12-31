import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { moveInlineImages } from "@/lib/imageStore";
import dbConnect from "@/lib/dbConnect";
import { Article } from "@/lib/models";
import { sanitizeHtml, slugify } from "@/lib/sanitizeHtml";
import { injectCompanyWebsiteLinks } from "@/lib/companyLinks";
import {
  invalidateArticleCache,
  normalizeArticleCategories,
} from "@/lib/articleService";

// GET single article by ID
export async function GET(_request: Request, { params }: any) {
  try {
    await dbConnect();
    const { id } = await params;
    const article = await Article.findById(id);
    if (!article) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(article);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// PUT update existing article
export async function PUT(request: Request, { params }: any) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const { id } = await params;
    const body = await moveInlineImages(await request.json(), "articles");

    if (
      body.title !== undefined &&
      (!body.title || !body.description || !body.urlToImage || !body.content)
    ) {
      return NextResponse.json(
        { error: "Title, description, cover image, and article content are required." },
        { status: 400 }
      );
    }

    const updateDoc: Record<string, any> = { ...body };
    if (updateDoc.categories !== undefined) {
      updateDoc.categories = normalizeArticleCategories(updateDoc.categories);
    }
    if (updateDoc.captionType !== undefined) {
      updateDoc.captionType =
        updateDoc.captionType === "VIEW POINT" ? "VIEW POINT" : "ARTICLE";
    }
    if (updateDoc.content !== undefined) {
      updateDoc.content = injectCompanyWebsiteLinks(sanitizeHtml(String(updateDoc.content)));
    }
    if (updateDoc.slug !== undefined || updateDoc.title !== undefined) {
      let candidateSlug = slugify(updateDoc.slug || updateDoc.title || "");
      if (candidateSlug) {
        const baseSlug = candidateSlug;
        let counter = 2;
        while (await Article.exists({ slug: candidateSlug, _id: { $ne: id } })) {
          candidateSlug = `${baseSlug}-${counter++}`;
        }
        updateDoc.slug = candidateSlug;
      }
    }

    const updated = await Article.findByIdAndUpdate(
      id,
      { $set: updateDoc },
      { new: true }
    );
    if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });

    invalidateArticleCache();

    try {
      revalidatePath("/articles");
      if (updated.slug) revalidatePath(`/articles/${updated.slug}`);
      revalidatePath("/sitemap.xml");
    } catch (revalErr) {
      console.warn("[Articles PUT] Revalidate warning:", revalErr);
    }

    return NextResponse.json(updated);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// DELETE article
export async function DELETE(_request: Request, { params }: any) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user?.email !== process.env.ADMIN_EMAIL) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const { id } = await params;
    const deleted = await Article.findByIdAndDelete(id);
    if (!deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });

    invalidateArticleCache();

    try {
      revalidatePath("/articles");
      if (deleted.slug) revalidatePath(`/articles/${deleted.slug}`);
      revalidatePath("/sitemap.xml");
    } catch (revalErr) {
      console.warn("[Articles DELETE] Revalidate warning:", revalErr);
    }

    return NextResponse.json({ message: "Article deleted successfully" });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
