import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";
import { getMediaBucket } from "@/lib/firebaseAdmin";
import { ImageFile } from "@/lib/models";

export interface StoredImage {
  buffer: Buffer;
  contentType: string;
}

// Bucket folders, one per kind of post. Keep in sync with scripts/migrate-images-to-firebase.mjs
const IMAGE_FOLDERS = ["blogs", "interviews", "news", "articles", "other"] as const;
export type ImageFolder = (typeof IMAGE_FOLDERS)[number];

const storagePathFor = (folder: ImageFolder, id: string) => `${folder}/${id.toLowerCase()}`;

/**
 * The folder for an upload, from the admin page it was sent from (/authority/<folder>).
 * The editor and image tools are shared between those pages, so the page decides.
 */
export function imageFolderFor(request: Request): ImageFolder {
  const page = request.headers.get("referer")?.match(/\/authority\/([a-z]+)/)?.[1];
  return IMAGE_FOLDERS.find((folder) => folder === page) ?? "other";
}

/**
 * Saves an image to Firebase Storage.
 * Returns the public URL (/api/images/<id>) to store in posts.
 */
export async function saveImage(params: {
  buffer: Buffer;
  contentType: string;
  filename: string;
  folder: ImageFolder;
}): Promise<string> {
  const { buffer, contentType, filename, folder } = params;
  const id = new mongoose.Types.ObjectId().toString();

  await getMediaBucket()
    .file(storagePathFor(folder, id))
    .save(buffer, {
      resumable: false,
      metadata: { contentType, metadata: { originalName: encodeURIComponent(filename) } },
    });

  return `/api/images/${id}`;
}

// Pictures pasted into the editor arrive inside the post itself as base64 text.
const INLINE_IMAGE =
  /data:(image\/(?:png|jpe?g|gif|webp|avif|bmp));base64,((?:[A-Za-z0-9+/=]|\\[rn])+)/gi;

/**
 * Moves pictures embedded in a submitted post to Firebase Storage and puts their
 * URLs in the post instead, so MongoDB only ever receives text.
 */
export async function moveInlineImages(post: any, folder: ImageFolder): Promise<any> {
  const json = JSON.stringify(post);
  const urls = new Map<string, string>();

  for (const [dataUri, contentType, base64] of json.matchAll(INLINE_IMAGE)) {
    if (urls.has(dataUri)) continue;
    const url = await saveImage({
      buffer: Buffer.from(base64.replace(/\\[rn]/g, ""), "base64"),
      contentType: contentType.toLowerCase(),
      filename: "pasted-image",
      folder,
    });
    urls.set(dataUri, url);
  }

  if (urls.size === 0) return post;
  return JSON.parse(json.replace(INLINE_IMAGE, (dataUri) => urls.get(dataUri) ?? dataUri));
}

/** Finds and downloads an image. Its URL has no folder, so all folders are checked at once. */
async function readFromFirebase(id: string): Promise<StoredImage | null> {
  const bucket = getMediaBucket();
  const lookups = await Promise.allSettled(
    IMAGE_FOLDERS.map(async (folder) => {
      const file = bucket.file(storagePathFor(folder, id));
      const [metadata] = await file.getMetadata();
      return { file, contentType: metadata.contentType || "image/png" };
    })
  );

  for (const lookup of lookups) {
    if (lookup.status === "fulfilled") {
      const [buffer] = await lookup.value.file.download();
      return { buffer, contentType: lookup.value.contentType };
    }
  }

  const failed = lookups.find(
    (lookup) => lookup.status === "rejected" && lookup.reason?.code !== 404
  );
  if (failed) throw (failed as PromiseRejectedResult).reason;
  return null;
}

/**
 * Loads an image by id from Firebase Storage. Images that have not been migrated,
 * or that Firebase fails to return, are served from MongoDB if a copy exists there.
 */
export async function readImage(id: string): Promise<StoredImage | null> {
  let storageError: unknown;

  try {
    const image = await readFromFirebase(id);
    if (image) return image;
  } catch (error: any) {
    storageError = error;
    console.error(`Firebase Storage read failed for image ${id}, trying MongoDB:`, error?.message);
  }

  await dbConnect();
  // Not .lean(): Mongoose must hydrate `data` as a Node Buffer.
  const legacy = await ImageFile.findById(id);
  if (legacy?.data) {
    return { buffer: legacy.data as Buffer, contentType: legacy.contentType || "image/png" };
  }

  if (storageError) throw storageError;
  return null;
}
