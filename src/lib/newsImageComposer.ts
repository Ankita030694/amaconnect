import fs from "node:fs";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";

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

function getAmaConnectLogoSvgBuffer(): Buffer {
  const candidates = [
    path.join(process.cwd(), "public", "logo2.svg"),
    path.join(process.cwd(), "public", "AmaConnect.svg"),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath);
    }
  }
  // Safe vector fallback explicitly branded AMA CONNECT (never Legal Solutions)
  return Buffer.from(
    `<svg width="360" height="100" viewBox="0 0 360 100" xmlns="http://www.w3.org/2000/svg">
      <rect x="4" y="10" width="80" height="80" rx="14" fill="#30261C"/>
      <polygon points="62,10 84,10 84,90 62,90" fill="#D29E0D"/>
      <text x="12" y="74" font-family="${FONT_STACK}" font-size="24" font-weight="800" fill="#FFFFFF">AMA</text>
      <text x="102" y="46" font-family="${FONT_STACK}" font-size="30" font-weight="800" fill="#2D2319">AMA</text>
      <text x="102" y="80" font-family="${FONT_STACK}" font-size="30" font-weight="800" fill="#2D2319">CONNECT</text>
    </svg>`
  );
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
  const layers: OverlayOptions[] = [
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
