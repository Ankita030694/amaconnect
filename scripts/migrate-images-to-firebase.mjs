/**
 * Copies images from MongoDB (image_files.data) to Firebase Storage, in one folder per
 * kind of post: blogs, interviews, news, articles, and other for images no post uses.
 *
 *   node scripts/migrate-images-to-firebase.mjs                     count only, changes nothing
 *   node scripts/migrate-images-to-firebase.mjs --apply --limit 10  copy 10 images
 *   node scripts/migrate-images-to-firebase.mjs --apply             copy all remaining images
 *   node scripts/migrate-images-to-firebase.mjs --organize          move files from images/ into folders
 *   node scripts/migrate-images-to-firebase.mjs --verify            re-check all copied images
 *
 * Each image is uploaded, then its size and MD5 are compared with the original.
 * MongoDB is only ever read, never changed. Safe to stop and re-run: images already
 * in the bucket are skipped.
 */
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadEnv, withRetry } from "./backup-images.mjs";

const CONCURRENCY = 4;

// Keep in sync with src/lib/firebaseAdmin.ts
const DEFAULT_BUCKET = "amalegal-app";

// Folder for each content collection. Keep folder names in sync with src/lib/imageStore.ts
const FOLDER_BY_COLLECTION = {
  blogs: "blogs",
  lawyer_interviews: "interviews",
  custom_news: "news",
  articles: "articles",
};
const FOLDERS = [...Object.values(FOLDER_BY_COLLECTION), "other"];

// Where the first migration put every image, before folders existed.
const UNSORTED = "images";

const md5 = (buffer) => crypto.createHash("md5").update(buffer).digest("base64");

const matches = (metadata, buffer) =>
  Number(metadata?.size) === buffer.length && metadata?.md5Hash === md5(buffer);

/** Everything already in the bucket, by image id. */
async function listBucket(bucket) {
  const lists = await Promise.all(
    [...FOLDERS, UNSORTED].map((folder) => bucket.getFiles({ prefix: `${folder}/` }))
  );
  return new Map(lists.flatMap(([files]) => files).map((file) => [file.name.split("/").pop(), file]));
}

/** Returns a function giving the folder for an image id, based on which posts link to it. */
export async function loadFolders(db) {
  const folders = new Map();
  for (const [name, folder] of Object.entries(FOLDER_BY_COLLECTION)) {
    for await (const doc of db.collection(name).find({})) {
      for (const [, id] of JSON.stringify(doc).matchAll(/\/api\/images\/([a-f0-9]{24})/gi)) {
        if (!folders.has(id.toLowerCase())) folders.set(id.toLowerCase(), folder);
      }
    }
  }
  return (id) => folders.get(String(id)) ?? "other";
}

async function loadBytes(collection, _id) {
  const doc = await collection.findOne({ _id }, { promoteBuffers: true });
  if (!doc) throw new Error("image no longer exists in MongoDB");
  if (!Buffer.isBuffer(doc.data) || doc.data.length === 0) throw new Error("image has no data");
  return doc;
}

/** Runs `work` for every id, a few at a time, collecting failures instead of stopping. */
async function forEachImage(ids, work, log) {
  const failures = [];
  let next = 0;
  let finished = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < ids.length) {
        const _id = ids[next++];
        try {
          await withRetry(() => work(_id));
        } catch (err) {
          failures.push({ id: String(_id), error: err.message });
        }
        finished++;
        if (finished % 50 === 0 || finished === ids.length) log(`  ${finished}/${ids.length}`);
      }
    })
  );
  return failures;
}

/** Ids of all images in MongoDB, newest first, split by whether the bucket has them. */
export async function compareStores({ collection, bucket }) {
  const [docs, stored] = await Promise.all([
    collection.find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).toArray(),
    listBucket(bucket),
  ]);
  const ids = docs.map((doc) => doc._id);
  return {
    stored,
    copied: ids.filter((_id) => stored.has(String(_id))),
    pending: ids.filter((_id) => !stored.has(String(_id))),
  };
}

export async function migrateImages({ collection, bucket, folderFor, limit = 0, log = console.log }) {
  const { pending } = await compareStores({ collection, bucket });
  const ids = limit > 0 ? pending.slice(0, limit) : pending;
  const migrated = [];
  const failures = await forEachImage(
    ids,
    async (_id) => {
      const doc = await loadBytes(collection, _id);
      const file = bucket.file(`${folderFor(_id)}/${_id}`);
      await file.save(doc.data, {
        resumable: false,
        metadata: {
          contentType: doc.contentType || "image/png",
          metadata: { originalName: encodeURIComponent(doc.filename || "") },
        },
      });
      const [metadata] = await file.getMetadata();
      if (!matches(metadata, doc.data)) throw new Error("uploaded copy does not match the original");
      migrated.push(String(_id));
    },
    log
  );
  return { selected: ids.length, migrated, failures };
}

/** Moves files from images/ into their folder. The old file goes only once the new one matches. */
export async function organizeImages({ bucket, folderFor, log = console.log }) {
  const [files] = await bucket.getFiles({ prefix: `${UNSORTED}/` });
  const moved = {};
  const failures = await forEachImage(
    files.map((file) => file.name.split("/").pop()),
    async (id) => {
      const source = bucket.file(`${UNSORTED}/${id}`);
      const folder = folderFor(id);
      const target = bucket.file(`${folder}/${id}`);
      await source.copy(target);
      const [[before], [after]] = await Promise.all([source.getMetadata(), target.getMetadata()]);
      if (
        before.size !== after.size ||
        before.md5Hash !== after.md5Hash ||
        before.contentType !== after.contentType
      ) {
        throw new Error("moved copy does not match");
      }
      await source.delete();
      moved[folder] = (moved[folder] ?? 0) + 1;
    },
    log
  );
  return { selected: files.length, moved, failures };
}

export async function verifyImages({ collection, bucket, log = console.log }) {
  const { stored, copied } = await compareStores({ collection, bucket });
  const failures = await forEachImage(
    copied,
    async (_id) => {
      const doc = await loadBytes(collection, _id);
      if (!matches(stored.get(String(_id)).metadata, doc.data)) {
        throw new Error("Firebase copy is different from the original");
      }
    },
    log
  );
  return { checked: copied.length, failures };
}

async function openBucket() {
  const required = [
    "AMA_FIREBASE_PROJECT_ID",
    "AMA_FIREBASE_CLIENT_EMAIL",
    "AMA_FIREBASE_PRIVATE_KEY",
  ];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0) throw new Error(`Missing in .env: ${missing.join(", ")}`);

  const { cert, initializeApp } = await import("firebase-admin/app");
  const { getStorage } = await import("firebase-admin/storage");
  const app = initializeApp({
    credential: cert({
      projectId: process.env.AMA_FIREBASE_PROJECT_ID,
      clientEmail: process.env.AMA_FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.AMA_FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    }),
    storageBucket: process.env.AMA_FIREBASE_STORAGE_BUCKET || DEFAULT_BUCKET,
  });
  return getStorage(app).bucket();
}

function parseArgs(argv) {
  const options = { apply: false, organize: false, verify: false, limit: 0 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") options.apply = true;
    else if (argv[i] === "--organize") options.organize = true;
    else if (argv[i] === "--verify") options.verify = true;
    else if (argv[i] === "--limit") {
      options.limit = Number(argv[++i]);
      if (!Number.isInteger(options.limit) || options.limit < 1) {
        throw new Error("--limit needs a whole number, for example --limit 10");
      }
    } else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if ([options.apply, options.organize, options.verify].filter(Boolean).length > 1) {
    throw new Error("Use only one of --apply, --organize and --verify");
  }
  return options;
}

function report(failures) {
  for (const failure of failures.slice(0, 20)) console.error(`  FAILED ${failure.id}: ${failure.error}`);
  if (failures.length > 0) {
    console.error(`${failures.length} failed. Originals in MongoDB are untouched; run the command again to retry.`);
    process.exitCode = 1;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  loadEnv();
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set in .env");

  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    const db = client.db();
    const collection = db.collection("image_files");
    const bucket = await openBucket();
    const [{ copied, pending, stored }, folderFor] = await Promise.all([
      compareStores({ collection, bucket }),
      loadFolders(db),
    ]);
    console.log(
      `Images: ${copied.length + pending.length} in MongoDB, ${copied.length} copied to Firebase, ${pending.length} still to copy.`
    );
    const inFolder = {};
    for (const file of stored.values()) {
      const folder = file.name.split("/")[0];
      inFolder[folder] = (inFolder[folder] ?? 0) + 1;
    }
    console.log("Files per folder now:", inFolder);

    if (options.verify) {
      const { checked, failures } = await verifyImages({ collection, bucket });
      console.log(`Checked ${checked}, matching ${checked - failures.length}.`);
      report(failures);
    } else if (options.apply) {
      const { migrated, failures } = await migrateImages({
        collection,
        bucket,
        folderFor,
        limit: options.limit,
      });
      console.log(`Copied and verified ${migrated.length} images.`);
      if (options.limit > 0) migrated.slice(0, 20).forEach((id) => console.log(`  /api/images/${id}`));
      report(failures);
    } else if (options.organize) {
      const { moved, failures } = await organizeImages({ bucket, folderFor });
      console.log("Moved into folders:", moved);
      report(failures);
    } else {
      const planned = {};
      for (const [id, file] of stored) {
        if (file.name.startsWith(`${UNSORTED}/`)) planned[folderFor(id)] = (planned[folderFor(id)] ?? 0) + 1;
      }
      if (Object.keys(planned).length > 0) console.log("--organize would move:", planned);
      console.log("Count only. Nothing was changed. Add --apply to copy.");
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("Migration failed:", err.message);
    process.exitCode = 1;
  });
}
