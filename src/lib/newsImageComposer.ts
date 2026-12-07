import React from "react";
import { ImageResponse } from "next/og";

export const POSTER_WIDTH = 1200;
export const POSTER_HEIGHT = 675;

const ILLUSTRATION_BOX_SIZE = 448;

export interface ComposeNewsPosterOptions {
  headline: string;
  category?: string;
  illustrationBuffer?: Buffer | null;
  illustrationMimeType?: string;
  isCollaboration?: boolean;
  collaboratorName?: string;
  collaboratorLogoBuffer?: Buffer | null;
  collaboratorLogoMimeType?: string;
  collaboratorLogoWidth?: number;
  collaboratorLogoHeight?: number;
}

export interface ComposeNewsPosterResult {
  buffer: Buffer;
  contentType: string;
  width: number;
  height: number;
}

export interface DetectedImageInfo {
  mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/svg+xml" | "image/webp";
  width: number;
  height: number;
}

/**
 * Pure-JS image magic-byte & dimension detector (zero native sharp dependency).
 * Supports PNG, JPEG, GIF, SVG, and WebP.
 */
export function detectImageBufferInfo(buf: Buffer): DetectedImageInfo | null {
  if (!buf || buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) {
      return { mimeType: "image/png", width, height };
    }
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) {
      return { mimeType: "image/gif", width, height };
    }
  }

  // JPEG: FF D8 FF -> scan SOF markers for dimensions
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segmentLen = buf.readUInt16BE(offset);
      if (segmentLen < 2) break;
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) {
          return { mimeType: "image/jpeg", width, height };
        }
      }
      offset += segmentLen;
    }
    // Valid JPEG even if SOF wasn't parsed (fallback square assumption)
    return { mimeType: "image/jpeg", width: 512, height: 512 };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (width > 0 && height > 0) return { mimeType: "image/webp", width, height };
    } else if (chunk === "VP8 " && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { mimeType: "image/webp", width, height };
    } else if (chunk === "VP8L" && buf.length >= 25) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { mimeType: "image/webp", width, height };
    }
    return { mimeType: "image/webp", width: 256, height: 256 };
  }

  // SVG text check (handles BOM, XML declarations, DOCTYPE, and Illustrator comments)
  const headStr = buf
    .subarray(0, Math.min(buf.length, 2048))
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!DOCTYPE[\s\S]*?>\s*)?<svg\b/i.test(headStr)) {
    const svgTag = headStr.match(/<svg\b[^>]*>/i)?.[0] || "";
    const wMatch = svgTag.match(/\bwidth=["'](\d+(?:\.\d+)?)/i);
    const hMatch = svgTag.match(/\bheight=["'](\d+(?:\.\d+)?)/i);
    const vbMatch = svgTag.match(/\bviewBox=["'][\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)["']/i);
    const width = Math.round(parseFloat(wMatch?.[1] || vbMatch?.[1] || "200"));
    const height = Math.round(parseFloat(hMatch?.[1] || vbMatch?.[2] || "200"));
    if (width > 0 && height > 0) {
      return { mimeType: "image/svg+xml", width, height };
    }
  }

  return null;
}

function cleanText(raw: string): string {
  return (raw || "")
    .replace(/\u2014|\u2013|—/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

// Embedded official AMA CONNECT vector logo (identical to public/logo2.svg — never "AMA Legal Solutions")
const AMA_CONNECT_LOGO_SVG = `<svg width="450" height="141" viewBox="0 0 450 141" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M94.1992 101.194L79.3004 140.041H75.4555V101.194H65.8433L55.27 120.857L45.1772 101.194H35.565V140.041H30.7589L16.3407 101.194H8.17034L0 122.296L0.961217 52.2754H114.385V133.326L102.37 101.194H94.1992Z" fill="#30261C"/>
<path d="M12.5017 110.786L7.21498 125.653H17.7884L12.5017 110.786Z" fill="#30261C"/>
<path d="M3.36863 139.561L6.25228 130.928H18.2675L21.6317 139.561H3.36863Z" fill="#30261C"/>
<path d="M98.0403 110.306L92.7536 125.173H103.327L98.0403 110.306Z" fill="#30261C"/>
<path d="M88.9072 139.081L91.7909 130.449H103.806L107.17 139.081H88.9072Z" fill="#30261C"/>
<path d="M44.2209 139.561V117.5L53.3524 133.326H58.1585L66.3289 117.5V139.561H44.2209Z" fill="#30261C"/>
<path d="M0.477732 49.8775V46.5203H113.901V49.8775H0.477732Z" fill="#30261C"/>
<path d="M0.477732 43.6428V40.2856H113.901V43.6428H0.477732Z" fill="#30261C"/>
<path d="M0.477732 37.8877V34.5305H113.901V37.8877H0.477732Z" fill="#30261C"/>
<path d="M0.477732 33.0919V26.3776H113.901V33.0919H0.477732Z" fill="#30261C"/>
<path d="M119.666 141V34.0511L158.115 120.378L119.666 141Z" fill="#D29E0D"/>
<path d="M161.961 6.23473L123.512 24.9388L161 113.184L161.961 6.23473Z" fill="#D29E0D"/>
<path d="M47.0967 0L0.477732 21.102H114.863L162.052 0H47.0967Z" fill="#D29E0D"/>
<path d="M201.238 23.735H208.92L223.244 62.6666H215.451L211.829 52.9611H198.219L194.652 62.6666H186.86L201.238 23.735ZM210.457 47.6423L205.079 31.5761L199.481 47.6423H210.457Z" fill="#2D2319"/>
<path d="M258.743 62.6666V37.1143L248.755 56.1415H244.529L234.542 37.1143V62.6666H226.968V23.735H235.09L246.615 45.8876L258.249 23.735H266.316V62.6666H258.743Z" fill="#2D2319"/>
<path d="M284.493 23.735H292.176L306.5 62.6666H298.707L295.085 52.9611H281.475L277.908 62.6666H270.115L284.493 23.735ZM293.713 47.6423L288.335 31.5761L282.737 47.6423H293.713Z" fill="#2D2319"/>
<path d="M188.286 97.7599C188.286 95.3838 188.707 93.0626 189.549 90.7961C190.427 88.4931 191.689 86.4095 193.335 84.5451C194.981 82.6442 196.994 81.1455 199.372 80.0488C201.75 78.9156 204.457 78.349 207.494 78.349C211.079 78.349 214.17 79.1349 216.768 80.7068C219.402 82.2787 221.359 84.3258 222.64 86.8481L216.823 90.851C216.164 89.3887 215.305 88.2372 214.244 87.3965C213.183 86.5191 212.049 85.916 210.841 85.587C209.634 85.2214 208.445 85.0386 207.274 85.0386C205.372 85.0386 203.707 85.4225 202.28 86.1901C200.89 86.9578 199.719 87.9631 198.768 89.206C197.817 90.4488 197.103 91.838 196.628 93.3733C196.189 94.9086 195.969 96.444 195.969 97.9793C195.969 99.6974 196.244 101.361 196.792 102.969C197.341 104.541 198.11 105.948 199.097 107.191C200.122 108.398 201.329 109.366 202.719 110.097C204.146 110.792 205.701 111.139 207.384 111.139C208.591 111.139 209.817 110.938 211.061 110.536C212.305 110.134 213.457 109.494 214.518 108.617C215.579 107.74 216.402 106.606 216.988 105.217L223.189 108.781C222.42 110.719 221.158 112.364 219.402 113.716C217.683 115.069 215.744 116.093 213.585 116.787C211.427 117.482 209.286 117.829 207.164 117.829C204.384 117.829 201.841 117.262 199.536 116.129C197.231 114.959 195.238 113.424 193.555 111.523C191.908 109.586 190.61 107.429 189.658 105.053C188.744 102.64 188.286 100.209 188.286 97.7599Z" fill="#2D2319"/>
<path d="M243.864 117.774C241.011 117.774 238.413 117.226 236.072 116.129C233.767 115.032 231.773 113.552 230.09 111.688C228.444 109.787 227.163 107.666 226.249 105.327C225.334 102.951 224.877 100.52 224.877 98.0341C224.877 95.4387 225.352 92.9712 226.304 90.6316C227.291 88.2555 228.627 86.1536 230.31 84.3258C232.029 82.4615 234.041 80.9992 236.346 79.9391C238.688 78.8425 241.249 78.2941 244.029 78.2941C246.846 78.2941 249.407 78.8607 251.712 79.994C254.053 81.1272 256.047 82.6442 257.694 84.5451C259.34 86.446 260.621 88.5662 261.535 90.9058C262.45 93.2453 262.907 95.658 262.907 98.1438C262.907 100.703 262.432 103.17 261.48 105.546C260.529 107.886 259.194 109.988 257.474 111.852C255.791 113.68 253.779 115.124 251.438 116.184C249.133 117.244 246.608 117.774 243.864 117.774ZM232.56 98.0341C232.56 99.7157 232.816 101.342 233.328 102.914C233.84 104.486 234.572 105.894 235.523 107.136C236.511 108.343 237.7 109.312 239.09 110.043C240.517 110.737 242.127 111.084 243.919 111.084C245.749 111.084 247.377 110.719 248.803 109.988C250.23 109.22 251.419 108.215 252.371 106.972C253.322 105.692 254.035 104.285 254.511 102.75C255.023 101.178 255.279 99.606 255.279 98.0341C255.279 96.3526 255.005 94.7441 254.456 93.2088C253.944 91.6369 253.194 90.2478 252.206 89.0415C251.255 87.7986 250.066 86.8298 248.639 86.1353C247.249 85.4042 245.675 85.0386 243.919 85.0386C242.053 85.0386 240.407 85.4225 238.98 86.1901C237.59 86.9212 236.419 87.9082 235.468 89.1511C234.517 90.394 233.785 91.7831 233.273 93.3185C232.797 94.8538 232.56 96.4257 232.56 98.0341Z" fill="#2D2319"/>
<path d="M275.741 92.4959V117.5H268.168V78.5683H274.204L294.345 104.23V78.6231H301.918V117.5H295.607L275.741 92.4959Z" fill="#2D2319"/>
<path d="M317.047 92.4959V117.5H309.474V78.5683H315.511L335.651 104.23V78.6231H343.224V117.5H336.913L317.047 92.4959Z" fill="#2D2319"/>
<path d="M377.835 110.865V117.5H350.78V78.5683H377.341V85.2031H358.354V94.5796H374.762V100.721H358.354V110.865H377.835Z" fill="#2D2319"/>
<path d="M380.134 97.7599C380.134 95.3838 380.555 93.0626 381.396 90.7961C382.274 88.4931 383.537 86.4095 385.183 84.5451C386.829 82.6442 388.842 81.1455 391.22 80.0488C393.598 78.9156 396.305 78.349 399.342 78.349C402.927 78.349 406.018 79.1349 408.616 80.7068C411.25 82.2787 413.207 84.3258 414.488 86.8481L408.671 90.851C408.012 89.3887 407.152 88.2372 406.092 87.3965C405.031 86.5191 403.896 85.916 402.689 85.587C401.482 85.2214 400.293 85.0386 399.122 85.0386C397.22 85.0386 395.555 85.4225 394.128 86.1901C392.738 86.9578 391.567 87.9631 390.616 89.206C389.665 90.4488 388.951 91.838 388.476 93.3733C388.037 94.9086 387.817 96.444 387.817 97.9793C387.817 99.6974 388.092 101.361 388.64 102.969C389.189 104.541 389.957 105.948 390.945 107.191C391.97 108.398 393.177 109.366 394.567 110.097C395.994 110.792 397.549 111.139 399.232 111.139C400.439 111.139 401.665 110.938 402.909 110.536C404.152 110.134 405.305 109.494 406.366 108.617C407.427 107.74 408.25 106.606 408.835 105.217L415.037 108.781C414.268 110.719 413.006 112.364 411.25 113.716C409.531 115.069 407.591 116.093 405.433 116.787C403.274 117.482 401.134 117.829 399.012 117.829C396.232 117.829 393.689 117.262 391.384 116.129C389.079 114.959 387.085 113.424 385.403 111.523C383.756 109.586 382.457 107.429 381.506 105.053C380.592 102.64 380.134 100.209 380.134 97.7599Z" fill="#2D2319"/>
<path d="M448.707 85.2031H436.25V117.5H428.731V85.2031H416.274V78.5683H448.707V85.2031Z" fill="#2D2319"/>
<path d="M444.45 12.4693L442.604 9.26949H441.601V12.4693H440.286V4.46974H443.054C443.669 4.46974 444.188 4.57717 444.611 4.79203C445.042 5.00688 445.361 5.29464 445.568 5.65529C445.784 6.01594 445.891 6.4188 445.891 6.86386C445.891 7.38566 445.738 7.86141 445.43 8.29113C445.13 8.71317 444.665 9.00092 444.034 9.15439L446.018 12.4693H444.45ZM441.601 8.22206H443.054C443.546 8.22206 443.915 8.09929 444.161 7.85374C444.415 7.60819 444.542 7.27823 444.542 6.86386C444.542 6.44949 444.419 6.12721 444.173 5.89701C443.927 5.65913 443.554 5.54019 443.054 5.54019H441.601V8.22206Z" fill="#30261C"/>
<path d="M450 8.15315C450 12.1262 446.772 15.347 442.791 15.347C438.81 15.347 435.582 12.1262 435.582 8.15315C435.582 4.18008 438.81 0.959277 442.791 0.959277C446.772 0.959277 450 4.18008 450 8.15315ZM436.577 8.15315C436.577 11.578 439.358 14.3545 442.791 14.3545C446.223 14.3545 449.005 11.578 449.005 8.15315C449.005 4.72828 446.223 1.95188 442.791 1.95188C439.358 1.95188 436.577 4.72828 436.577 8.15315Z" fill="#30261C"/>
</svg>`;

const AMA_LOGO_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  AMA_CONNECT_LOGO_SVG,
  "utf8"
).toString("base64")}`;

const FALLBACK_ILLUSTRATION_SVG = `<svg width="448" height="448" viewBox="0 0 448 448" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FDF9F0"/>
      <stop offset="100%" stop-color="#F1E5CC"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#D4AF37"/>
      <stop offset="100%" stop-color="#B8860B"/>
    </linearGradient>
  </defs>
  <rect width="448" height="448" fill="url(#bg)"/>
  <circle cx="224" cy="212" r="146" fill="#C9A227" fill-opacity="0.11"/>
  <circle cx="224" cy="212" r="108" fill="#30261C" fill-opacity="0.06"/>
  <rect x="128" y="328" width="192" height="16" rx="8" fill="#30261C"/>
  <rect x="156" y="310" width="136" height="14" rx="6" fill="url(#gold)"/>
  <rect x="216" y="128" width="16" height="184" rx="8" fill="#30261C"/>
  <circle cx="224" cy="122" r="16" fill="url(#gold)"/>
  <rect x="122" y="152" width="204" height="10" rx="5" fill="#30261C"/>
  <line x1="146" y1="162" x2="118" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
  <line x1="146" y1="162" x2="174" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
  <path d="M110 236 Q146 266 182 236 Z" fill="url(#gold)"/>
  <line x1="302" y1="162" x2="274" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
  <line x1="302" y1="162" x2="330" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
  <path d="M266 236 Q302 266 338 236 Z" fill="url(#gold)"/>
</svg>`;

const FALLBACK_ILLUSTRATION_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  FALLBACK_ILLUSTRATION_SVG,
  "utf8"
).toString("base64")}`;

const GOLD_X_SVG = `<svg width="26" height="26" viewBox="0 0 26 26" xmlns="http://www.w3.org/2000/svg">
  <line x1="4" y1="4" x2="22" y2="22" stroke="#C9A227" stroke-width="4.8" stroke-linecap="round"/>
  <line x1="22" y1="4" x2="4" y2="22" stroke="#C9A227" stroke-width="4.8" stroke-linecap="round"/>
</svg>`;

const GOLD_X_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  GOLD_X_SVG,
  "utf8"
).toString("base64")}`;

type FontSpec = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 500 | 600 | 700 | 800;
  style: "normal";
};

let cachedNotoFonts: FontSpec[] | null = null;

/**
 * Loads Noto Sans (600 SemiBold & 800 ExtraBold TTF, which natively includes ₹)
 * once per serverless instance with a tight timeout. Falls back safely to next/og's
 * bundled Geist font if network fetch fails.
 */
async function loadPosterFonts(): Promise<FontSpec[] | undefined> {
  if (cachedNotoFonts && cachedNotoFonts.length > 0) {
    return cachedNotoFonts;
  }

  try {
    const cssRes = await fetch(
      "https://fonts.googleapis.com/css2?family=Noto+Sans:wght@600;800",
      {
        headers: { "User-Agent": "Mozilla/4.0" },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!cssRes.ok) return undefined;
    const css = await cssRes.text();

    const matches = Array.from(
      css.matchAll(/font-weight:\s*(\d+)[\s\S]*?url\((https:\/\/[^)]+\.ttf)\)/gi)
    );
    if (matches.length === 0) return undefined;

    const loaded = await Promise.all(
      matches.map(async (m) => {
        const weight = parseInt(m[1], 10) as 600 | 800;
        const url = m[2];
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) return null;
        const data = await r.arrayBuffer();
        return {
          name: "Noto Sans",
          data,
          weight,
          style: "normal" as const,
        };
      })
    );

    const valid = loaded.filter(Boolean) as FontSpec[];
    if (valid.length > 0) {
      cachedNotoFonts = valid;
      return valid;
    }
  } catch {
    // Gracefully fall back to next/og's built-in Geist font
  }
  return undefined;
}

function getHeadlineTypography(headline: string): {
  text: string;
  fontSize: number;
  lineHeight: number;
} {
  let text = cleanText(headline) || "Latest Legal News & Court Update";
  if (text.length > 155) {
    text = `${text.slice(0, 152).trimEnd().replace(/[,.;:-]+$/, "")}...`;
  }

  if (text.length <= 45) return { text, fontSize: 42, lineHeight: 1.18 };
  if (text.length <= 72) return { text, fontSize: 36, lineHeight: 1.2 };
  if (text.length <= 98) return { text, fontSize: 32, lineHeight: 1.22 };
  if (text.length <= 125) return { text, fontSize: 28, lineHeight: 1.24 };
  return { text, fontSize: 25, lineHeight: 1.25 };
}

function computeFittedDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  const safeW = srcWidth > 0 ? srcWidth : maxHeight;
  const safeH = srcHeight > 0 ? srcHeight : maxHeight;
  const scale = Math.min(maxWidth / safeW, maxHeight / safeH);
  return {
    width: Math.max(24, Math.round(safeW * scale)),
    height: Math.max(24, Math.round(safeH * scale)),
  };
}

function getPublisherInitials(name: string): string {
  const cleanName = cleanText(name) || "PP";
  const words = cleanName
    .split(/[\s/&,+_-]+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter(
      (w) =>
        w.length > 0 &&
        !["and", "of", "the", "for", "in", "by"].includes(w.toLowerCase())
    );
  return words.length >= 2
    ? `${words[0][0]}${words[1][0]}`.toUpperCase()
    : (words[0] || cleanName).slice(0, 2).toUpperCase();
}

function bufferToSupportedDataUri(
  buf?: Buffer | null,
  hintMime?: string,
  hintW?: number,
  hintH?: number
): { dataUri: string; width: number; height: number } | null {
  if (!buf || buf.length < 32) return null;

  const detected = detectImageBufferInfo(buf);
  const mime = detected?.mimeType || hintMime;

  // Satori supports PNG, JPEG, GIF, and SVG natively (skip WebP/ICO here unless pre-converted)
  if (
    mime !== "image/png" &&
    mime !== "image/jpeg" &&
    mime !== "image/gif" &&
    mime !== "image/svg+xml"
  ) {
    return null;
  }

  return {
    dataUri: `data:${mime};base64,${buf.toString("base64")}`,
    width: detected?.width || hintW || 256,
    height: detected?.height || hintH || 256,
  };
}

/**
 * Deterministically renders a clean light/ivory 1200x675 editorial news poster card
 * using Next.js's built-in `next/og` (`ImageResponse` — pure WASM Satori + ResVG,
 * zero native `sharp` binary dependency, works identically on Vercel & locally).
 */
export async function composeNewsPoster(
  options: ComposeNewsPosterOptions
): Promise<ComposeNewsPosterResult> {
  const headlineFit = getHeadlineTypography(options.headline);
  const categoryLabel = cleanText(options.category || "Legal Updates").toUpperCase();
  const collabName = cleanText(options.collaboratorName || "");
  const isCollab = Boolean(options.isCollaboration && collabName);

  const pillText = isCollab ? `COLLABORATION  •  ${categoryLabel}` : categoryLabel;
  const footerText = isCollab
    ? `Powered by AMA Connect  •  In collaboration with ${collabName}`
    : `Powered by AMA Connect  •  www.amaconnect.in`;

  // Illustration data URI (strictly 1:1 framed with 0% crop)
  const illustrationInfo = bufferToSupportedDataUri(
    options.illustrationBuffer,
    options.illustrationMimeType
  );
  const illustrationSrc = illustrationInfo?.dataUri || FALLBACK_ILLUSTRATION_DATA_URI;

  // Collaborator logo data URI (or clean monogram badge fallback)
  const partnerInfo = isCollab
    ? bufferToSupportedDataUri(
        options.collaboratorLogoBuffer,
        options.collaboratorLogoMimeType,
        options.collaboratorLogoWidth,
        options.collaboratorLogoHeight
      )
    : null;

  const amaLogoSize = isCollab
    ? computeFittedDimensions(450, 141, 208, 64)
    : computeFittedDimensions(450, 141, 236, 74);

  const partnerLogoSize = partnerInfo
    ? computeFittedDimensions(partnerInfo.width, partnerInfo.height, 184, 66)
    : null;

  const fonts = await loadPosterFonts();
  const fontFamily = fonts ? '"Noto Sans", sans-serif' : "sans-serif";

  const h = React.createElement;

  const buildPosterElement = (usePartnerImage: boolean, useAiIllustration: boolean) => {
    const activeIllustrationSrc = useAiIllustration
      ? illustrationSrc
      : FALLBACK_ILLUSTRATION_DATA_URI;

    const partnerElement =
      isCollab && usePartnerImage && partnerInfo && partnerLogoSize
        ? h(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                maxWidth: 192,
                height: 70,
              },
            },
            h("img", {
              src: partnerInfo.dataUri,
              width: partnerLogoSize.width,
              height: partnerLogoSize.height,
              style: {
                objectFit: "contain",
              },
            })
          )
        : isCollab
          ? h(
              "div",
              {
                style: {
                  display: "flex",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  backgroundColor: "#FAF6EC",
                  border: "1.5px solid #E5D7B8",
                  borderRadius: 12,
                  padding: "7px 16px 7px 8px",
                  maxWidth: 270,
                },
              },
              h(
                "div",
                {
                  style: {
                    width: 48,
                    height: 48,
                    borderRadius: 9,
                    backgroundColor: "#30261C",
                    color: "#D4AF37",
                    fontSize: 19,
                    fontWeight: 800,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  },
                },
                getPublisherInitials(collabName)
              ),
              h(
                "div",
                {
                  style: {
                    fontSize: collabName.length > 20 ? 15 : 18,
                    fontWeight: 800,
                    color: "#2D2319",
                    lineHeight: 1.15,
                    display: "flex",
                  },
                },
                collabName.length > 28 ? `${collabName.slice(0, 26).trimEnd()}...` : collabName
              )
            )
          : null;

    const lockupChildren: React.ReactNode[] = [];
    if (isCollab && partnerElement) {
      lockupChildren.push(partnerElement);
      lockupChildren.push(
        h("img", {
          src: GOLD_X_DATA_URI,
          width: 24,
          height: 24,
          style: { flexShrink: 0 },
        })
      );
    }
    lockupChildren.push(
      h("img", {
        src: AMA_LOGO_DATA_URI,
        width: amaLogoSize.width,
        height: amaLogoSize.height,
        style: { objectFit: "contain", flexShrink: 0 },
      })
    );

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          background: "linear-gradient(135deg, #FAF6EE 0%, #F2EBD9 100%)",
          padding: 20,
          fontFamily,
        },
      },
      // Inner Crisp Light/Ivory Card
      h(
        "div",
        {
          style: {
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            backgroundColor: "#FFFFFF",
            borderRadius: 22,
            border: "1.5px solid #E5DAC3",
            overflow: "hidden",
          },
        },
        // Top Gold Accent Bar
        h("div", {
          style: {
            width: "100%",
            height: 8,
            background: "linear-gradient(90deg, #30261C 0%, #C9A227 55%, #E0BC4B 100%)",
            display: "flex",
            flexShrink: 0,
          },
        }),
        // Main 2-Column Content Grid (Pure Flexbox)
        h(
          "div",
          {
            style: {
              width: "100%",
              flex: 1,
              display: "flex",
              flexDirection: "row",
              justifyContent: "space-between",
              padding: "32px 38px 34px 40px",
              gap: 32,
            },
          },
          // LEFT COLUMN: Category Pill + Exact Headline + Logo Lockup + Footer
          h(
            "div",
            {
              style: {
                width: 590,
                height: "100%",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
              },
            },
            // Top Group: Pill + Headline + Divider
            h(
              "div",
              {
                style: {
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                },
              },
              // Category Pill
              h(
                "div",
                {
                  style: {
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    backgroundColor: "#FAF4E4",
                    border: "1.2px solid #E6D2A2",
                    borderRadius: 999,
                    padding: "7px 18px",
                    marginBottom: 22,
                  },
                },
                h("div", {
                  style: {
                    width: 9,
                    height: 9,
                    borderRadius: 999,
                    backgroundColor: "#C9A227",
                    display: "flex",
                  },
                }),
                h(
                  "div",
                  {
                    style: {
                      fontSize: 13,
                      fontWeight: 800,
                      letterSpacing: "1px",
                      color: "#7A5A0A",
                      display: "flex",
                    },
                  },
                  pillText.length > 48 ? `${pillText.slice(0, 45)}...` : pillText
                )
              ),
              // Exact Auto-Fitted Headline (Zero Clipping)
              h(
                "div",
                {
                  style: {
                    fontSize: headlineFit.fontSize,
                    fontWeight: 800,
                    lineHeight: headlineFit.lineHeight,
                    color: "#1F1914",
                    display: "flex",
                    width: "100%",
                    marginBottom: 20,
                  },
                },
                headlineFit.text
              ),
              // Gold Accent Divider
              h("div", {
                style: {
                  width: 78,
                  height: 5,
                  borderRadius: 999,
                  backgroundColor: "#C9A227",
                  display: "flex",
                },
              })
            ),
            // Bottom Group: Logo Lockup + Footer Line
            h(
              "div",
              {
                style: {
                  display: "flex",
                  flexDirection: "column",
                  gap: 20,
                  width: "100%",
                },
              },
              // Brand / Collaborator Logo Lockup
              h(
                "div",
                {
                  style: {
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 22,
                    width: "100%",
                  },
                },
                ...lockupChildren
              ),
              // Clean Footer Attribution (AMA Connect Only)
              h(
                "div",
                {
                  style: {
                    width: "100%",
                    borderTop: "1.5px solid #EFE7D6",
                    paddingTop: 14,
                    fontSize: footerText.length > 58 ? 13 : 15,
                    fontWeight: 600,
                    color: "#5C5248",
                    display: "flex",
                  },
                },
                footerText
              )
            )
          ),
          // RIGHT COLUMN: Desk Label + 1:1 Framed Illustration (Zero Crop) + Website
          h(
            "div",
            {
              style: {
                width: 464,
                height: "100%",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                alignItems: "flex-end",
              },
            },
            h(
              "div",
              {
                style: {
                  fontSize: 13,
                  fontWeight: 800,
                  letterSpacing: "1.4px",
                  color: "#9A8C78",
                  display: "flex",
                },
              },
              "AMA CONNECT NEWS DESK"
            ),
            h(
              "div",
              {
                style: {
                  width: ILLUSTRATION_BOX_SIZE + 16,
                  height: ILLUSTRATION_BOX_SIZE + 16,
                  borderRadius: 28,
                  backgroundColor: "#FAF6EE",
                  border: "1.5px solid #E5DAC3",
                  padding: 8,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                },
              },
              h("img", {
                src: activeIllustrationSrc,
                width: ILLUSTRATION_BOX_SIZE,
                height: ILLUSTRATION_BOX_SIZE,
                style: {
                  borderRadius: 20,
                  objectFit: "contain",
                },
              })
            ),
            h(
              "div",
              {
                style: {
                  fontSize: 13,
                  fontWeight: 800,
                  letterSpacing: "0.6px",
                  color: "#B8860B",
                  display: "flex",
                },
              },
              "www.amaconnect.in"
            )
          )
        )
      )
    );
  };

  const renderAttempt = async (
    usePartnerImage: boolean,
    useAiIllustration: boolean,
    useCustomFonts: boolean
  ): Promise<Buffer> => {
    const imgResponse = new ImageResponse(
      buildPosterElement(usePartnerImage, useAiIllustration),
      {
        width: POSTER_WIDTH,
        height: POSTER_HEIGHT,
        ...(useCustomFonts && fonts ? { fonts } : {}),
      }
    );
    return Buffer.from(await imgResponse.arrayBuffer());
  };

  // Multi-tier resilience: if a corrupted/unusual publisher logo or illustration causes
  // Satori/ResVG to throw, cleanly retry with monogram badge and/or vector fallback
  // so poster generation NEVER crashes with a 500 error.
  const attempts: Array<[boolean, boolean, boolean]> = [
    [Boolean(partnerInfo), Boolean(illustrationInfo), Boolean(fonts)],
    [false, Boolean(illustrationInfo), Boolean(fonts)],
    [Boolean(partnerInfo), false, Boolean(fonts)],
    [false, false, Boolean(fonts)],
    [false, false, false],
  ];

  let buffer: Buffer | null = null;
  let lastError: unknown = null;
  const tried = new Set<string>();

  for (const [usePartner, useIll, useF] of attempts) {
    const key = `${usePartner}:${useIll}:${useF}`;
    if (tried.has(key)) continue;
    tried.add(key);
    try {
      buffer = await renderAttempt(usePartner, useIll, useF);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[NewsImageComposer] Render fallback (${key}):`, err);
    }
  }

  if (!buffer) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to render news poster");
  }

  return {
    buffer,
    contentType: "image/png",
    width: POSTER_WIDTH,
    height: POSTER_HEIGHT,
  };
}
