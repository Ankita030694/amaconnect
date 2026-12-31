import React from "react";
import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const POSTER_WIDTH = 1200;
export const POSTER_HEIGHT = 675;

const VISUAL_BOX_SIZE = 396;
// Photos with aspect ratio (width / height) <= 1.15 are treated as vertical/portrait or square
// single-subject images and automatically switch to the Text-Left + Photo-Right split layout.
const VERTICAL_PHOTO_RATIO_THRESHOLD = 1.15;

export type PosterLayoutMode =
  | "photo_collab"
  | "photo_standard"
  | "photo_vertical_collab"
  | "photo_vertical_standard"
  | "editorial_collab"
  | "editorial_visual"
  | "article_split"
  | "article_spotlight_1"
  | "article_spotlight_2"
  | "article_spotlight_3"
  | "article_spotlight_group";

export type PosterLayoutVariant = "auto" | "article_split" | "article_spotlight";

export interface ComposeNewsPosterOptions {
  headline: string;
  subtitle?: string;
  category?: string;
  /** Optional explicit news-specific badge override (derived from topic/AI) */
  badgeLabel?: string;
  /** Layout variant: "auto" (news), "article_split", or "article_spotlight" (clean 1/2/3+ person photo + collab logo + names above AMA Connect strip) */
  layoutVariant?: PosterLayoutVariant;
  /** Person / Author name displayed in article_split mode */
  authorName?: string;
  /** Number of people in the single uploaded photo (1, 2, 3, 4, ...) for article_spotlight */
  personCount?: number;
  /** Left-to-right person names rendered directly below the photo(s) for article_spotlight */
  personNames?: string[];
  // Mode 1: Admin-uploaded/provided base photo (landscape team banner OR portrait/square photo)
  baseImageBuffer?: Buffer | null;
  baseImageMimeType?: string;
  baseImageWidth?: number;
  baseImageHeight?: number;
  /** The person is cut off by this side of the photo (used by article_spotlight to hide the cut) */
  baseImageCutLeft?: boolean;
  baseImageCutRight?: boolean;
  // Mode 3: AI-generated topic visual illustration (text-free, logo-free)
  illustrationBuffer?: Buffer | null;
  illustrationMimeType?: string;
  // Collaborator info (used in Mode 1 & Mode 2)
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
  layoutMode: PosterLayoutMode;
  badgeLabel: string;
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
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segmentLen = buf.readUInt16BE(offset);
      if (segmentLen < 2) break;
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

  // SVG text check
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
    .replace(/\u2014|\u2013/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function trimAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const sliced = text.slice(0, maxChars - 3);
  const lastSpace = sliced.lastIndexOf(" ");
  const safe = lastSpace > Math.floor(maxChars * 0.65) ? sliced.slice(0, lastSpace) : sliced;
  return `${safe.trimEnd().replace(/[,.;:-]+$/, "")}...`;
}

/**
 * Strictly derives a short, accurate 1-2 word news badge directly from the news
 * headline and description, preventing generic "LEGAL UPDATES" badges on Markets,
 * Commodities, Entertainment, Sports, World News, Law Firm Launches, etc.
 */
export function inferNewsBadgeFromContent(
  headline: string,
  subtitle?: string,
  fallbackCategory?: string
): { label: string; isSpecificMatch: boolean } {
  const text = `${headline || ""} ${subtitle || ""}`.toLowerCase();

  const rules: Array<{ pattern: RegExp; badge: string }> = [
    // Markets, Commodities, Economy & Finance
    {
      pattern: /\b(mcx|bullion|gold|silver|crude oil|brent|commodit(?:y|ies)|copper|precious metals)\b/i,
      badge: "COMMODITIES",
    },
    // Law Firm Practice Launches, Lateral Hires & Deals (prioritized over generic finance words)
    {
      pattern: /\b(launches? .*practice|new practice|law offices|law firm|lateral hire|joins as partner|promoted to partner|managing partner|practice head|equity partner|expands .*practice)\b/i,
      badge: "LAW FIRM NEWS",
    },
    {
      pattern: /\b(advises? .*on|advised .*on|fundraise|funding round|series [a-f]|acquisition|merger|m&a|joint venture|buyout|stake sale|private equity|venture capital|dealstreet)\b/i,
      badge: "DEAL STREET",
    },
    {
      pattern: /\b(sensex|nifty|bse|nse|stock market|equity|equities|ipo|us fed|federal reserve|wall street|nasdaq|dow jones|rupee|forex|bond yield|inflation|gdp|repo rate)\b/i,
      badge: "MARKETS & ECONOMY",
    },
    {
      pattern: /\b(rbi|reserve bank|banking|lender|lenders|nbfc|credit card|fintech|upi|npci|loan default)\b/i,
      badge: "BANKING & FINANCE",
    },
    // Entertainment, Cinema & Media
    {
      pattern: /\b(bollywood|tollywood|hollywood|cinema|film|films|movie|movies|actor|actress|director|box office|ott|netflix|shah rukh|rajamouli|sukumar|celebrity|celebrities|music album|trailer)\b/i,
      badge: "ENTERTAINMENT",
    },
    // Sports
    {
      pattern: /\b(cricket|ipl|bcci|world cup|fifa|football|tennis|badminton|olympics|match|tournament|wicket|kohli|rohit sharma|stadium)\b/i,
      badge: "SPORTS",
    },
    // Courts & Tribunals
    {
      pattern: /\b(supreme court|apex court|cji|chief justice of india|constitution bench)\b/i,
      badge: "SUPREME COURT",
    },
    {
      pattern: /\b(high court|delhi hc|bombay hc|madras hc|calcutta hc|karnataka hc|allahabad hc|kerala hc|gujarat hc)\b/i,
      badge: "HIGH COURT",
    },
    {
      pattern: /\b(arbitration|arbitrator|arbitral tribunal|mediation|conciliation|odr)\b/i,
      badge: "ARBITRATION",
    },
    {
      pattern: /\b(nclt|nclat|ibc|insolvency|bankruptcy|cirp|liquidation)\b/i,
      badge: "INSOLVENCY & IBC",
    },
    // Regulatory, Tax, Data & Tech
    {
      pattern: /\b(sebi|insider trading|lodr|takeover code|cci|competition commission|trai|irdai|pfrda)\b/i,
      badge: "REGULATORY",
    },
    {
      pattern: /\b(dpdp|data protection|data breach|privacy|cybersecurity|meity|artificial intelligence|ai|deepfake|voice cloning|it rules|semiconductor)\b/i,
      badge: "TECH & POLICY",
    },
    {
      pattern: /\b(gst|income tax|cbdt|cbic|customs duty|transfer pricing|finance bill|budget|direct tax)\b/i,
      badge: "TAX & GST",
    },
    {
      pattern: /\b(real estate|rera|property|housing|township|infrastructure|land acquisition)\b/i,
      badge: "REAL ESTATE",
    },
    {
      pattern: /\b(patent|trademark|copyright|intellectual property|personality rights|passing off|infringement)\b/i,
      badge: "IP & MEDIA",
    },
    // Criminal Law
    {
      pattern: /\b(bail|fir|arrest|enforcement directorate|cbi|pmla|uapa|ndps|bns|bnss|bsa|ipc|crpc|chargesheet|conviction|acquittal|murder|fraud case|economic offence)\b/i,
      badge: "CRIMINAL LAW",
    },
    // Legislation & Parliament
    {
      pattern: /\b(parliament|lok sabha|rajya sabha|bill passed|amendment act|ordinance|gazette notification|rules 202\d|notifies .*rules|statutory)\b/i,
      badge: "LEGISLATION",
    },
    // World News / Geopolitics
    {
      pattern: /\b(israel|knesset|gaza|ukraine|russia|united nations|white house|pentagon|china|pakistan|european union|nato|tariff|foreign ministry|prime minister|coalition government|election|diplomatic)\b/i,
      badge: "WORLD NEWS",
    },
    // Business / Corporate general
    {
      pattern: /\b(corporate|company|companies|board of directors|shareholder|dividend|quarterly results|revenue|valuation|conglomerate|startup)\b/i,
      badge: "CORPORATE",
    },
  ];

  for (const rule of rules) {
    if (rule.pattern.test(text)) {
      return { label: rule.badge, isSpecificMatch: true };
    }
  }

  const cleanedCat = cleanText(fallbackCategory || "").toUpperCase();
  if (
    cleanedCat &&
    cleanedCat !== "ALL" &&
    cleanedCat !== "LEGAL UPDATES" &&
    cleanedCat !== "LEGAL UPDATE"
  ) {
    return { label: trimAtWordBoundary(cleanedCat, 22), isSpecificMatch: false };
  }

  return { label: "TOP STORY", isSpecificMatch: false };
}

// Embedded official AMA CONNECT vector logo (identical to public/logo2.svg, never "AMA Legal Solutions")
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

const FALLBACK_ILLUSTRATION_SVG = `<svg width="400" height="400" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg">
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
  <rect width="400" height="400" fill="url(#bg)"/>
  <circle cx="200" cy="190" r="132" fill="#C9A227" fill-opacity="0.11"/>
  <circle cx="200" cy="190" r="96" fill="#30261C" fill-opacity="0.06"/>
  <rect x="114" y="294" width="172" height="14" rx="7" fill="#30261C"/>
  <rect x="140" y="278" width="120" height="12" rx="6" fill="url(#gold)"/>
  <rect x="193" y="114" width="14" height="166" rx="7" fill="#30261C"/>
  <circle cx="200" cy="108" r="14" fill="url(#gold)"/>
  <rect x="108" y="136" width="184" height="9" rx="4.5" fill="#30261C"/>
  <line x1="130" y1="145" x2="104" y2="212" stroke="#B8860B" stroke-width="3.8" stroke-linecap="round"/>
  <line x1="130" y1="145" x2="156" y2="212" stroke="#B8860B" stroke-width="3.8" stroke-linecap="round"/>
  <path d="M97 212 Q130 239 163 212 Z" fill="url(#gold)"/>
  <line x1="270" y1="145" x2="244" y2="212" stroke="#B8860B" stroke-width="3.8" stroke-linecap="round"/>
  <line x1="270" y1="145" x2="296" y2="212" stroke="#B8860B" stroke-width="3.8" stroke-linecap="round"/>
  <path d="M237 212 Q270 239 303 212 Z" fill="url(#gold)"/>
</svg>`;

const FALLBACK_ILLUSTRATION_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  FALLBACK_ILLUSTRATION_SVG,
  "utf8"
).toString("base64")}`;

// Subtle low-contrast decorative geometric motif for far bottom-right edge of Mode 2
const EDITORIAL_WATERMARK_SVG = `<svg width="360" height="360" viewBox="0 0 360 360" fill="none" xmlns="http://www.w3.org/2000/svg">
  <circle cx="280" cy="280" r="185" stroke="#C9A227" stroke-opacity="0.12" stroke-width="1.8"/>
  <circle cx="280" cy="280" r="130" stroke="#30261C" stroke-opacity="0.05" stroke-width="1.4"/>
  <circle cx="280" cy="280" r="76" fill="#C9A227" fill-opacity="0.05"/>
</svg>`;

const EDITORIAL_WATERMARK_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(
  EDITORIAL_WATERMARK_SVG,
  "utf8"
).toString("base64")}`;

type FontSpec = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 500 | 600 | 700 | 800;
  style: "normal";
};

let cachedSerifFonts: FontSpec[] | null = null;
let cachedSansFonts: FontSpec[] | null = null;

async function fetchGoogleFontFamilyTtf(
  familyQuery: string,
  familyName: string,
  weights: Array<400 | 600 | 700>
): Promise<FontSpec[]> {
  try {
    const cssUrl = `https://fonts.googleapis.com/css2?family=${familyQuery}:wght@${weights.join(";")}`;
    const cssRes = await fetch(cssUrl, {
      headers: { "User-Agent": "Mozilla/4.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (!cssRes.ok) return [];
    const css = await cssRes.text();

    const matches = Array.from(
      css.matchAll(/font-weight:\s*(\d+)[\s\S]*?url\((https:\/\/[^)]+\.ttf)\)/gi)
    );
    if (matches.length === 0) return [];

    const loaded = await Promise.all(
      matches.map(async (m) => {
        const weight = parseInt(m[1], 10) as 400 | 600 | 700;
        const url = m[2];
        const r = await fetch(url, { signal: AbortSignal.timeout(4500) });
        if (!r.ok) return null;
        const data = await r.arrayBuffer();
        return {
          name: familyName,
          data,
          weight,
          style: "normal" as const,
        };
      })
    );
    return loaded.filter(Boolean) as FontSpec[];
  } catch {
    return [];
  }
}

const toArrayBuffer = (buf: Buffer): ArrayBuffer =>
  buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;

/**
 * Loads classic Times New Roman-compatible editorial serif fonts once per serverless instance:
 * 1) Locally bundled TTFs in `src/lib/fonts/` (included in the Vercel function via
 *    `outputFileTracingIncludes` in next.config.ts):
 *    - `Tinos` (400 + 700, Apache 2.0, metrically identical to Times New Roman)
 *    - `Noto Serif` (400 + 700, OFL, serif fallback with crisp Rupee glyph)
 * 2) Fallback to Google Fonts HTTP fetch if local files are unavailable.
 * 3) Final fallback to next/og's built-in font.
 */
async function loadPosterFonts(): Promise<FontSpec[] | undefined> {
  if (cachedSerifFonts && cachedSerifFonts.length > 0) {
    return cachedSerifFonts;
  }

  // 1. Primary: locally bundled fonts (literal paths so file tracing stays scoped)
  try {
    const [tinos400, tinos700, noto400, noto700] = await Promise.all([
      readFile(join(process.cwd(), "src/lib/fonts/Tinos-400.ttf")),
      readFile(join(process.cwd(), "src/lib/fonts/Tinos-700.ttf")),
      readFile(join(process.cwd(), "src/lib/fonts/NotoSerif-400.ttf")),
      readFile(join(process.cwd(), "src/lib/fonts/NotoSerif-700.ttf")),
    ]);

    const bundled: FontSpec[] = [
      { name: "Tinos", data: toArrayBuffer(tinos400), weight: 400, style: "normal" },
      { name: "Tinos", data: toArrayBuffer(tinos700), weight: 700, style: "normal" },
      { name: "Noto Serif", data: toArrayBuffer(noto400), weight: 400, style: "normal" },
      { name: "Noto Serif", data: toArrayBuffer(noto700), weight: 700, style: "normal" },
    ];
    cachedSerifFonts = bundled;
    return bundled;
  } catch {
    // Fall through to remote Google Fonts fetch
  }

  // 2. Fallback: fetch Tinos & Noto Serif TTF from Google Fonts
  try {
    const [tinosFonts, notoSerifFonts] = await Promise.all([
      fetchGoogleFontFamilyTtf("Tinos", "Tinos", [400, 700]),
      fetchGoogleFontFamilyTtf("Noto+Serif", "Noto Serif", [400, 700]),
    ]);

    const combined = [...tinosFonts, ...notoSerifFonts];
    if (combined.length > 0) {
      cachedSerifFonts = combined;
      return combined;
    }
  } catch {
    // Gracefully fall back to next/og's built-in font
  }
  return undefined;
}

async function loadSansFonts(): Promise<FontSpec[]> {
  if (cachedSansFonts && cachedSansFonts.length > 0) {
    return cachedSansFonts;
  }
  try {
    const jakarta = await fetchGoogleFontFamilyTtf(
      "Plus+Jakarta+Sans",
      "Plus Jakarta Sans",
      [600, 700]
    );
    if (jakarta.length > 0) {
      cachedSansFonts = jakarta;
      return jakarta;
    }
  } catch {
    // Fall back to next/og built-in sans-serif
  }
  return [];
}

/**
 * Mode 1A (Horizontal Photo Top Header Strip): serif headline sized strictly
 * to the open width between AMA Connect (top-left) and Collaborator logo (top-right).
 */
function getPhotoHeaderTypography(
  headline: string,
  hasRightLogo: boolean
): { text: string; fontSize: number; lineHeight: number } {
  const raw = cleanText(headline) || "Latest News Update";
  const text = trimAtWordBoundary(raw, hasRightLogo ? 120 : 148);

  if (hasRightLogo) {
    if (text.length <= 26) return { text, fontSize: 38, lineHeight: 1.12 };
    if (text.length <= 46) return { text, fontSize: 31, lineHeight: 1.15 };
    if (text.length <= 72) return { text, fontSize: 26, lineHeight: 1.17 };
    if (text.length <= 98) return { text, fontSize: 22, lineHeight: 1.19 };
    return { text, fontSize: 20, lineHeight: 1.2 };
  }

  if (text.length <= 36) return { text, fontSize: 36, lineHeight: 1.13 };
  if (text.length <= 66) return { text, fontSize: 30, lineHeight: 1.16 };
  if (text.length <= 98) return { text, fontSize: 25, lineHeight: 1.18 };
  return { text, fontSize: 21, lineHeight: 1.2 };
}

/**
 * Mode 1B (Vertical/Portrait Split Left Column) & Mode 3 (Visual Card Left Column).
 */
function getSplitColumnTypography(headline: string): {
  text: string;
  fontSize: number;
  lineHeight: number;
} {
  const raw = cleanText(headline) || "Latest News Update";
  const text = trimAtWordBoundary(raw, 148);

  if (text.length <= 42) return { text, fontSize: 45, lineHeight: 1.14 };
  if (text.length <= 68) return { text, fontSize: 39, lineHeight: 1.16 };
  if (text.length <= 96) return { text, fontSize: 34, lineHeight: 1.18 };
  if (text.length <= 122) return { text, fontSize: 30, lineHeight: 1.2 };
  return { text, fontSize: 27, lineHeight: 1.22 };
}

/**
 * Mode 2 (Editorial Collaboration Card, Full Width).
 */
function getEditorialCollabTypography(
  headline: string,
  hasDeck: boolean
): { text: string; fontSize: number; lineHeight: number } {
  const raw = cleanText(headline) || "Latest News Update";
  const text = trimAtWordBoundary(raw, 160);

  if (hasDeck) {
    if (text.length <= 48) return { text, fontSize: 50, lineHeight: 1.13 };
    if (text.length <= 82) return { text, fontSize: 44, lineHeight: 1.15 };
    if (text.length <= 116) return { text, fontSize: 38, lineHeight: 1.18 };
    return { text, fontSize: 34, lineHeight: 1.2 };
  }

  if (text.length <= 48) return { text, fontSize: 54, lineHeight: 1.13 };
  if (text.length <= 82) return { text, fontSize: 47, lineHeight: 1.16 };
  if (text.length <= 116) return { text, fontSize: 41, lineHeight: 1.18 };
  return { text, fontSize: 36, lineHeight: 1.2 };
}

function getCleanDeckSubtitle(headline: string, subtitle?: string, maxChars = 195): string {
  const deck = cleanText(subtitle || "");
  if (!deck) return "";
  const normHead = cleanText(headline).toLowerCase();
  const normDeck = deck.toLowerCase();
  if (
    normDeck === normHead ||
    (normHead.length > 25 && normDeck.startsWith(normHead.slice(0, 34)))
  ) {
    return "";
  }
  return trimAtWordBoundary(deck, maxChars);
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
    width: Math.max(20, Math.round(safeW * scale)),
    height: Math.max(20, Math.round(safeH * scale)),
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
 * Deterministically renders a clean 1200x675 editorial AMA Connect news poster using
 * Next.js's built-in `next/og` (`ImageResponse`, pure WASM Satori + ResVG, zero `sharp`).
 *
 * Visual rules applied uniformly across ALL modes:
 * - Times New Roman-style serif typography (`Tinos` + `Noto Serif`)
 * - Strictly news-relevant top badge derived from the article topic
 * - Pure white canvas & borderless, larger collaborator logo
 * - Smart orientation routing for admin photos:
 *   * Wide landscape / group photos -> top header strip + full-width photo
 *   * Vertical / portrait / square photos -> text left + tall photo right
 * - Summary deck text in Mode 2, Mode 1B and Mode 3
 * - Unified bottom bar showing strictly "AMA CONNECT"
 */
export async function composeNewsPoster(
  options: ComposeNewsPosterOptions
): Promise<ComposeNewsPosterResult> {
  const inferredBadge = inferNewsBadgeFromContent(
    options.headline,
    options.subtitle,
    options.category
  );
  const badgeLabel = cleanText(options.badgeLabel || inferredBadge.label).toUpperCase();
  const collabName = cleanText(options.collaboratorName || "");
  const authorName = cleanText(options.authorName || "");
  const isArticleSplit = options.layoutVariant === "article_split";
  const isArticleSpotlight = options.layoutVariant === "article_spotlight";
  const cleanedNamesInput = Array.isArray(options.personNames)
    ? options.personNames.map((n) => trimAtWordBoundary(cleanText(String(n || "")), 36))
    : [];
  const nonEmptyNamesCount = cleanedNamesInput.filter(Boolean).length;
  const spotlightCount = Math.max(
    1,
    Math.round(Number(options.personCount) || 0),
    nonEmptyNamesCount
  );
  const spotlightNames = Array.from({ length: spotlightCount }, (_, idx) => {
    const raw = cleanedNamesInput[idx] || (idx === 0 ? trimAtWordBoundary(authorName, 36) : "");
    return raw;
  });

  const basePhotoInfo = bufferToSupportedDataUri(
    options.baseImageBuffer,
    options.baseImageMimeType,
    options.baseImageWidth,
    options.baseImageHeight
  );

  const isVerticalBasePhoto = Boolean(
    basePhotoInfo &&
      basePhotoInfo.width / Math.max(1, basePhotoInfo.height) <= VERTICAL_PHOTO_RATIO_THRESHOLD
  );

  const partnerInfo = options.isCollaboration
    ? bufferToSupportedDataUri(
        options.collaboratorLogoBuffer,
        options.collaboratorLogoMimeType,
        options.collaboratorLogoWidth,
        options.collaboratorLogoHeight
      )
    : null;

  const isCollab = Boolean(options.isCollaboration && (collabName || partnerInfo));

  const illustrationInfo = bufferToSupportedDataUri(
    options.illustrationBuffer,
    options.illustrationMimeType
  );

  const [fonts, sansFonts] = await Promise.all([
    loadPosterFonts(),
    isArticleSpotlight ? loadSansFonts() : Promise.resolve([] as FontSpec[]),
  ]);
  const serifFontFamily = fonts ? '"Tinos", "Noto Serif", serif' : "serif";
  const sansFontFamily =
    sansFonts.length > 0 ? '"Plus Jakarta Sans", sans-serif' : "sans-serif";
  const combinedFonts =
    fonts || sansFonts.length > 0 ? [...(fonts || []), ...sansFonts] : undefined;
  const h = React.createElement;

  const resolveMode = (useBasePhoto: boolean): PosterLayoutMode => {
    if (isArticleSpotlight) {
      if (spotlightCount === 1) return "article_spotlight_1";
      if (spotlightCount === 2) return "article_spotlight_2";
      if (spotlightCount === 3) return "article_spotlight_3";
      return "article_spotlight_group";
    }
    if (isArticleSplit) {
      return "article_split";
    }
    if (useBasePhoto && basePhotoInfo) {
      if (isVerticalBasePhoto) {
        return isCollab ? "photo_vertical_collab" : "photo_vertical_standard";
      }
      return isCollab ? "photo_collab" : "photo_standard";
    }
    return isCollab ? "editorial_collab" : "editorial_visual";
  };

  /** Shared top-left news-specific badge ribbon sized strictly to content. */
  const renderTopicBadge = () =>
    h(
      "div",
      {
        style: {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: "#30261C",
          borderLeft: "6px solid #C9A227",
          borderRadius: "4px 10px 10px 4px",
          padding: "8px 16px 8px 14px",
          alignSelf: "flex-start",
        },
      },
      h(
        "div",
        {
          style: {
            fontSize: 15,
            fontWeight: 700,
            letterSpacing: "1.8px",
            color: "#FAF6EE",
            display: "flex",
          },
        },
        trimAtWordBoundary(badgeLabel, 24)
      )
    );

  /** Shared unified bottom bar: gold hairline + mocha strip showing strictly "AMA CONNECT". */
  const renderBottomBar = () =>
    h(
      "div",
      {
        style: {
          width: "100%",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
        },
      },
      h("div", {
        style: {
          width: "100%",
          height: 5,
          background: "linear-gradient(90deg, #C9A227 0%, #E3C15A 55%, #C9A227 100%)",
          display: "flex",
        },
      }),
      h(
        "div",
        {
          style: {
            width: "100%",
            height: 40,
            backgroundColor: "#30261C",
            padding: "0 48px",
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-start",
          },
        },
        h(
          "div",
          {
            style: {
              fontSize: 15,
              fontWeight: 700,
              letterSpacing: "2.2px",
              color: "#FAF6EE",
              display: "flex",
            },
          },
          "AMA CONNECT"
        )
      )
    );

  /**
   * Borderless, enlarged collaborator logo mark sized per slot:
   * "header" (Mode 1A), "split" (Mode 1B), "editorial" (Mode 2),
   * "spotlight_side" (1-person right half), or "spotlight_top" (2/3-person top center).
   */
  const renderSeamlessPartnerMark = (
    usePartnerImage: boolean,
    slot: "header" | "split" | "editorial" | "spotlight_side" | "spotlight_top"
  ) => {
    if (!isCollab) return null;

    const dims =
      slot === "spotlight_side"
        ? { wideW: 450, wideH: 190, iconDim: 112, nameSize: 38, badgeIcon: 88, badgeFont: 34, maxW: 520 }
        : slot === "spotlight_top"
          ? { wideW: 460, wideH: 124, iconDim: 82, nameSize: 34, badgeIcon: 68, badgeFont: 28, maxW: 620 }
          : slot === "editorial"
            ? { wideW: 280, wideH: 92, iconDim: 68, nameSize: 26, badgeIcon: 52, badgeFont: 23, maxW: 480 }
            : slot === "split"
              ? { wideW: 236, wideH: 76, iconDim: 56, nameSize: 22, badgeIcon: 44, badgeFont: 20, maxW: 420 }
              : { wideW: 184, wideH: 54, iconDim: 44, nameSize: 16, badgeIcon: 34, badgeFont: 15, maxW: 205 };

    if (usePartnerImage && partnerInfo) {
      const ratio = partnerInfo.width / Math.max(1, partnerInfo.height);
      const isWideOrMedium = ratio > 1.2;

      if (isWideOrMedium) {
        const size = computeFittedDimensions(
          partnerInfo.width,
          partnerInfo.height,
          dims.wideW,
          dims.wideH
        );
        return h(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: slot === "header" ? "flex-end" : "flex-start",
              flexShrink: 0,
            },
          },
          h("img", {
            src: partnerInfo.dataUri,
            width: size.width,
            height: size.height,
            style: { objectFit: "contain" },
          })
        );
      }

      // Square/tall emblem alongside serif publisher name
      const iconSize = computeFittedDimensions(
        partnerInfo.width,
        partnerInfo.height,
        collabName ? dims.iconDim : dims.wideH,
        collabName ? dims.iconDim : dims.wideH
      );
      return h(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: slot === "header" ? "flex-end" : "flex-start",
            gap: slot === "header" ? 9 : 14,
            maxWidth: dims.maxW,
            flexShrink: 0,
          },
        },
        h("img", {
          src: partnerInfo.dataUri,
          width: iconSize.width,
          height: iconSize.height,
          style: { objectFit: "contain", borderRadius: 6, flexShrink: 0 },
        }),
        collabName
          ? h(
              "div",
              {
                style: {
                  fontSize:
                    collabName.length > 22 ? Math.max(13, dims.nameSize - 4) : dims.nameSize,
                  fontWeight: 700,
                  color: "#231B14",
                  lineHeight: 1.15,
                  display: "flex",
                },
              },
              trimAtWordBoundary(collabName, slot === "header" ? 22 : 34)
            )
          : null
      );
    }

    // Monogram fallback (only when no publisher logo image was uploaded/resolved)
    const displayName = collabName || "Partner";
    return h(
      "div",
      {
        style: {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: slot === "header" ? 8 : 14,
          maxWidth: dims.maxW,
          flexShrink: 0,
        },
      },
      h(
        "div",
        {
          style: {
            width: dims.badgeIcon,
            height: dims.badgeIcon,
            borderRadius: 9,
            backgroundColor: "#30261C",
            color: "#D4AF37",
            fontSize: Math.round(dims.badgeIcon * 0.42),
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          },
        },
        getPublisherInitials(displayName)
      ),
      h(
        "div",
        {
          style: {
            fontSize:
              displayName.length > 22 ? Math.max(13, dims.badgeFont - 3) : dims.badgeFont,
            fontWeight: 700,
            color: "#231B14",
            lineHeight: 1.15,
            display: "flex",
          },
        },
        trimAtWordBoundary(displayName, slot === "header" ? 22 : 34)
      )
    );
  };

  /** Mode 1A: wide landscape / group photo + top white header strip. */
  const buildMode1LandscapeElement = (usePartnerImage: boolean) => {
    const photo = basePhotoInfo!;
    const amaSize = computeFittedDimensions(450, 141, 138, 43);
    const headerTypo = getPhotoHeaderTypography(options.headline, isCollab);

    // 675 total - 5px top accent - 118px header - 45px bottom bar = 507px lower area
    const fittedPhoto = computeFittedDimensions(photo.width, photo.height, 1168, 487);
    const isFullWidthPhoto = fittedPhoto.width >= 1090;

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: serifFontFamily,
          overflow: "hidden",
        },
      },
      h("div", {
        style: {
          width: "100%",
          height: 5,
          background: "linear-gradient(90deg, #30261C 0%, #C9A227 55%, #E0BC4B 100%)",
          display: "flex",
          flexShrink: 0,
        },
      }),
      h(
        "div",
        {
          style: {
            width: "100%",
            height: 118,
            backgroundColor: "#FFFFFF",
            borderBottom: "1.5px solid #EFE7D6",
            padding: "10px 28px",
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 18,
            flexShrink: 0,
          },
        },
        h(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-start",
              flexShrink: 0,
            },
          },
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain" },
          })
        ),
        !isCollab
          ? h("div", {
              style: {
                width: 3,
                height: 50,
                borderRadius: 999,
                backgroundColor: "#D4AF37",
                display: "flex",
                flexShrink: 0,
              },
            })
          : null,
        h(
          "div",
          {
            style: {
              flex: 1,
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: isCollab ? "center" : "flex-start",
              padding: isCollab ? "0 10px" : "0 8px 0 4px",
            },
          },
          h(
            "div",
            {
              style: {
                fontSize: headerTypo.fontSize,
                fontWeight: 700,
                lineHeight: headerTypo.lineHeight,
                color: "#1E1711",
                textAlign: isCollab ? "center" : "left",
                display: "flex",
                justifyContent: isCollab ? "center" : "flex-start",
                width: "100%",
              },
            },
            headerTypo.text
          )
        ),
        renderSeamlessPartnerMark(usePartnerImage, "header")
      ),
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            backgroundColor: "#FFFFFF",
            padding: "10px 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          },
        },
        h(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: isFullWidthPhoto ? 4 : 10,
              border: isFullWidthPhoto ? "none" : "1px solid #EAE2D2",
              backgroundColor: "#FFFFFF",
              overflow: "hidden",
            },
          },
          h("img", {
            src: photo.dataUri,
            width: fittedPhoto.width,
            height: fittedPhoto.height,
            style: { objectFit: "contain" },
          })
        )
      ),
      renderBottomBar()
    );
  };

  /**
   * Mode 1B: vertical / portrait / square photo.
   * Text (badge + headline + summary + collaborator logo) on the LEFT,
   * tall uncropped photo (with AMA Connect top-right) on the RIGHT.
   */
  const buildMode1VerticalElement = (usePartnerImage: boolean) => {
    const photo = basePhotoInfo!;
    const amaSize = computeFittedDimensions(450, 141, 146, 46);
    const headlineTypo = getSplitColumnTypography(options.headline);
    const deckText = getCleanDeckSubtitle(options.headline, options.subtitle, isCollab ? 175 : 220);

    // Right photo viewport: up to 402px wide x 490px tall
    const fittedPhoto = computeFittedDimensions(photo.width, photo.height, 402, 490);

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: serifFontFamily,
          overflow: "hidden",
        },
      },
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            display: "flex",
            flexDirection: "row",
            justifyContent: "space-between",
            padding: "30px 44px 26px 48px",
            gap: 34,
          },
        },
        // LEFT COLUMN
        h(
          "div",
          {
            style: {
              width: 672,
              height: "100%",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            },
          },
          renderTopicBadge(),
          h(
            "div",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "center",
                flex: 1,
                paddingTop: 18,
                paddingBottom: isCollab ? 18 : 8,
              },
            },
            h(
              "div",
              {
                style: {
                  fontSize: headlineTypo.fontSize,
                  fontWeight: 700,
                  lineHeight: headlineTypo.lineHeight,
                  color: "#1E1711",
                  display: "flex",
                  width: "100%",
                },
              },
              headlineTypo.text
            ),
            h("div", {
              style: {
                width: 80,
                height: 4,
                borderRadius: 999,
                backgroundColor: "#C9A227",
                marginTop: 20,
                marginBottom: deckText ? 18 : 0,
                display: "flex",
              },
            }),
            deckText
              ? h(
                  "div",
                  {
                    style: {
                      fontSize: 21,
                      fontWeight: 400,
                      lineHeight: 1.4,
                      color: "#4A4036",
                      display: "flex",
                      width: "100%",
                    },
                  },
                  deckText
                )
              : null
          ),
          isCollab
            ? h(
                "div",
                {
                  style: {
                    width: "100%",
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "flex-start",
                  },
                },
                renderSeamlessPartnerMark(usePartnerImage, "split")
              )
            : null
        ),
        // RIGHT COLUMN
        h(
          "div",
          {
            style: {
              width: 406,
              height: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
              justifyContent: "space-between",
              gap: 16,
              flexShrink: 0,
            },
          },
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain", flexShrink: 0 },
          }),
          h(
            "div",
            {
              style: {
                width: "100%",
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
              },
            },
            h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 16,
                  border: "1.5px solid #EAE0CC",
                  backgroundColor: "#FAF8F3",
                  overflow: "hidden",
                },
              },
              h("img", {
                src: photo.dataUri,
                width: fittedPhoto.width,
                height: fittedPhoto.height,
                style: { objectFit: "contain" },
              })
            )
          )
        )
      ),
      renderBottomBar()
    );
  };

  /**
   * Mode 2: editorial collaboration card (no base photo, collaborator logo/name provided).
   */
  const buildMode2Element = (usePartnerImage: boolean) => {
    const amaSize = computeFittedDimensions(450, 141, 148, 46);
    const deckText = getCleanDeckSubtitle(options.headline, options.subtitle, 220);
    const headlineTypo = getEditorialCollabTypography(options.headline, Boolean(deckText));

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: serifFontFamily,
          position: "relative",
          overflow: "hidden",
        },
      },
      h("img", {
        src: EDITORIAL_WATERMARK_DATA_URI,
        width: 360,
        height: 360,
        style: {
          position: "absolute",
          right: 0,
          bottom: 45,
        },
      }),
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: "34px 56px 30px 56px",
            position: "relative",
          },
        },
        h(
          "div",
          {
            style: {
              width: "100%",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            },
          },
          renderTopicBadge(),
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain", flexShrink: 0 },
          })
        ),
        h(
          "div",
          {
            style: {
              width: "100%",
              maxWidth: 1030,
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "center",
              flex: 1,
              paddingTop: 18,
              paddingBottom: 18,
            },
          },
          h(
            "div",
            {
              style: {
                fontSize: headlineTypo.fontSize,
                fontWeight: 700,
                lineHeight: headlineTypo.lineHeight,
                color: "#1E1711",
                display: "flex",
                width: "100%",
              },
            },
            headlineTypo.text
          ),
          h("div", {
            style: {
              width: 86,
              height: 4,
              borderRadius: 999,
              backgroundColor: "#C9A227",
              marginTop: 20,
              marginBottom: deckText ? 18 : 0,
              display: "flex",
            },
          }),
          deckText
            ? h(
                "div",
                {
                  style: {
                    fontSize: 23,
                    fontWeight: 400,
                    lineHeight: 1.42,
                    color: "#4A4036",
                    display: "flex",
                    width: "100%",
                    maxWidth: 960,
                  },
                },
                deckText
              )
            : null
        ),
        h(
          "div",
          {
            style: {
              width: "100%",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-start",
            },
          },
          renderSeamlessPartnerMark(usePartnerImage, "editorial")
        )
      ),
      renderBottomBar()
    );
  };

  /**
   * Mode 3: content only (no base photo, no publisher logo) with framed 1:1 AI topic visual.
   */
  const buildMode3Element = (useAiIllustration: boolean) => {
    const amaSize = computeFittedDimensions(450, 141, 148, 46);
    const headlineTypo = getSplitColumnTypography(options.headline);
    const deckText = getCleanDeckSubtitle(options.headline, options.subtitle, 190);

    const activeVisual =
      useAiIllustration && illustrationInfo
        ? illustrationInfo
        : { dataUri: FALLBACK_ILLUSTRATION_DATA_URI, width: 400, height: 400 };
    const fittedVisual = computeFittedDimensions(
      activeVisual.width,
      activeVisual.height,
      VISUAL_BOX_SIZE,
      VISUAL_BOX_SIZE
    );

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: serifFontFamily,
          overflow: "hidden",
        },
      },
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: "30px 48px 26px 48px",
          },
        },
        h(
          "div",
          {
            style: {
              width: "100%",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 14,
              flexShrink: 0,
            },
          },
          renderTopicBadge(),
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain", flexShrink: 0 },
          })
        ),
        h(
          "div",
          {
            style: {
              width: "100%",
              flex: 1,
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 36,
            },
          },
          h(
            "div",
            {
              style: {
                width: 636,
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "center",
              },
            },
            h(
              "div",
              {
                style: {
                  fontSize: headlineTypo.fontSize,
                  fontWeight: 700,
                  lineHeight: headlineTypo.lineHeight,
                  color: "#1E1711",
                  display: "flex",
                  width: "100%",
                },
              },
              headlineTypo.text
            ),
            h("div", {
              style: {
                width: 78,
                height: 4,
                borderRadius: 999,
                backgroundColor: "#C9A227",
                marginTop: 20,
                marginBottom: deckText ? 18 : 0,
                display: "flex",
              },
            }),
            deckText
              ? h(
                  "div",
                  {
                    style: {
                      fontSize: 21,
                      fontWeight: 400,
                      lineHeight: 1.42,
                      color: "#4A4036",
                      display: "flex",
                      width: "100%",
                    },
                  },
                  deckText
                )
              : null
          ),
          h(
            "div",
            {
              style: {
                width: VISUAL_BOX_SIZE + 16,
                height: VISUAL_BOX_SIZE + 16,
                borderRadius: 24,
                backgroundColor: "#FAF6EE",
                border: "1.5px solid #E5DAC3",
                padding: 8,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              },
            },
            h("img", {
              src: activeVisual.dataUri,
              width: fittedVisual.width,
              height: fittedVisual.height,
              style: {
                borderRadius: 16,
                objectFit: "contain",
              },
            })
          )
        )
      ),
      renderBottomBar()
    );
  };

  /**
   * Article Split Layout (uniform for BOTH portrait & landscape single images):
   * Left: Caption Badge (VIEW POINT / ARTICLE) + Article Title + Person/Author Name (+ optional Collaborator)
   * Right: AMA Connect Logo top-right + Single Uploaded Photo (or AI illustration)
   */
  const buildArticleSplitElement = (
    useBasePhoto: boolean,
    usePartnerImage: boolean,
    useAiIllustration: boolean
  ) => {
    const amaSize = computeFittedDimensions(450, 141, 152, 48);
    const headlineTypo = getSplitColumnTypography(options.headline);
    const cleanPersonName = trimAtWordBoundary(authorName, 56);
    const deckText = getCleanDeckSubtitle(
      options.headline,
      options.subtitle,
      isCollab ? 150 : 185
    );

    const activeMedia =
      useBasePhoto && basePhotoInfo
        ? basePhotoInfo
        : useAiIllustration && illustrationInfo
          ? illustrationInfo
          : { dataUri: FALLBACK_ILLUSTRATION_DATA_URI, width: 400, height: 400 };

    // Right image viewport: leaves room cleanly below the photo when person name is present
    const fittedMedia = computeFittedDimensions(
      activeMedia.width,
      activeMedia.height,
      436,
      cleanPersonName ? 430 : 482
    );

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: serifFontFamily,
          overflow: "hidden",
        },
      },
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            display: "flex",
            flexDirection: "row",
            justifyContent: "space-between",
            padding: "30px 44px 26px 48px",
            gap: 32,
          },
        },
        // LEFT COLUMN: Caption Badge + Article Title + Person/Author Name
        h(
          "div",
          {
            style: {
              width: 636,
              height: "100%",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            },
          },
          renderTopicBadge(),
          h(
            "div",
            {
              style: {
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "center",
                flex: 1,
                paddingTop: 16,
                paddingBottom: isCollab ? 14 : 8,
              },
            },
            h(
              "div",
              {
                style: {
                  fontSize: headlineTypo.fontSize,
                  fontWeight: 700,
                  lineHeight: headlineTypo.lineHeight,
                  color: "#1E1711",
                  display: "flex",
                  width: "100%",
                },
              },
              headlineTypo.text
            ),
            h("div", {
              style: {
                width: 82,
                height: 4,
                borderRadius: 999,
                backgroundColor: "#C9A227",
                marginTop: 20,
                marginBottom: deckText ? 18 : 0,
                display: "flex",
              },
            }),
            deckText
              ? h(
                  "div",
                  {
                    style: {
                      fontSize: 21,
                      fontWeight: 400,
                      lineHeight: 1.4,
                      color: "#4A4036",
                      display: "flex",
                      width: "100%",
                    },
                  },
                  deckText
                )
              : null
          ),
          isCollab
            ? h(
                "div",
                {
                  style: {
                    width: "100%",
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "flex-start",
                  },
                },
                renderSeamlessPartnerMark(usePartnerImage, "split")
              )
            : null
        ),
        // RIGHT COLUMN: AMA Connect Logo + Single Image + Person Name Below Photo
        h(
          "div",
          {
            style: {
              width: 440,
              height: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
              justifyContent: "space-between",
              gap: 14,
              flexShrink: 0,
            },
          },
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain", flexShrink: 0 },
          }),
          h(
            "div",
            {
              style: {
                width: "100%",
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
                justifyContent: "center",
                gap: 10,
              },
            },
            h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 16,
                  border: "1.5px solid #EAE0CC",
                  backgroundColor: "#FAF8F3",
                  overflow: "hidden",
                },
              },
              h("img", {
                src: activeMedia.dataUri,
                width: fittedMedia.width,
                height: fittedMedia.height,
                style: { objectFit: "contain" },
              })
            ),
            cleanPersonName
              ? h(
                  "div",
                  {
                    style: {
                      width: fittedMedia.width,
                      fontSize: 22,
                      fontWeight: 700,
                      lineHeight: 1.2,
                      color: "#1E1711",
                      textAlign: "center",
                      display: "flex",
                      justifyContent: "center",
                    },
                  },
                  cleanPersonName
                )
              : null
          )
        )
      ),
      renderBottomBar()
    );
  };

  /**
   * Article Spotlight Layout (zero article title/body text; keeps caption badge, top-right AMA Connect logo,
   * large collaborator logo, single photo containing 1..N people anchored flush against the gold-topped
   * dark brown `#30261C` bottom strip, and bold white sans-serif person name(s) centered directly inside the
   * dark brown strip with zero `"AMA CONNECT"` text at the bottom).
   */
  const buildArticleSpotlightElement = (
    useBasePhoto: boolean,
    usePartnerImage: boolean,
    useAiIllustration: boolean
  ) => {
    const amaSize = computeFittedDimensions(450, 141, 148, 46);
    const activeMedia =
      useBasePhoto && basePhotoInfo
        ? basePhotoInfo
        : useAiIllustration && illustrationInfo
          ? illustrationInfo
          : { dataUri: FALLBACK_ILLUSTRATION_DATA_URI, width: 400, height: 400 };

    // When people are cut off by the photo's own left/right edge, that straight cut must not
    // float on the white canvas: run it to the poster's edge, or else fade it out.
    const usesBasePhoto = useBasePhoto && Boolean(basePhotoInfo);
    const cutLeft = usesBasePhoto && Boolean(options.baseImageCutLeft);
    const cutRight = usesBasePhoto && Boolean(options.baseImageCutRight);

    const renderSpotlightPhoto = (
      size: { width: number; height: number },
      visibleHeight: number,
      fadeLeft: boolean,
      fadeRight: boolean
    ) => {
      const fadeWidth = Math.round(size.width * 0.12);
      const renderFade = (side: "left" | "right") =>
        h("div", {
          style: {
            position: "absolute",
            top: 0,
            [side]: 0,
            width: fadeWidth,
            height: visibleHeight,
            background: `linear-gradient(${
              side === "left" ? "90deg" : "270deg"
            }, rgba(255,255,255,1) 0%, rgba(255,255,255,0) 100%)`,
            display: "flex",
          },
        });
      return h(
        "div",
        {
          style: {
            position: "relative",
            width: size.width,
            height: visibleHeight,
            display: "flex",
            alignItems: "flex-start",
            overflow: "hidden",
            flexShrink: 0,
          },
        },
        h("img", {
          src: activeMedia.dataUri,
          width: size.width,
          height: size.height,
          style: { objectFit: "contain", flexShrink: 0 },
        }),
        fadeLeft ? renderFade("left") : null,
        fadeRight ? renderFade("right") : null
      );
    };

    // 1 PERSON: Photo left attached flush onto the dark brown bottom strip, Big Collaboration Logo centered right,
    // Caption badge top-left, AMA Connect logo top-right, person name inside the dark brown bottom strip.
    if (spotlightCount === 1) {
      const hasSingleName = Boolean(spotlightNames[0]);
      const fittedLeftPhoto = computeFittedDimensions(
        activeMedia.width,
        activeMedia.height,
        530,
        536
      );

      return h(
        "div",
        {
          style: {
            width: POSTER_WIDTH,
            height: POSTER_HEIGHT,
            display: "flex",
            flexDirection: "column",
            backgroundColor: "#FFFFFF",
            fontFamily: sansFontFamily,
            overflow: "hidden",
          },
        },
        h(
          "div",
          {
            style: {
              width: "100%",
              flex: 1,
              display: "flex",
              flexDirection: "row",
              justifyContent: "space-between",
              padding: "24px 44px 0 36px",
              gap: 28,
            },
          },
          // LEFT: Top-left caption badge + Single Person Photo flush to bottom strip
          h(
            "div",
            {
              style: {
                width: 540,
                height: "100%",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                alignItems: "center",
              },
            },
            h(
              "div",
              {
                style: {
                  width: "100%",
                  display: "flex",
                  justifyContent: "flex-start",
                },
              },
              renderTopicBadge()
            ),
            h(
              "div",
              {
                style: {
                  width: "100%",
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  paddingTop: 8,
                },
              },
              renderSpotlightPhoto(fittedLeftPhoto, fittedLeftPhoto.height, cutLeft, cutRight)
            )
          ),
          // RIGHT: AMA Connect Logo top-right + Big Collaboration Logo centered
          h(
            "div",
            {
              style: {
                flex: 1,
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
                justifyContent: "space-between",
                paddingBottom: 28,
              },
            },
            h("img", {
              src: AMA_LOGO_DATA_URI,
              width: amaSize.width,
              height: amaSize.height,
              style: { objectFit: "contain", flexShrink: 0 },
            }),
            h(
              "div",
              {
                style: {
                  width: "100%",
                  flex: 1,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                },
              },
              isCollab ? renderSeamlessPartnerMark(usePartnerImage, "spotlight_side") : null
            )
          )
        ),
        // Bottom brown strip with gold top hairline + person name aligned under left photo (zero AMA CONNECT text)
        h(
          "div",
          {
            style: {
              width: "100%",
              display: "flex",
              flexDirection: "column",
              flexShrink: 0,
            },
          },
          h("div", {
            style: {
              width: "100%",
              height: 4,
              background: "linear-gradient(90deg, #C9A227 0%, #E3C15A 55%, #C9A227 100%)",
              display: "flex",
            },
          }),
          h(
            "div",
            {
              style: {
                width: "100%",
                height: 44,
                backgroundColor: "#30261C",
                padding: "0 44px 0 36px",
                display: "flex",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-start",
              },
            },
            hasSingleName
              ? h(
                  "div",
                  {
                    style: {
                      width: 540,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 21,
                      fontWeight: 700,
                      letterSpacing: "0.2px",
                      color: "#FAF6EE",
                      textAlign: "center",
                      fontFamily: sansFontFamily,
                    },
                  },
                  spotlightNames[0]
                )
              : null
          )
        )
      );
    }

    // 2+ PERSONS (2, 3, 4, 5+): Top bar (Badge left | Big Collab Logo center | AMA Connect top-right)
    // + Group Photo flush against bottom gold hairline & dark brown strip
    // + White sans-serif person names aligned strictly below each person inside the dark brown strip (zero AMA CONNECT text).
    const hasAnyGroupName = spotlightNames.some(Boolean);
    const GROUP_PHOTO_MAX_HEIGHT = 474;
    const edgeToEdgeHeight = Math.round(
      (POSTER_WIDTH * activeMedia.height) / Math.max(1, activeMedia.width)
    );
    // Edge to edge may trim the bottom of the photo (never the heads), but only up to about 30%
    const isEdgeToEdge =
      (cutLeft || cutRight) && edgeToEdgeHeight <= GROUP_PHOTO_MAX_HEIGHT * 1.45;
    const fittedGroupPhoto = isEdgeToEdge
      ? { width: POSTER_WIDTH, height: edgeToEdgeHeight }
      : computeFittedDimensions(
          activeMedia.width,
          activeMedia.height,
          1140,
          GROUP_PHOTO_MAX_HEIGHT
        );
    const groupNameFontSize =
      spotlightCount <= 2
        ? 20
        : spotlightCount === 3
          ? 18
          : spotlightCount === 4
            ? 15
            : 14;

    return h(
      "div",
      {
        style: {
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#FFFFFF",
          fontFamily: sansFontFamily,
          overflow: "hidden",
        },
      },
      h(
        "div",
        {
          style: {
            width: "100%",
            padding: "20px 40px 4px 36px",
            display: "flex",
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 20,
            flexShrink: 0,
            minHeight: 124,
          },
        },
        h(
          "div",
          {
            style: {
              width: 220,
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "flex-start",
              flexShrink: 0,
            },
          },
          renderTopicBadge()
        ),
        h(
          "div",
          {
            style: {
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              paddingTop: 2,
            },
          },
          isCollab ? renderSeamlessPartnerMark(usePartnerImage, "spotlight_top") : null
        ),
        h(
          "div",
          {
            style: {
              width: 220,
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "flex-end",
              flexShrink: 0,
            },
          },
          h("img", {
            src: AMA_LOGO_DATA_URI,
            width: amaSize.width,
            height: amaSize.height,
            style: { objectFit: "contain", flexShrink: 0 },
          })
        )
      ),
      h(
        "div",
        {
          style: {
            width: "100%",
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-end",
            padding: isEdgeToEdge ? "0" : "0 24px",
          },
        },
        renderSpotlightPhoto(
          fittedGroupPhoto,
          Math.min(fittedGroupPhoto.height, GROUP_PHOTO_MAX_HEIGHT),
          cutLeft && !isEdgeToEdge,
          cutRight && !isEdgeToEdge
        )
      ),
      h(
        "div",
        {
          style: {
            width: "100%",
            display: "flex",
            flexDirection: "column",
            flexShrink: 0,
          },
        },
        h("div", {
          style: {
            width: "100%",
            height: 4,
            background: "linear-gradient(90deg, #C9A227 0%, #E3C15A 55%, #C9A227 100%)",
            display: "flex",
          },
        }),
        h(
          "div",
          {
            style: {
              width: "100%",
              height: 44,
              backgroundColor: "#30261C",
              padding: isEdgeToEdge ? "0" : "0 24px",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            },
          },
          hasAnyGroupName
            ? h(
                "div",
                {
                  style: {
                    width: Math.max(fittedGroupPhoto.width, 460),
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  },
                },
                spotlightNames.map((pName, idx) =>
                  h(
                    "div",
                    {
                      key: `sp-name-${idx}`,
                      style: {
                        flex: 1,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: groupNameFontSize,
                        fontWeight: 700,
                        letterSpacing: "0.1px",
                        color: "#FAF6EE",
                        textAlign: "center",
                        fontFamily: sansFontFamily,
                      },
                    },
                    pName || ""
                  )
                )
              )
            : null
        )
      )
    );
  };

  const buildPosterElement = (
    useBasePhoto: boolean,
    usePartnerImage: boolean,
    useAiIllustration: boolean
  ) => {
    const mode = resolveMode(useBasePhoto);
    if (
      mode === "article_spotlight_1" ||
      mode === "article_spotlight_2" ||
      mode === "article_spotlight_3" ||
      mode === "article_spotlight_group"
    ) {
      return buildArticleSpotlightElement(useBasePhoto, usePartnerImage, useAiIllustration);
    }
    if (mode === "article_split") {
      return buildArticleSplitElement(useBasePhoto, usePartnerImage, useAiIllustration);
    }
    if (mode === "photo_vertical_collab" || mode === "photo_vertical_standard") {
      return buildMode1VerticalElement(usePartnerImage);
    }
    if (mode === "photo_collab" || mode === "photo_standard") {
      return buildMode1LandscapeElement(usePartnerImage);
    }
    if (mode === "editorial_collab") {
      return buildMode2Element(usePartnerImage);
    }
    return buildMode3Element(useAiIllustration);
  };

  const renderAttempt = async (
    useBasePhoto: boolean,
    usePartnerImage: boolean,
    useAiIllustration: boolean,
    useCustomFonts: boolean
  ): Promise<{ buffer: Buffer; layoutMode: PosterLayoutMode }> => {
    const layoutMode = resolveMode(useBasePhoto);
    const imgResponse = new ImageResponse(
      buildPosterElement(useBasePhoto, usePartnerImage, useAiIllustration),
      {
        width: POSTER_WIDTH,
        height: POSTER_HEIGHT,
        ...(useCustomFonts && combinedFonts ? { fonts: combinedFonts } : {}),
      }
    );
    return {
      buffer: Buffer.from(await imgResponse.arrayBuffer()),
      layoutMode,
    };
  };

  const hasBase = Boolean(basePhotoInfo);
  const hasPartner = Boolean(partnerInfo);
  const hasIll = Boolean(illustrationInfo);
  const hasFonts = Boolean(fonts);

  // Multi-tier resilience: corrupted photo/logo/visual degrades gracefully instead of HTTP 500.
  const attempts: Array<[boolean, boolean, boolean, boolean]> = [
    [hasBase, hasPartner, hasIll, hasFonts],
    [hasBase, false, hasIll, hasFonts],
    [hasBase, hasPartner, false, hasFonts],
    [false, hasPartner, hasIll, hasFonts],
    [false, false, false, hasFonts],
    [false, false, false, false],
  ];

  let rendered: { buffer: Buffer; layoutMode: PosterLayoutMode } | null = null;
  let lastError: unknown = null;
  const tried = new Set<string>();

  for (const [useBase, usePartner, useIll, useF] of attempts) {
    const key = `${useBase}:${usePartner}:${useIll}:${useF}`;
    if (tried.has(key)) continue;
    tried.add(key);
    try {
      rendered = await renderAttempt(useBase, usePartner, useIll, useF);
      break;
    } catch (err) {
      lastError = err;
      console.warn(`[NewsImageComposer] Render fallback (${key}):`, err);
    }
  }

  if (!rendered) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to render news poster");
  }

  return {
    buffer: rendered.buffer,
    contentType: "image/png",
    width: POSTER_WIDTH,
    height: POSTER_HEIGHT,
    layoutMode: rendered.layoutMode,
    badgeLabel,
  };
}
