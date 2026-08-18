/**
 * Minimal MIME sniffing by magic bytes, for resources fetched by the export
 * service. Content-Type headers from arbitrary hosts are unreliable (many
 * serve `application/octet-stream` or `text/plain` for binary assets), and a
 * wrong MIME in a data: URI breaks rendering.
 */

export function sniffMime(buf: Buffer): string {
  const bytes = buf.subarray(0, 16);

  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii') === 'GIF87a') return 'image/gif';
  if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') return 'image/heic';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x00, 0x00, 0x01, 0x00]))) return 'image/x-icon';
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'wOFF') return 'font/woff';
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'wOF2') return 'font/woff2';
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  ) {
    return 'font/ttf';
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'OTTO') return 'font/otf';

  // SVG and CSS are text — detect by leading markup (after whitespace/BOM).
  const head = buf.subarray(0, 512).toString('utf8').replace(/^﻿/, '').trimStart();
  if (/^<\?xml[\s>]/i.test(head) || /^<svg[\s>]/i.test(head) || /^<!DOCTYPE\s+svg/i.test(head)) {
    return 'image/svg+xml';
  }
  if (/^\/\*|^\s*[.#@:a-z\[][^{}]*\{|^\s*@charset/i.test(head)) {
    return 'text/css';
  }

  return 'application/octet-stream';
}
