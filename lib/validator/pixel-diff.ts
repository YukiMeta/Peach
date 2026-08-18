/**
 * Peach Pixel Diff — real screenshot comparison for patch validation.
 *
 * Decodes PNG screenshots (the format every capture service emits) into
 * RGBA buffers and diffs them region-aware: pixels inside protected regions
 * must stay below a per-channel delta threshold, and the total changed-pixel
 * ratio is reported for the caller's validity decision.
 *
 * Isomorphic: the inflate step is injected (Node → zlib.inflateSync,
 * browser → DecompressionStream('deflate')). Non-interlaced PNGs only —
 * Chrome/Playwright/puppeteer screenshots are always non-interlaced; an
 * interlaced input fails explicitly instead of silently producing wrong
 * pixels.
 */

import type { Rect } from '../vast/types';

// ── PNG decode ────────────────────────────────────────────────

export type Inflate = (deflated: Uint8Array) => Uint8Array;

export interface DecodedImage {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  data: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const COLOR_TYPE_BPP: Record<number, number> = {
  0: 1, // grayscale
  2: 3, // RGB
  3: 1, // palette
  4: 2, // grayscale + alpha
  6: 4, // RGBA
};

export class PixelDiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PixelDiffError';
  }
}

/** PNG chunk layout: 4-byte length, 4-byte type, data, 4-byte CRC. */

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function parsePngChunks(bytes: Uint8Array): { width: number; height: number; colorType: number; bitDepth: number; idat: Uint8Array; palette: Uint8Array | null } {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new PixelDiffError('不是有效的 PNG 文件');
    }
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let idatLength = 0;

  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length; // 4 len + 4 type + data + 4 crc

    switch (type) {
      case 'IHDR':
        if (length < 13) throw new PixelDiffError('PNG 头损坏');
        width = readU32(data, 0);
        height = readU32(data, 4);
        bitDepth = data[8];
        colorType = data[9];
        interlace = data[12];
        break;
      case 'PLTE':
        palette = data;
        break;
      case 'IDAT':
        idatParts.push(data);
        idatLength += data.length;
        break;
      case 'IEND':
        break;
      default:
        break;
    }
  }

  if (!width || !height) throw new PixelDiffError('PNG 缺少尺寸信息');
  if (interlace !== 0) {
    throw new PixelDiffError('不支持交错（Adam7）PNG，请使用标准截图输出');
  }

  const idat = new Uint8Array(idatLength);
  let cursor = 0;
  for (const part of idatParts) {
    idat.set(part, cursor);
    cursor += part.length;
  }

  return { width, height, colorType, bitDepth, idat, palette };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Undo PNG scanline filters (0-4) in place. */
function unfilter(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(raw.length);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];

    for (let x = 0; x < stride; x++) {
      const rawValue = raw[rowStart + 1 + x];
      const leftIdx = y * stride + (x - bpp);
      const upIdx = (y - 1) * stride + x;
      const upLeftIdx = (y - 1) * stride + (x - bpp);

      const a = x >= bpp ? out[leftIdx] : 0;
      const b = y > 0 ? out[upIdx] : 0;
      const c = x >= bpp && y > 0 ? out[upLeftIdx] : 0;

      let value: number;
      switch (filter) {
        case 0: value = rawValue; break;
        case 1: value = rawValue + a; break;
        case 2: value = rawValue + b; break;
        case 3: value = rawValue + ((a + b) >> 1); break;
        case 4: value = rawValue + paeth(a, b, c); break;
        default: throw new PixelDiffError(`未知的 PNG 滤波类型 ${filter}`);
      }
      out[y * stride + x] = value & 0xff;
    }
  }
  return out;
}

/**
 * Decode a PNG byte buffer into RGBA pixels.
 * `inflate` is environment-provided (node:zlib or DecompressionStream).
 */
export function decodePng(bytes: Uint8Array, inflate: Inflate): DecodedImage {
  const { width, height, colorType, bitDepth, idat, palette } = parsePngChunks(bytes);
  const bppByType = COLOR_TYPE_BPP[colorType];
  if (bppByType === undefined) throw new PixelDiffError(`不支持的 PNG 颜色类型 ${colorType}`);
  if (bitDepth !== 8) throw new PixelDiffError(`不支持的位深 ${bitDepth}（仅支持 8 位）`);

  const inflated = inflate(idat);
  const scanlineBpp = bppByType;
  const raw = unfilter(inflated, width, height, scanlineBpp);

  const rgba = new Uint8Array(width * height * 4);
  const px = width * height;

  for (let i = 0; i < px; i++) {
    const src = i * scanlineBpp;
    const dst = i * 4;
    switch (colorType) {
      case 0: { // grayscale
        const g = raw[src];
        rgba[dst] = g; rgba[dst + 1] = g; rgba[dst + 2] = g; rgba[dst + 3] = 255;
        break;
      }
      case 2: // RGB
        rgba[dst] = raw[src];
        rgba[dst + 1] = raw[src + 1];
        rgba[dst + 2] = raw[src + 2];
        rgba[dst + 3] = 255;
        break;
      case 3: { // palette
        if (!palette) throw new PixelDiffError('调色板 PNG 缺少 PLTE 块');
        const idx = raw[src] * 3;
        rgba[dst] = palette[idx];
        rgba[dst + 1] = palette[idx + 1];
        rgba[dst + 2] = palette[idx + 2];
        rgba[dst + 3] = 255;
        break;
      }
      case 4: { // grayscale + alpha
        const g = raw[src];
        rgba[dst] = g; rgba[dst + 1] = g; rgba[dst + 2] = g;
        rgba[dst + 3] = raw[src + 1];
        break;
      }
      case 6: // RGBA
        rgba[dst] = raw[src];
        rgba[dst + 1] = raw[src + 1];
        rgba[dst + 2] = raw[src + 2];
        rgba[dst + 3] = raw[src + 3];
        break;
    }
  }

  return { width, height, data: rgba };
}

// ── Diff ──────────────────────────────────────────────────────

export interface PixelDiffOptions {
  /** Pixels outside this region list are ignored (protected-region mode). */
  regions?: Rect[];
  /** Max per-channel delta a pixel may have without counting as changed. */
  maxChannelDelta?: number;
  /** Validity threshold: changed / checked must stay below this. */
  thresholdRatio?: number;
}

export interface PixelDiffResult {
  valid: boolean;
  checkedPixels: number;
  changedPixels: number;
  changedRatio: number;
  /** Sizes differed — an automatic failure regardless of thresholds. */
  sizeMismatch: boolean;
}

/**
 * Compare two decoded screenshots. When `regions` are provided, only pixels
 * inside those rectangles are checked (protected regions); otherwise the
 * whole image is compared.
 */
export function diffImages(
  pre: DecodedImage,
  post: DecodedImage,
  options: PixelDiffOptions = {},
): PixelDiffResult {
  const maxChannelDelta = options.maxChannelDelta ?? 16;
  const thresholdRatio = options.thresholdRatio ?? 0.01;

  if (pre.width !== post.width || pre.height !== post.height) {
    return {
      valid: false,
      checkedPixels: 0,
      changedPixels: 0,
      changedRatio: 1,
      sizeMismatch: true,
    };
  }

  const regionMask = options.regions ? buildRegionMask(options.regions, pre.width, pre.height) : null;

  let checkedPixels = 0;
  let changedPixels = 0;
  const px = pre.width * pre.height;

  for (let i = 0; i < px; i++) {
    if (regionMask && !regionMask[i]) continue;
    checkedPixels++;

    const o = i * 4;
    const dr = Math.abs(pre.data[o] - post.data[o]);
    const dg = Math.abs(pre.data[o + 1] - post.data[o + 1]);
    const db = Math.abs(pre.data[o + 2] - post.data[o + 2]);
    const da = Math.abs(pre.data[o + 3] - post.data[o + 3]);
    if (dr > maxChannelDelta || dg > maxChannelDelta || db > maxChannelDelta || da > maxChannelDelta) {
      changedPixels++;
    }
  }

  const changedRatio = checkedPixels > 0 ? changedPixels / checkedPixels : 0;
  return {
    valid: changedRatio <= thresholdRatio,
    checkedPixels,
    changedPixels,
    changedRatio,
    sizeMismatch: false,
  };
}

function buildRegionMask(regions: Rect[], width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const region of regions) {
    const x0 = Math.max(0, Math.floor(region.x));
    const y0 = Math.max(0, Math.floor(region.y));
    const x1 = Math.min(width, Math.ceil(region.x + region.width));
    const y1 = Math.min(height, Math.ceil(region.y + region.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        mask[y * width + x] = 1;
      }
    }
  }
  return mask;
}
