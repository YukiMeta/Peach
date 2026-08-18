import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import { decodePng, diffImages, PixelDiffError } from '@/lib/validator/pixel-diff';

// ── Minimal PNG encoder (8-bit RGBA, filter 0, non-interlaced) ──

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)])), 0);
  return Buffer.concat([head, Buffer.from(data), crc]);
}

/** Encode an RGBA pixel buffer as a PNG (data: 4 bytes/px, row-major). */
function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

function solidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return data;
}

const inflate = (d: Uint8Array) => new Uint8Array(zlib.inflateSync(d));

describe('decodePng', () => {
  it('round-trips an RGBA image', () => {
    const png = encodePng(4, 3, solidRgba(4, 3, 12, 34, 56, 255));
    const image = decodePng(new Uint8Array(png), inflate);
    expect(image.width).toBe(4);
    expect(image.height).toBe(3);
    expect(image.data[0]).toBe(12);
    expect(image.data[1]).toBe(34);
    expect(image.data[2]).toBe(56);
    expect(image.data[3]).toBe(255);
  });

  it('rejects non-PNG input', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), inflate)).toThrow(PixelDiffError);
  });
});

describe('diffImages', () => {
  it('finds identical images valid', () => {
    const a = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 10, 20, 30))), inflate);
    const b = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 10, 20, 30))), inflate);
    const diff = diffImages(a, b);
    expect(diff.valid).toBe(true);
    expect(diff.changedPixels).toBe(0);
  });

  it('flags changed pixels above the threshold', () => {
    const a = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 10, 20, 30))), inflate);
    const changed = solidRgba(8, 8, 255, 20, 30);
    const b = decodePng(new Uint8Array(encodePng(8, 8, changed)), inflate);
    const diff = diffImages(a, b);
    expect(diff.valid).toBe(false);
    expect(diff.changedRatio).toBe(1);
  });

  it('ignores small per-channel deltas', () => {
    const a = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 100, 100, 100))), inflate);
    const b = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 102, 101, 100))), inflate);
    const diff = diffImages(a, b, { maxChannelDelta: 16 });
    expect(diff.valid).toBe(true);
    expect(diff.changedPixels).toBe(0);
  });

  it('checks only protected regions when regions are given', () => {
    const pre = solidRgba(8, 8, 0, 0, 0);
    const post = solidRgba(8, 8, 0, 0, 0);
    // Change only the bottom-right quadrant (outside the protected region).
    for (let y = 4; y < 8; y++) {
      for (let x = 4; x < 8; x++) {
        const i = (y * 8 + x) * 4;
        post[i] = 255;
        post[i + 1] = 255;
        post[i + 2] = 255;
      }
    }
    const a = decodePng(new Uint8Array(encodePng(8, 8, pre)), inflate);
    const b = decodePng(new Uint8Array(encodePng(8, 8, post)), inflate);
    const regionDiff = diffImages(a, b, {
      regions: [{ x: 0, y: 0, width: 4, height: 8 }],
    });
    expect(regionDiff.valid).toBe(true);
    expect(regionDiff.changedPixels).toBe(0);

    const fullDiff = diffImages(a, b);
    expect(fullDiff.valid).toBe(false);
    expect(fullDiff.changedPixels).toBe(16);
  });

  it('fails on size mismatch', () => {
    const a = decodePng(new Uint8Array(encodePng(8, 8, solidRgba(8, 8, 1, 2, 3))), inflate);
    const b = decodePng(new Uint8Array(encodePng(4, 4, solidRgba(4, 4, 1, 2, 3))), inflate);
    expect(diffImages(a, b).sizeMismatch).toBe(true);
    expect(diffImages(a, b).valid).toBe(false);
  });
});
