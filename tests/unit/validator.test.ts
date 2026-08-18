import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import { validateLayout, validatePixels } from '@/lib/validator/validator';
import type { PatchTransaction } from '@/lib/vast/patch';
import type { LayoutSnapshot } from '@/lib/snapshot/dom-snapshot';

// ── Fixtures ──────────────────────────────────────────────────

function transaction(overrides: Partial<PatchTransaction> = {}): PatchTransaction {
  return {
    id: 'tx-1',
    operations: [
      { type: 'set-style-property', nodeId: 'v1', property: 'color', value: 'red', source: 'inline' },
    ],
    preconditions: [],
    allowedImpactNodes: ['v1'],
    protectedNodes: ['v2', 'v3'],
    inverseOperations: [],
    validationProfile: 'appearance',
    description: 'test',
    source: 'user',
    ...overrides,
  };
}

function layout(vastId: string, x: number, y: number, width: number, height: number): LayoutSnapshot {
  const box = { x, y, width, height };
  return {
    vastId,
    viewport: 'desktop',
    boundingBox: box,
    paddingBox: box,
    borderBox: box,
    marginBox: box,
    stackingContext: false,
    formattingContext: 'block',
  };
}

const inflate = (d: Uint8Array) => new Uint8Array(zlib.inflateSync(d));

// Minimal PNG encoder for validator screenshots (same layout as pixel-diff test).
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}
function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function solidPng(size: number, r: number, g: number, b: number): ArrayBuffer {
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  const buf = encodePng(size, size, rgba);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

// ── Layout validation ─────────────────────────────────────────

describe('validateLayout', () => {
  it('flags new overlaps involving protected nodes', () => {
    const pre = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 200, 0, 100, 100)],
    ]);
    const post = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 50, 0, 100, 100)], // now overlaps v1
    ]);
    const result = validateLayout(pre, post, transaction());
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.type === 'layout' && /overlap/i.test(e.message))).toBe(true);
  });

  it('flags protected node shifts beyond 2px', () => {
    const pre = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 200, 0, 100, 100)],
    ]);
    const post = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 204, 0, 100, 100)], // shifted 4px
    ]);
    const result = validateLayout(pre, post, transaction());
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /shifted/i.test(e.message))).toBe(true);
  });

  it('passes clean layouts', () => {
    const pre = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 200, 0, 100, 100)],
    ]);
    const post = new Map([
      ['v1', layout('v1', 0, 0, 100, 100)],
      ['v2', layout('v2', 200, 1, 100, 100)], // 1px shift — within tolerance
    ]);
    expect(validateLayout(pre, post, transaction()).valid).toBe(true);
  });
});

// ── Pixel validation ──────────────────────────────────────────

describe('validatePixels', () => {
  it('passes identical screenshots and reports stats', () => {
    const shot = solidPng(16, 10, 20, 30);
    const result = validatePixels(shot, shot.slice(0), transaction(), { inflate });
    expect(result.valid).toBe(true);
    expect(result.stats?.changedPixels).toBe(0);
    expect(result.stats?.checkedPixels).toBe(16 * 16);
  });

  it('fails when the change ratio exceeds the threshold', () => {
    const pre = solidPng(16, 10, 20, 30);
    const post = solidPng(16, 200, 20, 30);
    const result = validatePixels(pre, post, transaction(), { inflate });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.type === 'pixel')).toBe(true);
  });

  it('fails closed on unreadable screenshots', () => {
    const garbage = new Uint8Array([1, 2, 3]).buffer as ArrayBuffer;
    const result = validatePixels(garbage, garbage.slice(0), transaction(), { inflate });
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.message).toContain('PNG');
  });

  it('reports valid without screenshot evidence', () => {
    const result = validatePixels(undefined, undefined, transaction());
    expect(result.valid).toBe(true);
    expect(result.stats).toBeUndefined();
  });
});
