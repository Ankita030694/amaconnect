import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";

// Named app with its own AMA_FIREBASE_* settings, so it stays independent of the
// FIREBASE_* web config that lib/firebase.ts uses for Ask Me Anything.
const APP_NAME = "media";

// Keep in sync with scripts/migrate-images-to-firebase.mjs
const DEFAULT_BUCKET = "amalegal-app";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Firebase image storage is not configured: ${name} is missing.`);
  }
  return value;
}

/** Server-only access to the Firebase Storage bucket that holds uploaded images. */
export function getMediaBucket() {
  const app =
    getApps().find((existing) => existing.name === APP_NAME) ??
    initializeApp(
      {
        credential: cert({
          projectId: requireEnv("AMA_FIREBASE_PROJECT_ID"),
          clientEmail: requireEnv("AMA_FIREBASE_CLIENT_EMAIL"),
          // Hosting dashboards usually store the key with literal "\n" sequences.
          privateKey: requireEnv("AMA_FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n"),
        }),
        storageBucket: process.env.AMA_FIREBASE_STORAGE_BUCKET || DEFAULT_BUCKET,
      },
      APP_NAME
    );

  return getStorage(app).bucket();
}
