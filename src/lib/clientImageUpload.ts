/**
 * Browser-side image conversion and upload helpers for Admin console pages.
 */

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Converts WebP / AVIF uploads to PNG in the browser so next/og poster composition
 * (which supports PNG, JPEG, GIF, and SVG) renders them reliably.
 */
export async function convertNonOgImageToPngIfNeeded(file: File): Promise<File> {
  const lowerName = (file.name || "").toLowerCase();
  const isWebpOrAvif =
    file.type === "image/webp" ||
    file.type === "image/avif" ||
    lowerName.endsWith(".webp") ||
    lowerName.endsWith(".avif");

  if (!isWebpOrAvif) return file;

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = objectUrl;
      });

      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx || canvas.width === 0 || canvas.height === 0) return file;
      ctx.drawImage(img, 0, 0);

      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!pngBlob) return file;

      const pngName = (file.name || "image").replace(/\.(webp|avif)$/i, "") + ".png";
      return new File([pngBlob], pngName, { type: "image/png" });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return file;
  }
}

/**
 * Validates file size, optionally converts non-OG formats to PNG, and uploads to /api/upload.
 */
export async function uploadAdminImage(
  rawFile: File,
  options?: { convertForOg?: boolean }
): Promise<string> {
  if (rawFile.size > MAX_IMAGE_BYTES) {
    throw new Error("Image is too large. Max size is 10MB.");
  }

  const file = options?.convertForOg
    ? await convertNonOgImageToPngIfNeeded(rawFile)
    : rawFile;

  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch("/api/upload", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || "Upload failed");
  }

  const data = await res.json();
  if (!data?.url) {
    throw new Error("Upload succeeded but returned no image URL.");
  }

  return data.url as string;
}
