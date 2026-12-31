/**
 * Read-only backup of every image stored in MongoDB.
 *
 *   node scripts/backup-images.mjs
 *
 * Never writes to MongoDB. Output goes to backups/images-<timestamp>/ (git-ignored):
 *   images/<id>.<ext>   exact original bytes from the image_files collection
 *   inline/<name>       images pasted directly into post content as base64
 *   manifest.json       metadata, checksums and which posts use each image
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CONTENT_COLLECTIONS = ["blogs", "lawyer_interviews", "custom_news", "articles"];

const EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

const extensionFor = (contentType) =>
  EXTENSIONS[(contentType || "").toLowerCase().split(";")[0].trim()] ?? "bin";

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

/** Same priority as Next.js: real environment, then .env.local, then .env. */
export function loadEnv() {
  for (const name of [".env.local", ".env"]) {
    const envPath = path.join(rootDir, name);
    if (!fs.existsSync(envPath)) continue;
    for (const [key, value] of Object.entries(parseEnv(fs.readFileSync(envPath, "utf8")))) {
      // parseEnv can also return fragments of quoted multi-line values as keys; skip those.
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !process.env[key]) process.env[key] = value;
    }
  }
}

/** Writes the file, then reads it back from disk to prove the copy is exact. */
function writeVerified(filePath, buffer) {
  const hash = sha256(buffer);
  fs.writeFileSync(filePath, buffer);
  if (sha256(fs.readFileSync(filePath)) !== hash) {
    throw new Error("file on disk does not match the original");
  }
  return hash;
}

async function canDecode(buffer) {
  try {
    const sharp = (await import("sharp")).default;
    await sharp(buffer).metadata();
    return true;
  } catch {
    return false;
  }
}

export async function withRetry(fn, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

export async function backupImages({ db, outDir, log = console.log }) {
  fs.mkdirSync(path.join(outDir, "images"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "inline"), { recursive: true });

  // 1. Find which posts use which images, and save images embedded in the content itself.
  const usedBy = new Map();
  const inline = [];
  const failures = [];
  const posts = {};

  for (const name of CONTENT_COLLECTIONS) {
    posts[name] = 0;
    for await (const doc of db.collection(name).find({})) {
      posts[name]++;
      const postId = String(doc._id);
      const text = JSON.stringify(doc);

      const ids = new Set(
        [...text.matchAll(/\/api\/images\/([a-f0-9]{24})/gi)].map((m) => m[1].toLowerCase())
      );
      for (const id of ids) {
        if (!usedBy.has(id)) usedBy.set(id, []);
        usedBy.get(id).push({ collection: name, id: postId, slug: doc.slug ?? "" });
      }

      let index = 0;
      for (const m of text.matchAll(/data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/gi)) {
        const file = `inline/${name}-${postId}-${index++}.${extensionFor(m[1])}`;
        try {
          const buffer = Buffer.from(m[2], "base64");
          const hash = writeVerified(path.join(outDir, file), buffer);
          inline.push({ file, collection: name, postId, slug: doc.slug ?? "", bytes: buffer.length, sha256: hash });
        } catch (err) {
          failures.push({ id: file, error: err.message });
        }
      }
    }
  }

  // 2. Copy every stored image, one at a time to keep memory use low.
  const collection = db.collection("image_files");
  const ids = [];
  for await (const doc of collection.find({}, { projection: { _id: 1 } })) ids.push(doc._id);
  log(`Found ${ids.length} images in MongoDB.`);

  const images = [];
  for (const [i, _id] of ids.entries()) {
    const id = String(_id);
    try {
      const doc = await withRetry(() => collection.findOne({ _id }, { promoteBuffers: true }));
      if (!doc) throw new Error("image was deleted while the backup was running");
      if (!Buffer.isBuffer(doc.data) || doc.data.length === 0) throw new Error("image has no data");

      const file = `images/${id}.${extensionFor(doc.contentType)}`;
      const hash = writeVerified(path.join(outDir, file), doc.data);
      images.push({
        id,
        file,
        filename: doc.filename,
        contentType: doc.contentType,
        created: doc.created,
        bytes: doc.data.length,
        sha256: hash,
        decodable: await canDecode(doc.data),
        usedBy: usedBy.get(id) ?? [],
      });
    } catch (err) {
      failures.push({ id, error: err.message });
    }
    if ((i + 1) % 50 === 0 || i + 1 === ids.length) log(`  ${i + 1}/${ids.length}`);
  }

  const known = new Set(ids.map(String));
  const manifest = {
    createdAt: new Date().toISOString(),
    complete: failures.length === 0 && images.length === ids.length,
    counts: {
      imagesInMongo: ids.length,
      imagesBackedUp: images.length,
      inlineImagesBackedUp: inline.length,
      totalBytes: [...images, ...inline].reduce((sum, item) => sum + item.bytes, 0),
      usedByCollection: Object.fromEntries(
        CONTENT_COLLECTIONS.map((name) => [
          name,
          images.filter((img) => img.usedBy.some((u) => u.collection === name)).length,
        ])
      ),
      notUsedByAnyPost: images.filter((img) => img.usedBy.length === 0).length,
      notDecodable: images.filter((img) => !img.decodable).length,
      posts,
    },
    failures,
    // Posts that link to an image which no longer exists in MongoDB.
    missingImages: [...usedBy].filter(([id]) => !known.has(id)).map(([id, uses]) => ({ id, usedBy: uses })),
    images,
    inline,
  };
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

async function main() {
  loadEnv();
  if (!process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not set. Add it to .env or .env.local first.");
  }

  const backupsDir = path.join(rootDir, "backups");
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.writeFileSync(path.join(backupsDir, ".gitignore"), "*\n"); // keep backups out of git
  const outDir = path.join(backupsDir, `images-${new Date().toISOString().replace(/[:.]/g, "-")}`);

  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    const db = client.db();
    console.log(`Connected to database "${db.databaseName}" (read-only backup).`);
    const manifest = await backupImages({ db, outDir });

    console.log("\nSummary:", JSON.stringify(manifest.counts, null, 2));
    console.log(`Broken links to missing images: ${manifest.missingImages.length}`);
    console.log(`Saved to: ${outDir}`);

    if (manifest.counts.imagesInMongo === 0) {
      console.error('\nNo images found. Check that MONGODB_URI includes the right database name.');
      process.exitCode = 1;
    } else if (!manifest.complete) {
      console.error(`\nBACKUP INCOMPLETE: ${manifest.failures.length} failed. See "failures" in manifest.json.`);
      process.exitCode = 1;
    } else {
      console.log("\nBACKUP COMPLETE: every image was copied and its checksum matched.");
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("Backup failed:", err.message);
    process.exitCode = 1;
  });
}
