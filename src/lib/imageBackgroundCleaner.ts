import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { detectImageBufferInfo, type DetectedImageInfo } from "./newsImageComposer";

export interface CleanedImageAsset {
  buffer: Buffer;
  mimeType: DetectedImageInfo["mimeType"];
  width: number;
  height: number;
  backgroundRemoved: boolean;
  recoloredDark?: boolean;
  /** Person photos only: the person runs off this side of the photo, so it ends in a straight cut. */
  cutLeft?: boolean;
  cutRight?: boolean;
}

function rgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

/**
 * Pure-JS RGBA image decoder for PNG and JPEG (zero native binaries / zero libvips collision with next/og).
 */
function decodeRgbaBuffer(
  buf: Buffer,
  mimeType: DetectedImageInfo["mimeType"],
  maxDim: number
): { data: Uint8Array; width: number; height: number } | null {
  try {
    let rawData: Uint8Array;
    let width: number;
    let height: number;

    if (mimeType === "image/png") {
      const parsed = PNG.sync.read(buf);
      rawData = new Uint8Array(parsed.data);
      width = parsed.width;
      height = parsed.height;
    } else if (mimeType === "image/jpeg") {
      const decoded = jpeg.decode(buf, {
        useTArray: true,
        formatAsRGBA: true,
        maxMemoryUsageInMB: 256,
        maxResolutionInMP: 45,
      });
      rawData = new Uint8Array(decoded.data);
      width = decoded.width;
      height = decoded.height;
    } else {
      return null;
    }

    if (width <= 0 || height <= 0) return null;
    if (Math.max(width, height) <= maxDim) {
      return { data: rawData, width, height };
    }

    // Smooth pure-JS bilinear downscale for oversized uploads
    const scale = maxDim / Math.max(width, height);
    const dstW = Math.max(1, Math.round(width * scale));
    const dstH = Math.max(1, Math.round(height * scale));
    const out = new Uint8Array(dstW * dstH * 4);

    for (let dy = 0; dy < dstH; dy++) {
      const sy = (dy * (height - 1)) / Math.max(1, dstH - 1);
      const y0 = Math.floor(sy);
      const y1 = Math.min(height - 1, y0 + 1);
      const wy = sy - y0;

      for (let dx = 0; dx < dstW; dx++) {
        const sx = (dx * (width - 1)) / Math.max(1, dstW - 1);
        const x0 = Math.floor(sx);
        const x1 = Math.min(width - 1, x0 + 1);
        const wx = sx - x0;

        const i00 = (y0 * width + x0) * 4;
        const i10 = (y0 * width + x1) * 4;
        const i01 = (y1 * width + x0) * 4;
        const i11 = (y1 * width + x1) * 4;
        const dstIdx = (dy * dstW + dx) * 4;

        for (let c = 0; c < 4; c++) {
          const top = rawData[i00 + c] * (1 - wx) + rawData[i10 + c] * wx;
          const bot = rawData[i01 + c] * (1 - wx) + rawData[i11 + c] * wx;
          out[dstIdx + c] = clampByte(top * (1 - wy) + bot * wy);
        }
      }
    }

    return { data: out, width: dstW, height: dstH };
  } catch {
    return null;
  }
}

/**
 * Finds the dominant color among sampled `[r, g, b]` perimeter pixels using 16-step quantization
 * so a small corner badge or hair strand cannot skew the detected background color.
 */
function findDominantColor(samples: Array<[number, number, number]>): {
  r: number;
  g: number;
  b: number;
  matchRatio: number;
} {
  if (samples.length === 0) {
    return { r: 255, g: 255, b: 255, matchRatio: 0 };
  }

  const buckets = new Map<
    string,
    { count: number; sumR: number; sumG: number; sumB: number }
  >();
  for (const [r, g, b] of samples) {
    const key = `${r >> 4}:${g >> 4}:${b >> 4}`;
    const entry = buckets.get(key) || { count: 0, sumR: 0, sumG: 0, sumB: 0 };
    entry.count++;
    entry.sumR += r;
    entry.sumG += g;
    entry.sumB += b;
    buckets.set(key, entry);
  }

  let best = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
  for (const entry of buckets.values()) {
    if (entry.count > best.count) best = entry;
  }

  const bgR = Math.round(best.sumR / Math.max(1, best.count));
  const bgG = Math.round(best.sumG / Math.max(1, best.count));
  const bgB = Math.round(best.sumB / Math.max(1, best.count));

  let matches = 0;
  for (const [r, g, b] of samples) {
    if (rgbDist(r, g, b, bgR, bgG, bgB) <= 38) {
      matches++;
    }
  }

  return {
    r: bgR,
    g: bgG,
    b: bgB,
    matchRatio: matches / samples.length,
  };
}

/**
 * Crops an RGBA pixel buffer to its opaque bounding box and encodes as a transparent PNG in pure JS.
 */
function cropAndEncodePng(
  data: Uint8Array,
  w: number,
  h: number,
  opts: {
    padTop: number;
    padSides: number;
    padBottom: number;
    keepBottomFlush?: boolean;
    flushLeft?: boolean;
    flushRight?: boolean;
  }
): { buffer: Buffer; width: number; height: number } {
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[rowOff + x * 4 + 3] > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const left = maxX >= minX ? Math.max(0, minX - (opts.flushLeft ? 0 : opts.padSides)) : 0;
  const right = maxX >= minX ? Math.min(w - 1, maxX + (opts.flushRight ? 0 : opts.padSides)) : w - 1;
  const top = maxY >= minY ? Math.max(0, minY - opts.padTop) : 0;
  const bottom =
    maxY >= minY
      ? opts.keepBottomFlush
        ? Math.min(h - 1, maxY)
        : Math.min(h - 1, maxY + opts.padBottom)
      : h - 1;

  const cropW = Math.max(1, right - left + 1);
  const cropH = Math.max(1, bottom - top + 1);

  const outPng = new PNG({ width: cropW, height: cropH });
  for (let y = 0; y < cropH; y++) {
    const srcStart = ((top + y) * w + left) * 4;
    const dstStart = y * cropW * 4;
    outPng.data.set(data.subarray(srcStart, srcStart + cropW * 4), dstStart);
  }

  return {
    buffer: PNG.sync.write(outPng),
    width: cropW,
    height: cropH,
  };
}

/** Average colour of the (2r+1)x(2r+1) square around every pixel, as [r, g, b, r, g, b, ...]. */
function boxBlurRgb(data: Uint8Array, w: number, h: number, r: number): Float32Array {
  const out = new Float32Array(w * h * 3);
  const stride = w + 1;
  const sums = new Uint32Array(stride * (h + 1));
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += data[(y * w + x) * 4 + c];
        sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
      }
    }
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(w, x + r + 1);
        const total =
          sums[y1 * stride + x1] -
          sums[y0 * stride + x1] -
          sums[y1 * stride + x0] +
          sums[y0 * stride + x0];
        out[(y * w + x) * 3 + c] = total / ((y1 - y0) * (x1 - x0));
      }
    }
  }
  return out;
}

/** Grows (value 1) or shrinks (value 0) a mask by `r` pixels in every direction. */
function spreadMask(mask: Uint8Array, w: number, h: number, r: number, value: 0 | 1): Uint8Array {
  let src = mask;
  for (const horizontal of [true, false]) {
    const out = new Uint8Array(w * h);
    const lines = horizontal ? h : w;
    const len = horizontal ? w : h;
    const step = horizontal ? 1 : w;
    for (let line = 0; line < lines; line++) {
      const start = horizontal ? line * w : line;
      let hits = 0;
      for (let i = -r; i < len; i++) {
        if (i + r < len && src[start + (i + r) * step] === value) hits++;
        if (i - r - 1 >= 0 && src[start + (i - r - 1) * step] === value) hits--;
        if (i >= 0) out[start + i * step] = hits > 0 ? value : 1 - value;
      }
    }
    src = out;
  }
  return src;
}

/**
 * Finds white or pale clothes that the background flood removed because they nearly match a
 * light wall. Returns the pixels to protect, or null when nothing was wrongly removed.
 *
 * The real wall is traced again on a smoothed copy with a tight tolerance that follows slow
 * lighting changes but stops at the faint outline of the clothes, where the colour changes quickly. Whatever the first flood removed
 * beyond that is protected only if it is a solid patch that is brighter than the wall or tinted
 * differently. Thin halos and plain wall shadows are still removed as before.
 */
function findRemovedPaleClothes(
  data: Uint8Array,
  w: number,
  h: number,
  removed: Uint8Array,
  bg: { r: number; g: number; b: number },
  inset: number,
  sideLimit: number
): Uint8Array | null {
  const WALL_TOLERANCE = 4;
  const OUTLINE_STEP = 3.5;
  const OUTLINE_REACH = 4;
  const total = w * h;
  let smooth = boxBlurRgb(data, w, h, 2);
  // Grainy photo: smooth more, or the grain hides the faint outline of the clothes
  let grain = 0;
  let sampled = 0;
  for (let pos = 0; pos < total; pos += 7) {
    if (!removed[pos] || data[pos * 4 + 3] < 255) continue;
    grain += Math.abs(data[pos * 4 + 1] - smooth[pos * 3 + 1]);
    sampled++;
  }
  if (sampled > 0 && grain / sampled > 1.6) smooth = boxBlurRgb(data, w, h, 4);

  // 1. Trace the real wall, letting the expected colour drift slowly along the way
  const wall = new Uint8Array(total);
  const expected = new Float32Array(total * 3);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const isOutline = (pos: number) => {
    const x = pos % w;
    const y = (pos - x) / w;
    const left = (pos - Math.min(x, OUTLINE_REACH)) * 3;
    const right = (pos + Math.min(w - 1 - x, OUTLINE_REACH)) * 3;
    const up = (pos - Math.min(y, OUTLINE_REACH) * w) * 3;
    const down = (pos + Math.min(h - 1 - y, OUTLINE_REACH) * w) * 3;
    const change = (a: number, b: number) =>
      rgbDist(smooth[a], smooth[a + 1], smooth[a + 2], smooth[b], smooth[b + 1], smooth[b + 2]);
    return change(left, right) > OUTLINE_STEP || change(up, down) > OUTLINE_STEP;
  };
  const visit = (pos: number, r: number, g: number, b: number, tolerance: number) => {
    if (wall[pos] || !removed[pos]) return;
    const i = pos * 3;
    if (rgbDist(smooth[i], smooth[i + 1], smooth[i + 2], r, g, b) > tolerance) return;
    if (isOutline(pos)) return;
    wall[pos] = 1;
    expected[i] = r + (smooth[i] - r) * 0.06;
    expected[i + 1] = g + (smooth[i + 1] - g) * 0.06;
    expected[i + 2] = b + (smooth[i + 2] - b) * 0.06;
    queue[tail++] = pos;
  };
  const seedInset = inset + 2;
  const seed = (x: number, y: number) => {
    const i = (y * w + x) * 3;
    // The wall may be lit unevenly along the edges, so each seed starts from its own colour
    if (rgbDist(smooth[i], smooth[i + 1], smooth[i + 2], bg.r, bg.g, bg.b) <= 14) {
      visit(y * w + x, smooth[i], smooth[i + 1], smooth[i + 2], 1);
    }
  };
  for (let x = seedInset; x < w - seedInset; x++) seed(x, seedInset);
  for (let y = seedInset; y < Math.min(sideLimit, Math.floor(h * 0.35)); y++) {
    seed(seedInset, y);
    seed(w - 1 - seedInset, y);
  }
  while (head < tail) {
    const pos = queue[head++];
    const x = pos % w;
    const i = pos * 3;
    const r = expected[i];
    const g = expected[i + 1];
    const b = expected[i + 2];
    if (x > 0) visit(pos - 1, r, g, b, WALL_TOLERANCE);
    if (x + 1 < w) visit(pos + 1, r, g, b, WALL_TOLERANCE);
    if (pos >= w) visit(pos - w, r, g, b, WALL_TOLERANCE);
    if (pos + w < total) visit(pos + w, r, g, b, WALL_TOLERANCE);
  }

  // The trace stops a few pixels short of every outline, so finish the wall up to it
  let edgeStart = 0;
  for (let step = 0; step < OUTLINE_REACH + 3; step++) {
    const edgeEnd = tail;
    for (let k = edgeStart; k < edgeEnd; k++) {
      const pos = queue[k];
      const x = pos % w;
      const e = pos * 3;
      for (const next of [
        x > 0 ? pos - 1 : -1,
        x + 1 < w ? pos + 1 : -1,
        pos - w,
        pos + w < total ? pos + w : -1,
      ]) {
        if (next < 0 || wall[next] || !removed[next]) continue;
        const i = next * 3;
        const distance = rgbDist(
          smooth[i],
          smooth[i + 1],
          smooth[i + 2],
          expected[e],
          expected[e + 1],
          expected[e + 2]
        );
        if (distance > WALL_TOLERANCE) continue;
        wall[next] = 1;
        expected[i] = expected[e];
        expected[i + 1] = expected[e + 1];
        expected[i + 2] = expected[e + 2];
        queue[tail++] = next;
      }
    }
    edgeStart = edgeEnd;
  }

  // 2. Removed, but not wall: keep only solid patches, not thin halos around people
  const doubtful = new Uint8Array(total);
  // Same patches without the specks that grain leaves in them, used to judge how solid they are
  const pale = new Uint8Array(total);
  for (let y = inset; y < h; y++) {
    for (let x = inset; x < w - inset; x++) {
      const pos = y * w + x;
      if (wall[pos]) continue;
      if (removed[pos]) doubtful[pos] = 1;
      const i = pos * 3;
      if (
        removed[pos] ||
        rgbDist(smooth[i], smooth[i + 1], smooth[i + 2], bg.r, bg.g, bg.b) <= 24
      ) {
        pale[pos] = 1;
      }
    }
  }
  const radius = Math.max(3, Math.round(Math.max(w, h) / 230));
  const solid = spreadMask(spreadMask(pale, w, h, radius, 0), w, h, radius + 2, 1);

  // 3. Protect patches that are brighter than the wall or tinted differently (a shadow is neither)
  const bgLum = luminance(bg.r, bg.g, bg.b);
  const isUnlikeWall = (pos: number) => {
    const i = pos * 3;
    const lum = luminance(smooth[i], smooth[i + 1], smooth[i + 2]);
    if (lum > bgLum + 2) return true;
    // A pure white backdrop has nothing darker of its own: soft shadows were already traced as wall
    if (bgLum >= 248 && lum < bgLum - 4) return true;
    const tint = rgbDist(
      smooth[i] - lum,
      smooth[i + 1] - lum,
      smooth[i + 2] - lum,
      bg.r - bgLum,
      bg.g - bgLum,
      bg.b - bgLum
    );
    return tint > 2.5;
  };
  const minArea = total * 0.001;
  const seen = new Uint8Array(total);
  const keep = new Uint8Array(total);
  let found = false;
  for (let start = 0; start < total; start++) {
    if (seen[start] || !doubtful[start] || !solid[start]) continue;
    head = 0;
    tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let unlike = 0;
    while (head < tail) {
      const pos = queue[head++];
      if (isUnlikeWall(pos)) unlike++;
      const x = pos % w;
      for (const next of [
        x > 0 ? pos - 1 : -1,
        x + 1 < w ? pos + 1 : -1,
        pos - w,
        pos + w < total ? pos + w : -1,
      ]) {
        if (next < 0 || seen[next] || !doubtful[next] || !solid[next]) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    if (tail < minArea || unlike / tail < 0.5) continue;
    found = true;
    for (let k = 0; k < tail; k++) keep[queue[k]] = 1;
  }
  if (!found) return null;

  // 4. Reach a short way into narrow parts of the same clothes, like collar tips and shoulders
  let frontier: number[] = [];
  for (let pos = 0; pos < total; pos++) if (keep[pos]) frontier.push(pos);
  for (let step = 0; step < radius * 5 && frontier.length > 0; step++) {
    const nextFrontier: number[] = [];
    for (const pos of frontier) {
      const x = pos % w;
      for (const next of [
        x > 0 ? pos - 1 : -1,
        x + 1 < w ? pos + 1 : -1,
        pos - w,
        pos + w < total ? pos + w : -1,
      ]) {
        if (next < 0 || keep[next] || !doubtful[next]) continue;
        const i = next * 4;
        const lum = luminance(data[i], data[i + 1], data[i + 2]);
        const blueTint = data[i + 2] - lum - (bg.b - bgLum);
        const redTint = data[i] - lum - (bg.r - bgLum);
        const darkerThanWhite = bgLum >= 248 && lum < bgLum - 4;
        if (lum <= bgLum + 2 && !darkerThanWhite && Math.hypot(blueTint, redTint) <= 2) continue;
        keep[next] = 1;
        nextFrontier.push(next);
      }
    }
    frontier = nextFrontier;
  }

  // 5. Close small notches left between those clothes and the person's neck or arms
  const person = new Uint8Array(total);
  for (let pos = 0; pos < total; pos++) person[pos] = keep[pos] || !removed[pos] ? 1 : 0;
  const notch = radius * 2;
  const closed = spreadMask(spreadMask(person, w, h, notch, 1), w, h, notch, 0);
  const nearClothes = spreadMask(keep, w, h, radius * 3, 1);
  for (let pos = 0; pos < total; pos++) {
    if (doubtful[pos] && closed[pos] && nearClothes[pos]) keep[pos] = 1;
  }
  return keep;
}

/** True when a cut-out person fills a real part of the photo's left or right edge. */
function isCutAtSide(
  data: Uint8Array,
  w: number,
  h: number,
  side: "left" | "right",
  inset: number
): boolean {
  // Look just inside the edge, past any cleared frame and its softened pixel
  const offset = Math.min(w - 1, inset + 2);
  const x = side === "left" ? offset : w - 1 - offset;
  let filled = 0;
  for (let y = 0; y < h; y++) {
    if (data[(y * w + x) * 4 + 3] > 128) filled++;
  }
  return filled / h >= 0.08;
}

/** Trims a cut-out person photo, leaving no empty strip on sides where the person is cut off. */
function finishPersonCutout(
  data: Uint8Array,
  w: number,
  h: number,
  inset: number
): CleanedImageAsset {
  const cutLeft = isCutAtSide(data, w, h, "left", inset);
  const cutRight = isCutAtSide(data, w, h, "right", inset);
  const trimmed = cropAndEncodePng(data, w, h, {
    padTop: 8,
    padSides: 8,
    padBottom: 0,
    keepBottomFlush: true,
    flushLeft: cutLeft,
    flushRight: cutRight,
  });
  return {
    buffer: trimmed.buffer,
    mimeType: "image/png",
    width: trimmed.width,
    height: trimmed.height,
    backgroundRemoved: true,
    cutLeft,
    cutRight,
  };
}

interface ShapeBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * True when a shape sits on the same line as a neighbouring shape, like the last letter of a word
 * (or a full stop / ® right beside one), so it is part of the logo and not a stray corner icon.
 */
function isPartOfTextLine(shape: ShapeBox, others: ShapeBox[]): boolean {
  const shapeH = shape.maxY - shape.minY + 1;
  return others.some((other) => {
    if (other === shape) return false;
    const otherH = other.maxY - other.minY + 1;
    const overlap = Math.min(shape.maxY, other.maxY) - Math.max(shape.minY, other.minY) + 1;
    if (overlap < shapeH * 0.6) return false;
    const gap = Math.max(shape.minX - other.maxX, other.minX - shape.maxX);
    if (gap < -0.35 * shapeH) return false; // one inside the other, not side by side
    const sizeRatio = shapeH / otherH;
    const similarHeight = sizeRatio >= 0.7 && sizeRatio <= 1.4;
    return gap <= otherH * (similarHeight ? 2.2 : 0.35);
  });
}

/**
 * Strips solid/white/grey box backgrounds from collaborator logos so they merge seamlessly
 * onto our pure `#FFFFFF` poster canvas while preserving 100% of the logo's original colors.
 * If a logo consists of white foreground marks on a colored box (e.g. white ExpressVPN on red),
 * keeps the exact original brand box & colors intact, trims away 1-3px screenshot borders and
 * corner UI widgets, and rounds it cleanly into a sleek compact badge so white text stays visible.
 */
export async function cleanCollaboratorLogoBuffer(
  buf: Buffer,
  mimeType: DetectedImageInfo["mimeType"]
): Promise<CleanedImageAsset> {
  const info = detectImageBufferInfo(buf);
  const fallback: CleanedImageAsset = {
    buffer: buf,
    mimeType,
    width: info?.width || 256,
    height: info?.height || 256,
    backgroundRemoved: false,
  };

  if (mimeType === "image/svg+xml" || mimeType === "image/gif" || mimeType === "image/webp") {
    return fallback;
  }

  const decoded = decodeRgbaBuffer(buf, mimeType, 900);
  if (!decoded) return fallback;

  try {
    const { data, width: w, height: h } = decoded;
    const origData = new Uint8Array(data);

    // 1. Check whether border (at 0px and 4px inset to ignore 1-3px screenshot frames) is already transparent
    const inset = w > 24 && h > 24 ? 4 : 0;
    let borderCount = 0;
    let transparentBorder = 0;
    const borderSamples: Array<[number, number, number]> = [];

    const sampleBorderPixel = (x: number, y: number) => {
      const idx = (y * w + x) * 4;
      const a = data[idx + 3];
      borderCount++;
      if (a < 25) {
        transparentBorder++;
      } else {
        borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    };

    for (let x = inset; x < w - inset; x++) {
      sampleBorderPixel(x, inset);
      if (h - 1 - inset > inset) sampleBorderPixel(x, h - 1 - inset);
    }
    for (let y = inset + 1; y < h - 1 - inset; y++) {
      sampleBorderPixel(inset, y);
      if (w - 1 - inset > inset) sampleBorderPixel(w - 1 - inset, y);
    }

    const alreadyTransparent = borderCount > 0 && transparentBorder / borderCount >= 0.55;

    if (alreadyTransparent) {
      const trimmed = cropAndEncodePng(data, w, h, {
        padTop: 4,
        padSides: 4,
        padBottom: 4,
      });
      return {
        buffer: trimmed.buffer,
        mimeType: "image/png",
        width: trimmed.width,
        height: trimmed.height,
        backgroundRemoved: true,
        recoloredDark: false,
      };
    }

    // 2. Opaque perimeter: detect solid background box (white, grey, black, or brand color)
    const dominant = findDominantColor(borderSamples);
    if (dominant.matchRatio < 0.48) {
      return fallback;
    }

    const { r: bgR, g: bgG, b: bgB } = dominant;
    const bgLum = luminance(bgR, bgG, bgB);
    const bgSat = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);
    const hasColoredOrDarkBg = bgLum < 200 || bgSat > 38;

    const bgMask = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let qHead = 0;
    let qTail = 0;

    const seedTol = hasColoredOrDarkBg ? 54 : 44;

    const trySeed = (x: number, y: number) => {
      const pos = y * w + x;
      if (bgMask[pos]) return;
      const idx = pos * 4;
      if (rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) <= seedTol) {
        bgMask[pos] = 1;
        queue[qTail++] = pos;
      }
    };

    for (let x = 0; x < w; x++) {
      trySeed(x, 0);
      if (inset > 0) trySeed(x, inset);
      if (h > 1) trySeed(x, h - 1);
      if (inset > 0 && h - 1 - inset > inset) trySeed(x, h - 1 - inset);
    }
    for (let y = 1; y < h - 1; y++) {
      trySeed(0, y);
      if (inset > 0) trySeed(inset, y);
      if (w > 1) trySeed(w - 1, y);
      if (inset > 0 && w - 1 - inset > inset) trySeed(w - 1 - inset, y);
    }

    // Clear 1-3px dark/frame screenshot border lines surrounding the inset background
    if (inset > 0) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (x < inset || x >= w - inset || y < inset || y >= h - inset) {
            bgMask[y * w + x] = 1;
          }
        }
      }
    }

    while (qHead < qTail) {
      const pos = queue[qHead++];
      const cx = pos % w;
      const cy = (pos - cx) / w;
      const neighbors = [
        cx > 0 ? pos - 1 : -1,
        cx + 1 < w ? pos + 1 : -1,
        cy > 0 ? pos - w : -1,
        cy + 1 < h ? pos + w : -1,
      ];
      for (const nPos of neighbors) {
        if (nPos < 0 || bgMask[nPos]) continue;
        const nIdx = nPos * 4;
        if (rgbDist(data[nIdx], data[nIdx + 1], data[nIdx + 2], bgR, bgG, bgB) <= seedTol) {
          bgMask[nPos] = 1;
          queue[qTail++] = nPos;
        }
      }
    }

    // Clear enclosed counter holes matching background box color inside letters (e, p, O, R, A)
    const holeTol = hasColoredOrDarkBg ? 42 : 30;
    for (let pos = 0; pos < w * h; pos++) {
      if (bgMask[pos]) continue;
      const idx = pos * 4;
      if (rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) <= holeTol) {
        bgMask[pos] = 1;
      }
    }

    // Apply alpha matte + smooth anti-aliased edge feathering
    const SOFT_LOW = hasColoredOrDarkBg ? 32 : 22;
    const SOFT_HIGH = hasColoredOrDarkBg ? 88 : 60;
    for (let pos = 0; pos < w * h; pos++) {
      const idx = pos * 4;
      if (bgMask[pos]) {
        data[idx + 3] = 0;
        continue;
      }
      const d = rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB);
      if (d < SOFT_HIGH) {
        const ratio = Math.max(0, Math.min(1, (d - SOFT_LOW) / (SOFT_HIGH - SOFT_LOW)));
        data[idx + 3] = clampByte(data[idx + 3] * ratio);
      }
    }

    // Evaluate remaining foreground visibility on #FFFFFF without recoloring the logo
    let fgCount = 0;
    let fgLumSum = 0;
    let lightFgCount = 0;
    for (let pos = 0; pos < w * h; pos++) {
      const idx = pos * 4;
      if (data[idx + 3] >= 40) {
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const l = luminance(r, g, b);
        fgCount++;
        fgLumSum += l;
        if (l > 168 || (Math.min(r, g, b) > 135 && l > 158)) {
          lightFgCount++;
        }
      }
    }

    const isLightForeground =
      fgCount > 0 && (lightFgCount / fgCount >= 0.22 || fgLumSum / fgCount >= 160);

    // Decontaminate subtle background fringe on semi-transparent edges for transparent cutouts
    for (let pos = 0; pos < w * h; pos++) {
      const idx = pos * 4;
      const a = data[idx + 3];
      if (a > 0 && a < 245) {
        const aNorm = Math.max(0.2, a / 255);
        data[idx] = clampByte((data[idx] - (1 - aNorm) * bgR) / aNorm);
        data[idx + 1] = clampByte((data[idx + 1] - (1 - aNorm) * bgG) / aNorm);
        data[idx + 2] = clampByte((data[idx + 2] - (1 - aNorm) * bgB) / aNorm);
      }
    }

    // Prune isolated bottom-right UI screenshot badges (e.g., Google Lens icon in corner)
    if (w > 60 && h > 60) {
      const compVisited = new Uint8Array(w * h);
      const compQueue = new Int32Array(w * h);
      const components: Array<{ pixels: number[]; minX: number; maxX: number; minY: number; maxY: number }> = [];

      for (let startPos = 0; startPos < w * h; startPos++) {
        if (compVisited[startPos] || data[startPos * 4 + 3] <= 30) continue;
        let qh = 0;
        let qt = 0;
        compQueue[qt++] = startPos;
        compVisited[startPos] = 1;
        const pixels: number[] = [];
        let minX = w, maxX = 0, minY = h, maxY = 0;

        while (qh < qt) {
          const p = compQueue[qh++];
          pixels.push(p);
          const px = p % w;
          const py = (p - px) / w;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;

          for (let dy = -2; dy <= 2; dy++) {
            const ny = py + dy;
            if (ny < 0 || ny >= h) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = px + dx;
              if (nx < 0 || nx >= w) continue;
              const np = ny * w + nx;
              if (!compVisited[np] && data[np * 4 + 3] > 30) {
                compVisited[np] = 1;
                compQueue[qt++] = np;
              }
            }
          }
        }
        components.push({ pixels, minX, maxX, minY, maxY });
      }

      if (components.length >= 2) {
        const totalFg = components.reduce((sum, c) => sum + c.pixels.length, 0);
        const largestSize = Math.max(...components.map((c) => c.pixels.length));
        const cornerWidgetThresh = Math.round(totalFg * 0.35);
        for (const comp of components) {
          if (comp.pixels.length === largestSize) continue;
          const inBottomRightCorner =
            comp.minX > w * 0.72 && comp.minY > h * 0.65 && comp.pixels.length <= cornerWidgetThresh;
          const inTopRightCorner =
            comp.minX > w * 0.78 && comp.maxY < h * 0.28 && comp.pixels.length <= cornerWidgetThresh;
          if (
            (inBottomRightCorner || inTopRightCorner) &&
            !isPartOfTextLine(comp, components)
          ) {
            for (const p of comp.pixels) {
              data[p * 4 + 3] = 0;
            }
          }
        }
      }
    }

    // If the logo is white/light text on a colored/dark box (e.g. white ExpressVPN on red),
    // preserve exact original brand colors inside a sleek trimmed & rounded pill so it stays visible on #FFFFFF.
    if (hasColoredOrDarkBg && isLightForeground) {
      let fgMinX = w;
      let fgMaxX = -1;
      let fgMinY = h;
      let fgMaxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (data[(y * w + x) * 4 + 3] > 25) {
            if (x < fgMinX) fgMinX = x;
            if (x > fgMaxX) fgMaxX = x;
            if (y < fgMinY) fgMinY = y;
            if (y > fgMaxY) fgMaxY = y;
          }
        }
      }

      if (fgMaxX >= fgMinX && fgMaxY >= fgMinY) {
        const fgW = fgMaxX - fgMinX + 1;
        const fgH = fgMaxY - fgMinY + 1;
        const padX = Math.max(14, Math.round(fgH * 0.22));
        const padY = Math.max(10, Math.round(fgH * 0.16));

        const badgeW = fgW + padX * 2;
        const badgeH = fgH + padY * 2;
        const badgePng = new PNG({ width: badgeW, height: badgeH });
        const radius = Math.min(18, Math.max(10, Math.round(Math.min(badgeW, badgeH) * 0.14)));

        for (let by = 0; by < badgeH; by++) {
          const sy = fgMinY - padY + by;
          for (let bx = 0; bx < badgeW; bx++) {
            const sx = fgMinX - padX + bx;
            const dstIdx = (by * badgeW + bx) * 4;

            // Sample original pixel if inside clean interior bounds; otherwise fill cleanly with brand bg
            const inCleanInterior =
              sx >= inset && sx < w - inset && sy >= inset && sy < h - inset;
            if (inCleanInterior) {
              const sPos = sy * w + sx;
              const sIdx = sPos * 4;
              // Replace pruned corner widget areas cleanly with brand background color
              const wasPrunedWidget = bgMask[sPos] === 0 && data[sIdx + 3] === 0;
              if (wasPrunedWidget) {
                badgePng.data[dstIdx] = bgR;
                badgePng.data[dstIdx + 1] = bgG;
                badgePng.data[dstIdx + 2] = bgB;
                badgePng.data[dstIdx + 3] = 255;
              } else {
                badgePng.data[dstIdx] = origData[sIdx];
                badgePng.data[dstIdx + 1] = origData[sIdx + 1];
                badgePng.data[dstIdx + 2] = origData[sIdx + 2];
                badgePng.data[dstIdx + 3] = 255;
              }
            } else {
              badgePng.data[dstIdx] = bgR;
              badgePng.data[dstIdx + 1] = bgG;
              badgePng.data[dstIdx + 2] = bgB;
              badgePng.data[dstIdx + 3] = 255;
            }

            // Smooth anti-aliased rounded pill corners
            const cx = bx < radius ? radius - 0.5 : bx >= badgeW - radius ? badgeW - radius - 0.5 : bx;
            const cy = by < radius ? radius - 0.5 : by >= badgeH - radius ? badgeH - radius - 0.5 : by;
            if (
              (bx < radius || bx >= badgeW - radius) &&
              (by < radius || by >= badgeH - radius)
            ) {
              const dist = Math.hypot(bx - cx, by - cy);
              if (dist > radius + 0.6) {
                badgePng.data[dstIdx + 3] = 0;
              } else if (dist > radius - 0.6) {
                const aa = Math.max(0, Math.min(1, (radius + 0.6 - dist) / 1.2));
                badgePng.data[dstIdx + 3] = clampByte(255 * aa);
              }
            }
          }
        }

        return {
          buffer: PNG.sync.write(badgePng),
          mimeType: "image/png",
          width: badgeW,
          height: badgeH,
          backgroundRemoved: true,
          recoloredDark: false,
        };
      }
    }

    const trimmed = cropAndEncodePng(data, w, h, {
      padTop: 4,
      padSides: 4,
      padBottom: 4,
    });

    return {
      buffer: trimmed.buffer,
      mimeType: "image/png",
      width: trimmed.width,
      height: trimmed.height,
      backgroundRemoved: true,
      recoloredDark: false,
    };
  } catch {
    return fallback;
  }
}

/**
 * Optional AI background isolation via OpenAI `/v1/images/edits` ONLY when an uploaded person
 * photo has a complex/busy non-uniform backdrop (outdoor, office, conference stage).
 */
async function isolateComplexPhotoWithAi(
  pngBuffer: Buffer,
  apiKey?: string
): Promise<Buffer | null> {
  if (!apiKey) return null;
  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(pngBuffer)], { type: "image/png" });
    form.append("image", blob, "portrait.png");
    form.append("model", "gpt-image-2");
    form.append(
      "prompt",
      "Remove the entire background behind the person or people and replace it with pure clean transparency, keeping every person's exact face, skin tone, hair, expression, pose, proportions, and clothing 100% identical with crisp natural edges and zero added text or borders."
    );
    form.append("background", "transparent");
    form.append("output_format", "png");
    form.append("n", "1");

    const res = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(45000),
    });

    if (!res.ok) return null;
    const json = await res.json().catch(() => ({}));
    const first = json?.data?.[0];
    if (first?.b64_json) {
      return Buffer.from(first.b64_json, "base64");
    }
    if (first?.url) {
      const dl = await fetch(first.url, { signal: AbortSignal.timeout(15000) });
      if (dl.ok) return Buffer.from(await dl.arrayBuffer());
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Merges an uploaded person/group photo seamlessly onto our `#FFFFFF` poster canvas:
 * 1. Already transparent -> trims dead top/side air while keeping bottom edge anchored.
 * 2. Uniform/studio backdrop (e.g. light grey `#EFEFF2`, off-white, solid wall) -> edge-aware
 *    outer-border BFS flood-fill + hair-edge feathering + halo whitening (zero box outline,
 *    while preserving faces, eyes, white shirts, and clothing 100%).
 * 3. Busy/complex non-uniform backdrop -> uses AI cutout when API key is configured, or
 *    applies a subtle outer edge fade into `#FFFFFF` as a clean visual fallback.
 */
export async function cleanPersonPhotoBuffer(
  buf: Buffer,
  mimeType: DetectedImageInfo["mimeType"],
  apiKey?: string
): Promise<CleanedImageAsset> {
  const info = detectImageBufferInfo(buf);
  const fallback: CleanedImageAsset = {
    buffer: buf,
    mimeType,
    width: info?.width || 512,
    height: info?.height || 512,
    backgroundRemoved: false,
  };

  if (mimeType === "image/svg+xml" || mimeType === "image/gif" || mimeType === "image/webp") {
    return fallback;
  }

  let decoded = decodeRgbaBuffer(buf, mimeType, 1400);
  if (!decoded) return fallback;

  try {
    let { data, width: w, height: h } = decoded;
    // Sample 4px inset from top + upper-70% of left & right edges (avoids 1-3px screenshot borders & rounded corners)
    const pInset = w > 40 && h > 40 ? 4 : 0;
    const upperSideLimit = Math.max(pInset + 10, Math.floor(h * 0.72));
    let totalBorder = 0;
    let transparentBorder = 0;
    const borderSamples: Array<[number, number, number]> = [];

    const checkBorder = (x: number, y: number) => {
      const idx = (y * w + x) * 4;
      totalBorder++;
      if (data[idx + 3] < 25) {
        transparentBorder++;
      } else {
        borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    };

    for (let x = pInset; x < w - pInset; x++) {
      checkBorder(x, pInset);
      if (h > pInset + 2) checkBorder(x, pInset + 1);
    }
    for (let y = pInset + 2; y < upperSideLimit; y++) {
      checkBorder(pInset, y);
      if (w > pInset + 2) checkBorder(w - 1 - pInset, y);
    }

    if (totalBorder > 0 && transparentBorder / totalBorder >= 0.45) {
      return finishPersonCutout(data, w, h, 0);
    }

    let dominant = findDominantColor(borderSamples);

    if (dominant.matchRatio < 0.6 && apiKey) {
      const sourcePng = cropAndEncodePng(data, w, h, {
        padTop: 0,
        padSides: 0,
        padBottom: 0,
      }).buffer;
      const aiPng = await isolateComplexPhotoWithAi(sourcePng, apiKey);
      if (aiPng) {
        const aiDecoded = decodeRgbaBuffer(aiPng, "image/png", 1400);
        if (aiDecoded) {
          decoded = aiDecoded;
          data = aiDecoded.data;
          w = aiDecoded.width;
          h = aiDecoded.height;
          const aiUpper = Math.max(10, Math.floor(h * 0.72));
          let aiTrans = 0;
          let aiTotal = 0;
          const aiSamples: Array<[number, number, number]> = [];
          for (let x = 0; x < w; x++) {
            const a = data[x * 4 + 3];
            aiTotal++;
            if (a < 25) aiTrans++;
            else aiSamples.push([data[x * 4], data[x * 4 + 1], data[x * 4 + 2]]);
          }
          for (let y = 1; y < aiUpper; y++) {
            for (const bx of [0, w - 1]) {
              const idx = (y * w + bx) * 4;
              aiTotal++;
              if (data[idx + 3] < 25) aiTrans++;
              else aiSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
            }
          }
          if (aiTotal > 0 && aiTrans / aiTotal >= 0.45) {
            return finishPersonCutout(data, w, h, 0);
          }
          dominant = findDominantColor(aiSamples);
        }
      }
    }

    if (dominant.matchRatio >= 0.58) {
      const { r: bgR, g: bgG, b: bgB } = dominant;
      const bgLum = luminance(bgR, bgG, bgB);
      const bgMask = new Uint8Array(w * h);
      const queue = new Int32Array(w * h);
      const floodBackground = (protectedPixels: Uint8Array | null) => {
        bgMask.fill(0);
        let qHead = 0;
        let qTail = 0;

        const trySeed = (x: number, y: number) => {
          const pos = y * w + x;
          if (bgMask[pos] || protectedPixels?.[pos]) return;
          const idx = pos * 4;
          if (rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) <= 24) {
            bgMask[pos] = 1;
            queue[qTail++] = pos;
          }
        };

        for (let x = pInset; x < w - pInset; x++) trySeed(x, pInset);
        for (let y = pInset + 1; y < upperSideLimit; y++) {
          trySeed(pInset, y);
          if (w - 1 - pInset > pInset) trySeed(w - 1 - pInset, y);
        }

        // Clear thin 0..pInset screenshot frame edges and tiny top rounded-corner notches
        if (pInset > 0) {
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              if (x < pInset || x >= w - pInset || y < pInset) {
                bgMask[y * w + x] = 1;
              }
            }
          }
          const cornerSize = Math.min(18, Math.floor(Math.min(w, h) * 0.04));
          for (let y = 0; y < cornerSize; y++) {
            for (let x = 0; x < cornerSize - y; x++) {
              bgMask[y * w + x] = 1;
              bgMask[y * w + (w - 1 - x)] = 1;
            }
          }
        }

        while (qHead < qTail) {
          const pos = queue[qHead++];
          const cx = pos % w;
          const cy = (pos - cx) / w;
          const pIdx = pos * 4;
          const curR = data[pIdx];
          const curG = data[pIdx + 1];
          const curB = data[pIdx + 2];

          const neighbors = [
            cx > 0 ? pos - 1 : -1,
            cx + 1 < w ? pos + 1 : -1,
            cy > 0 ? pos - w : -1,
            cy + 1 < h ? pos + w : -1,
          ];
          for (const nPos of neighbors) {
            if (nPos < 0 || bgMask[nPos] || protectedPixels?.[nPos]) continue;
            const nIdx = nPos * 4;
            const nr = data[nIdx];
            const ng = data[nIdx + 1];
            const nb = data[nIdx + 2];
            // White-clothing guard: if studio wall is light-grey (< 246), never flood into brighter white shirts/sweaters
            if (bgLum < 245 && luminance(nr, ng, nb) > bgLum + 7) continue;
            const globalD = rgbDist(nr, ng, nb, bgR, bgG, bgB);
            if (globalD > 24) continue;
            const stepD = rgbDist(nr, ng, nb, curR, curG, curB);
            if (globalD <= 13 || stepD <= 13) {
              bgMask[nPos] = 1;
              queue[qTail++] = nPos;
            }
          }
        }
      };

      floodBackground(null);
      const paleClothes = findRemovedPaleClothes(
        data,
        w,
        h,
        bgMask,
        dominant,
        pInset,
        upperSideLimit
      );
      if (paleClothes) floodBackground(paleClothes);

      // Bottom edge: clear a leftover screenshot frame line or rounded corner, but only where there is
      // background right above it, so a person standing there never loses a slice of their clothes
      if (pInset > 0) {
        const cornerSize = Math.min(18, Math.floor(Math.min(w, h) * 0.04));
        for (let x = 0; x < w; x++) {
          const fromSide = Math.min(x, w - 1 - x);
          const depth = Math.max(pInset + 3, cornerSize - fromSide);
          const probeX = Math.min(w - 1 - pInset, Math.max(pInset, x));
          const probeY = h - 1 - depth;
          if (probeY <= pInset || !bgMask[probeY * w + probeX]) continue;
          for (let y = probeY; y < h; y++) bgMask[y * w + x] = 1;
        }
      }

      // Soft 1-2px boundary feathering around hair/shoulders (interiors untouched)
      const boundaryBand = new Uint8Array(w * h);
      for (let pos = 0; pos < w * h; pos++) {
        if (!bgMask[pos]) continue;
        const cx = pos % w;
        const cy = (pos - cx) / w;
        const adj = [
          cx > 0 ? pos - 1 : -1,
          cx + 1 < w ? pos + 1 : -1,
          cy > 0 ? pos - w : -1,
          cy + 1 < h ? pos + w : -1,
        ];
        for (const aPos of adj) {
          if (aPos >= 0 && !bgMask[aPos]) {
            boundaryBand[aPos] = 1;
          }
        }
      }

      for (let pos = 0; pos < w * h; pos++) {
        const idx = pos * 4;
        if (bgMask[pos]) {
          data[idx + 3] = 0;
          continue;
        }
        if (boundaryBand[pos]) {
          const d = rgbDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB);
          if (d < 46) {
            const alphaRatio = Math.max(0.18, Math.min(1, (d - 16) / (46 - 16)));
            data[idx + 3] = clampByte(data[idx + 3] * alphaRatio);
            if (alphaRatio < 0.85) {
              const lift = (1 - alphaRatio) * 0.45;
              data[idx] = clampByte(data[idx] + (255 - data[idx]) * lift);
              data[idx + 1] = clampByte(data[idx + 1] + (255 - data[idx + 1]) * lift);
              data[idx + 2] = clampByte(data[idx + 2] + (255 - data[idx + 2]) * lift);
            }
          }
        }
      }

      return finishPersonCutout(data, w, h, pInset);
    }

    // Complex non-uniform photo without AI cutout: feather outer 3.5% edges softly
    const edgeMargin = Math.max(10, Math.round(Math.min(w, h) * 0.035));
    for (let y = 0; y < h; y++) {
      const topFactor = y < edgeMargin ? y / edgeMargin : 1;
      for (let x = 0; x < w; x++) {
        const leftFactor = x < edgeMargin ? x / edgeMargin : 1;
        const rightFactor = w - 1 - x < edgeMargin ? (w - 1 - x) / edgeMargin : 1;
        const f = Math.min(topFactor, leftFactor, rightFactor);
        if (f < 1) {
          const idx = (y * w + x) * 4;
          data[idx + 3] = clampByte(data[idx + 3] * Math.pow(f, 0.85));
        }
      }
    }

    const outPng = new PNG({ width: w, height: h });
    outPng.data.set(data);
    return {
      buffer: PNG.sync.write(outPng),
      mimeType: "image/png",
      width: w,
      height: h,
      backgroundRemoved: false,
    };
  } catch {
    return fallback;
  }
}
