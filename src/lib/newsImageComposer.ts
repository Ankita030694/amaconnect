import sharp from "sharp";

export const POSTER_WIDTH = 1200;
export const POSTER_HEIGHT = 675;

const ILLUSTRATION_SIZE = 448;
const ILLUSTRATION_X = 696;
const ILLUSTRATION_Y = 114;

const LEFT_X = 62;
const LEFT_MAX_WIDTH = 602;

const FONT_STACK =
  "'DejaVu Sans', 'Liberation Sans', 'Segoe UI', Arial, Helvetica, sans-serif";

export interface ComposeNewsPosterOptions {
  headline: string;
  category?: string;
  illustrationBuffer?: Buffer | null;
  isCollaboration?: boolean;
  collaboratorName?: string;
  collaboratorLogoBuffer?: Buffer | null;
}

export interface ComposeNewsPosterResult {
  buffer: Buffer;
  contentType: string;
  width: number;
  height: number;
}

function escapeXml(text: string): string {
  return (text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function cleanHeadlineText(raw: string): string {
  return (raw || "")
    .replace(/\u2014|\u2013|—/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Conservative character width estimator (with extra safety margin so librsvg/pango
 * never clips text at the right boundary on any OS font fallback).
 */
function estimateTextWidth(text: string, fontSize: number, bold = true): number {
  let units = 0;
  for (const ch of text) {
    if ("ilI1.,:;'|!()[]".includes(ch)) units += 0.36;
    else if (ch === " ") units += 0.32;
    else if ("fjrt-/".includes(ch)) units += 0.44;
    else if ("mwMWG@%".includes(ch)) units += 0.90;
    else if (ch >= "A" && ch <= "Z") units += 0.72;
    else if (ch >= "0" && ch <= "9") units += 0.64;
    else units += 0.59;
  }
  const weightBoost = bold ? 1.07 : 1.0;
  const safetyBuffer = 1.08;
  return units * fontSize * weightBoost * safetyBuffer;
}

function wrapTextToWidth(
  text: string,
  maxWidth: number,
  fontSize: number,
  maxLines: number,
  bold = true
): { lines: string[]; truncated: boolean } {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return { lines: [], truncated: false };

  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (let i = 0; i < words.length; i++) {
    let word = words[i];

    // If a single long word exceeds maxWidth, split it safely rather than clipping
    if (estimateTextWidth(word, fontSize, bold) > maxWidth) {
      if (current) {
        lines.push(current);
        current = "";
        if (lines.length >= maxLines) {
          truncated = true;
          break;
        }
      }
      let chunk = "";
      for (const ch of word) {
        if (estimateTextWidth(chunk + ch, fontSize, bold) > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
          if (lines.length >= maxLines) {
            truncated = true;
            break;
          }
        } else {
          chunk += ch;
        }
      }
      if (truncated) break;
      current = chunk;
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (estimateTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (lines.length >= maxLines) {
        truncated = true;
        current = "";
        break;
      }
      current = word;
    }
  }

  if (current && lines.length < maxLines) {
    lines.push(current);
  } else if (current) {
    truncated = true;
  }

  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1];
    while (last.length > 3 && estimateTextWidth(`${last}...`, fontSize, bold) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = `${last.replace(/[,.;:-]+$/, "")}...`;
  }

  return { lines, truncated };
}

function fitHeadline(
  rawHeadline: string,
  maxWidth: number,
  maxLines = 4
): { lines: string[]; fontSize: number; lineHeight: number } {
  const headline = cleanHeadlineText(rawHeadline) || "Latest Legal News & Court Update";
  const candidateSizes = [42, 38, 34, 30, 27, 24];

  for (const fontSize of candidateSizes) {
    const result = wrapTextToWidth(headline, maxWidth, fontSize, maxLines, true);
    if (!result.truncated && result.lines.length <= maxLines) {
      return {
        lines: result.lines,
        fontSize,
        lineHeight: Math.round(fontSize * 1.24),
      };
    }
  }

  const fallbackSize = 23;
  const fallback = wrapTextToWidth(headline, maxWidth, fallbackSize, maxLines, true);
  return {
    lines: fallback.lines,
    fontSize: fallbackSize,
    lineHeight: Math.round(fallbackSize * 1.24),
  };
}

function fitSingleLineFontSize(
  text: string,
  maxWidth: number,
  preferredSize: number,
  minSize: number,
  bold = false
): { text: string; fontSize: number } {
  let clean = cleanHeadlineText(text);
  for (let size = preferredSize; size >= minSize; size--) {
    if (estimateTextWidth(clean, size, bold) <= maxWidth) {
      return { text: clean, fontSize: size };
    }
  }
  let trimmed = clean;
  while (trimmed.length > 6 && estimateTextWidth(`${trimmed}...`, minSize, bold) > maxWidth) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return { text: `${trimmed}...`, fontSize: minSize };
}

// Embedded official AMA CONNECT vector logo (identical to public/logo2.svg) so serverless
// bundling never needs runtime fs/process.cwd() reads that trace the entire project into NFT.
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
<path d="M119.666 141V34.0511L158.115 120.378L119.666 141Z" fill="url(#paint0_linear_3848_868)"/>
<path d="M161.961 6.23473L123.512 24.9388L161 113.184L161.961 6.23473Z" fill="url(#paint1_linear_3848_868)"/>
<path d="M47.0967 0L0.477732 21.102H114.863L162.052 0H47.0967Z" fill="url(#paint2_linear_3848_868)"/>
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
<defs>
<linearGradient id="paint0_linear_3848_868" x1="152.828" y1="149.633" x2="126.018" y2="63.2741" gradientUnits="userSpaceOnUse">
<stop offset="0.752607" stop-color="#D29E0D"/>
</linearGradient>
<linearGradient id="paint1_linear_3848_868" x1="134.086" y1="10.5509" x2="162.33" y2="113.214" gradientUnits="userSpaceOnUse">
<stop offset="0.552337" stop-color="#D29E0D"/>
</linearGradient>
<linearGradient id="paint2_linear_3848_868" x1="-23.0721" y1="29.2551" x2="-11.0346" y2="55.7201" gradientUnits="userSpaceOnUse">
<stop offset="1" stop-color="#D29E0D"/>
</linearGradient>
</defs>
</svg>`;

function getAmaConnectLogoSvgBuffer(): Buffer {
  return Buffer.from(AMA_CONNECT_LOGO_SVG, "utf8");
}

/**
 * Generates a crisp fallback monogram + wordmark logo badge when a collaborating
 * publisher's image logo wasn't uploaded or couldn't be fetched.
 */
function buildPublisherTextBadgeSvg(publisherName: string, maxWidth: number, height: number): {
  svg: Buffer;
  width: number;
  height: number;
} {
  const cleanName = cleanHeadlineText(publisherName) || "Partner Publisher";
  const words = cleanName
    .split(/[\s/&,+_-]+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter((w) => w.length > 0 && !["and", "of", "the", "for", "in", "by"].includes(w.toLowerCase()));
  const initials =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`.toUpperCase()
      : (words[0] || cleanName).slice(0, 2).toUpperCase();

  const iconSize = height - 12;
  const textAreaMax = Math.max(80, maxWidth - iconSize - 32);
  const fitted = fitSingleLineFontSize(cleanName, textAreaMax, 22, 13, true);
  const textWidth = Math.ceil(estimateTextWidth(fitted.text, fitted.fontSize, true));
  const totalWidth = Math.min(maxWidth, Math.max(iconSize + 90, iconSize + 28 + textWidth));

  const svg = Buffer.from(
    `<svg width="${totalWidth}" height="${height}" viewBox="0 0 ${totalWidth} ${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="${totalWidth - 2}" height="${height - 2}" rx="12" fill="#FAF6EC" stroke="#E5D7B8" stroke-width="1.5"/>
      <rect x="6" y="6" width="${iconSize}" height="${iconSize}" rx="9" fill="#30261C"/>
      <text x="${6 + iconSize / 2}" y="${6 + iconSize / 2 + 7}" text-anchor="middle" font-family="${FONT_STACK}" font-size="20" font-weight="800" fill="#D4AF37">${escapeXml(initials)}</text>
      <text x="${iconSize + 18}" y="${Math.round(height / 2 + fitted.fontSize * 0.35)}" font-family="${FONT_STACK}" font-size="${fitted.fontSize}" font-weight="800" fill="#2D2319">${escapeXml(fitted.text)}</text>
    </svg>`
  );

  return { svg, width: totalWidth, height };
}

/**
 * Clean fallback vector legal illustration in AMA Connect's ivory/mocha/gold palette
 * if both OpenAI image generation and Pollinations are unavailable.
 */
function buildFallbackIllustrationSvg(size: number): Buffer {
  return Buffer.from(
    `<svg width="${size}" height="${size}" viewBox="0 0 448 448" xmlns="http://www.w3.org/2000/svg">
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
      <circle cx="224" cy="212" r="146" fill="#C9A227" fill-opacity="0.10"/>
      <circle cx="224" cy="212" r="108" fill="#30261C" fill-opacity="0.06"/>
      <!-- Minimal editorial pillars & scales of justice -->
      <rect x="128" y="328" width="192" height="16" rx="8" fill="#30261C"/>
      <rect x="156" y="310" width="136" height="14" rx="6" fill="url(#gold)"/>
      <rect x="216" y="128" width="16" height="184" rx="8" fill="#30261C"/>
      <circle cx="224" cy="122" r="16" fill="url(#gold)"/>
      <rect x="122" y="152" width="204" height="10" rx="5" fill="#30261C"/>
      <!-- Left scale pan -->
      <line x1="146" y1="162" x2="118" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
      <line x1="146" y1="162" x2="174" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
      <path d="M110 236 Q146 266 182 236 Z" fill="url(#gold)"/>
      <!-- Right scale pan -->
      <line x1="302" y1="162" x2="274" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
      <line x1="302" y1="162" x2="330" y2="236" stroke="#B8860B" stroke-width="4" stroke-linecap="round"/>
      <path d="M266 236 Q302 266 338 236 Z" fill="url(#gold)"/>
    </svg>`
  );
}

/**
 * Prepares a rounded-corner square illustration at exact 1:1 ratio so ZERO pixels
 * of the generated artwork are cropped from any edge.
 */
async function prepareFramedIllustration(
  illustrationBuffer?: Buffer | null
): Promise<Buffer> {
  const source =
    illustrationBuffer && illustrationBuffer.length > 0
      ? illustrationBuffer
      : buildFallbackIllustrationSvg(ILLUSTRATION_SIZE);

  // Contain inside exact 1:1 square on clean warm ivory canvas so nothing is ever cropped
  const resized = await sharp(source)
    .resize({
      width: ILLUSTRATION_SIZE,
      height: ILLUSTRATION_SIZE,
      fit: "contain",
      background: { r: 250, g: 247, b: 240, alpha: 1 },
    })
    .png()
    .toBuffer();

  const roundedMask = Buffer.from(
    `<svg width="${ILLUSTRATION_SIZE}" height="${ILLUSTRATION_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${ILLUSTRATION_SIZE}" height="${ILLUSTRATION_SIZE}" rx="22" ry="22" fill="#FFFFFF"/>
    </svg>`
  );

  return sharp(resized)
    .composite([{ input: roundedMask, blend: "dest-in" }])
    .png()
    .toBuffer();
}

/**
 * Prepares the collaborator logo image cleanly inside bounded dimensions without clipping.
 */
async function prepareCollaboratorLogoImage(
  logoBuffer: Buffer,
  maxWidth: number,
  maxHeight: number
): Promise<{ buffer: Buffer; width: number; height: number } | null> {
  try {
    let working = sharp(logoBuffer, { density: 300 });
    const meta = await working.metadata();
    if (!meta.width || !meta.height) return null;

    // Trim excess blank padding if safe (ignore error on solid-color icons)
    try {
      const trimmed = await sharp(logoBuffer, { density: 300 }).trim({ threshold: 10 }).png().toBuffer();
      const tMeta = await sharp(trimmed).metadata();
      if (tMeta.width && tMeta.height && tMeta.width >= 16 && tMeta.height >= 16) {
        working = sharp(trimmed);
      }
    } catch {
      working = sharp(logoBuffer, { density: 300 });
    }

    const resized = await working
      .resize({
        width: maxWidth,
        height: maxHeight,
        fit: "inside",
        withoutEnlargement: false,
      })
      .png()
      .toBuffer();

    const finalMeta = await sharp(resized).metadata();
    if (!finalMeta.width || !finalMeta.height) return null;

    return {
      buffer: resized,
      width: finalMeta.width,
      height: finalMeta.height,
    };
  } catch {
    return null;
  }
}

/**
 * Composites a clean light/ivory 1200x675 editorial news poster card featuring:
 * - Strict topic-matched category badge & auto-fitted headline (zero clipping)
 * - Official AMA CONNECT vector logo (never "AMA Legal Solutions")
 * - Optional Collaborator Publisher Logo × AMA Connect lockup
 * - Framed 1:1 topic-specific AI illustration with zero edge cropping
 */
export async function composeNewsPoster(
  options: ComposeNewsPosterOptions
): Promise<ComposeNewsPosterResult> {
  const headline = cleanHeadlineText(options.headline) || "Legal News Update";
  const categoryLabel = cleanHeadlineText(options.category || "Legal Updates").toUpperCase();
  const isCollab = Boolean(options.isCollaboration && cleanHeadlineText(options.collaboratorName || ""));
  const collabName = cleanHeadlineText(options.collaboratorName || "");

  // 1. Fit headline strictly inside left safe column (zero clipping)
  const fittedHeadline = fitHeadline(headline, LEFT_MAX_WIDTH - 12, 4);
  const headlineStartY = 152;
  const headlineBlockHeight =
    fittedHeadline.lines.length * fittedHeadline.lineHeight;
  const dividerY = Math.min(392, headlineStartY + headlineBlockHeight + 16);

  // 2. Prepare official AMA CONNECT logo (strictly from public/logo2.svg)
  const amaLogoSvg = getAmaConnectLogoSvgBuffer();
  const amaTargetHeight = isCollab ? 64 : 74;
  const amaTargetMaxWidth = isCollab ? 215 : 250;
  const amaLogoBuffer = await sharp(amaLogoSvg, { density: 300 })
    .resize({
      width: amaTargetMaxWidth,
      height: amaTargetHeight,
      fit: "inside",
    })
    .png()
    .toBuffer();
  const amaMeta = await sharp(amaLogoBuffer).metadata();
  const amaW = amaMeta.width || 204;
  const amaH = amaMeta.height || 64;

  // 3. Prepare collaborator logo (if collaboration mode is enabled)
  let partnerLogo: { buffer: Buffer; width: number; height: number } | null = null;
  const xGap = 24;
  const xSymbolWidth = 30;

  if (isCollab) {
    const maxPartnerW = Math.max(150, LEFT_MAX_WIDTH - amaW - xGap * 2 - xSymbolWidth - 10);
    const maxPartnerH = 66;

    if (options.collaboratorLogoBuffer && options.collaboratorLogoBuffer.length > 0) {
      partnerLogo = await prepareCollaboratorLogoImage(
        options.collaboratorLogoBuffer,
        Math.min(200, maxPartnerW),
        maxPartnerH
      );
    }

    if (!partnerLogo) {
      const badge = buildPublisherTextBadgeSvg(collabName, Math.min(270, maxPartnerW), 62);
      const badgePng = await sharp(badge.svg).png().toBuffer();
      partnerLogo = { buffer: badgePng, width: badge.width, height: badge.height };
    }
  }

  // Compute lockup coordinates strictly within safe left bounds
  const lockupCenterY = Math.max(dividerY + 62, 472);
  let partnerX = LEFT_X;
  let partnerY = Math.round(lockupCenterY - (partnerLogo?.height || 64) / 2);
  let xCenterX = LEFT_X;
  let amaX = LEFT_X;
  let amaY = Math.round(lockupCenterY - amaH / 2);

  if (isCollab && partnerLogo) {
    partnerX = LEFT_X;
    xCenterX = partnerX + partnerLogo.width + xGap + Math.round(xSymbolWidth / 2);
    amaX = partnerX + partnerLogo.width + xGap + xSymbolWidth + xGap;
  }

  // 4. Category pill sizing
  const pillText = isCollab ? `COLLABORATION  •  ${categoryLabel}` : categoryLabel;
  const fittedPill = fitSingleLineFontSize(pillText, LEFT_MAX_WIDTH - 40, 14, 11, true);
  const pillW = Math.min(
    LEFT_MAX_WIDTH,
    Math.ceil(estimateTextWidth(fittedPill.text, fittedPill.fontSize, true)) + 40
  );

  // 5. Footer attribution line (strictly AMA Connect, NEVER "AMA Legal Solutions")
  const rawFooter = isCollab
    ? `Powered by AMA Connect  •  In collaboration with ${collabName}`
    : `Powered by AMA Connect  •  www.amaconnect.in`;
  const fittedFooter = fitSingleLineFontSize(rawFooter, LEFT_MAX_WIDTH, 16, 12, false);

  // 6. Build clean light/ivory SVG base & typography layer
  const headlineTspans = fittedHeadline.lines
    .map(
      (line, idx) =>
        `<tspan x="${LEFT_X}" dy="${idx === 0 ? 0 : fittedHeadline.lineHeight}">${escapeXml(line)}</tspan>`
    )
    .join("");

  const xConnectorSvg =
    isCollab && partnerLogo
      ? `<g transform="translate(${xCenterX}, ${lockupCenterY})">
           <line x1="-11" y1="-11" x2="11" y2="11" stroke="url(#goldX)" stroke-width="5.5" stroke-linecap="round"/>
           <line x1="11" y1="-11" x2="-11" y2="11" stroke="url(#goldX)" stroke-width="5.5" stroke-linecap="round"/>
         </g>`
      : "";

  const baseSvg = Buffer.from(
    `<svg width="${POSTER_WIDTH}" height="${POSTER_HEIGHT}" viewBox="0 0 ${POSTER_WIDTH} ${POSTER_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="canvasBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FAF6EE"/>
          <stop offset="100%" stop-color="#F2EBD9"/>
        </linearGradient>
        <linearGradient id="topAccent" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#30261C"/>
          <stop offset="55%" stop-color="#C9A227"/>
          <stop offset="100%" stop-color="#E0BC4B"/>
        </linearGradient>
        <linearGradient id="goldX" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#E09F1F"/>
          <stop offset="100%" stop-color="#B8860B"/>
        </linearGradient>
        <clipPath id="cardClip">
          <rect x="20" y="20" width="1160" height="635" rx="22" ry="22"/>
        </clipPath>
      </defs>

      <!-- Warm Ivory Outer Margin -->
      <rect width="${POSTER_WIDTH}" height="${POSTER_HEIGHT}" fill="url(#canvasBg)"/>

      <!-- Main Crisp White/Ivory Editorial Card -->
      <g clip-path="url(#cardClip)">
        <rect x="20" y="20" width="1160" height="635" fill="#FFFFFF"/>
        <!-- Subtle warm corner ambience -->
        <circle cx="1140" cy="70" r="240" fill="#D4AF37" fill-opacity="0.06"/>
        <circle cx="90" cy="640" r="190" fill="#C9A227" fill-opacity="0.05"/>
        <!-- Top Brand Accent Bar -->
        <rect x="20" y="20" width="1160" height="8" fill="url(#topAccent)"/>
      </g>
      <rect x="20" y="20" width="1160" height="635" rx="22" ry="22" fill="none" stroke="#E5DAC3" stroke-width="1.5"/>

      <!-- Left Top Category Pill -->
      <rect x="${LEFT_X}" y="62" width="${pillW}" height="34" rx="17" fill="#FAF4E4" stroke="#E6D2A2" stroke-width="1.2"/>
      <circle cx="${LEFT_X + 18}" cy="79" r="4.5" fill="#C9A227"/>
      <text x="${LEFT_X + 31}" y="${79 + Math.round(fittedPill.fontSize * 0.35)}" font-family="${FONT_STACK}" font-size="${fittedPill.fontSize}" font-weight="700" letter-spacing="1.1" fill="#7A5A0A">${escapeXml(fittedPill.text)}</text>

      <!-- Main Exact Headline (Strictly Auto-Fitted Inside Safe Column) -->
      <text x="${LEFT_X}" y="${headlineStartY}" font-family="${FONT_STACK}" font-size="${fittedHeadline.fontSize}" font-weight="800" fill="#1F1914">${headlineTspans}</text>

      <!-- Gold Accent Divider -->
      <rect x="${LEFT_X}" y="${dividerY}" width="78" height="4.5" rx="2.25" fill="#C9A227"/>

      <!-- Optional Gold X Connector Between Partner Logo and AMA Connect Logo -->
      ${xConnectorSvg}

      <!-- Bottom Attribution Line (AMA Connect Only) -->
      <line x1="${LEFT_X}" y1="558" x2="${LEFT_X + LEFT_MAX_WIDTH - 12}" y2="558" stroke="#EFE7D6" stroke-width="1.2"/>
      <text x="${LEFT_X}" y="596" font-family="${FONT_STACK}" font-size="${fittedFooter.fontSize}" font-weight="600" fill="#5C5248">${escapeXml(fittedFooter.text)}</text>

      <!-- Right Column Header Tag & Framed Container Border for 1:1 Illustration -->
      <text x="${ILLUSTRATION_X + ILLUSTRATION_SIZE}" y="86" text-anchor="end" font-family="${FONT_STACK}" font-size="13" font-weight="700" letter-spacing="1.4" fill="#9A8C78">AMA CONNECT NEWS DESK</text>
      <rect x="${ILLUSTRATION_X - 8}" y="${ILLUSTRATION_Y - 8}" width="${ILLUSTRATION_SIZE + 16}" height="${ILLUSTRATION_SIZE + 16}" rx="28" ry="28" fill="#FAF6EE" stroke="#E5DAC3" stroke-width="1.5"/>
      <text x="${ILLUSTRATION_X + ILLUSTRATION_SIZE}" y="604" text-anchor="end" font-family="${FONT_STACK}" font-size="13" font-weight="700" letter-spacing="0.6" fill="#B8860B">www.amaconnect.in</text>
    </svg>`
  );

  // 7. Prepare 1:1 topic illustration (0% crop)
  const framedIllustration = await prepareFramedIllustration(options.illustrationBuffer);

  // 8. Composite all layers cleanly onto 1200x675 canvas
  const layers: Parameters<ReturnType<typeof sharp>["composite"]>[0] = [
    { input: framedIllustration, left: ILLUSTRATION_X, top: ILLUSTRATION_Y },
    { input: amaLogoBuffer, left: Math.max(LEFT_X, amaX), top: amaY },
  ];

  if (isCollab && partnerLogo) {
    layers.push({
      input: partnerLogo.buffer,
      left: partnerX,
      top: partnerY,
    });
  }

  const finalPng = await sharp(baseSvg)
    .composite(layers)
    .png({ quality: 90, compressionLevel: 9 })
    .toBuffer();

  return {
    buffer: finalPng,
    contentType: "image/png",
    width: POSTER_WIDTH,
    height: POSTER_HEIGHT,
  };
}
