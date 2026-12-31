import { revalidatePath } from "next/cache";

/** Refreshes every cached page that shows a blog. Call after adding, editing or deleting one. */
export function revalidateBlog(...slugs: string[]) {
  try {
    revalidatePath("/blog");
    for (const slug of new Set(slugs)) revalidatePath(`/blog/${slug}`);
    revalidatePath("/");
    revalidatePath("/sitemap");
    revalidatePath("/sitemap.xml");
  } catch (e) {
    console.error("Failed to revalidate blog pages:", e);
  }
}
