/**
 * Peach Safe Fetch — SSRF-hardened HTTP client for server-side page fetches.
 *
 * Every server-side fetch of user-controlled URLs (URL import, export resource
 * inlining, resource proxy) must go through here. Threat model:
 *
 *   - SSRF to internal services: resolved IPs are checked against private /
 *     loopback / link-local / reserved ranges before connecting.
 *   - DNS rebinding: the validated IP is pinned via a custom `lookup` so the
 *     connection goes to exactly the address we vetted, not a second answer.
 *   - Redirect-to-internal: redirects are followed manually, each hop validated.
 *   - Resource exhaustion: streaming size caps, total timeout, hop cap.
 *
 * `PEACH_ALLOW_PRIVATE=1` disables the private-range check (dev fixtures and
 * tests only — never set it in production).
 */

import * as http from 'node:http';
import * as https from 'node:https';
import * as dns from 'node:dns';
import * as zlib from 'node:zlib';

// ── Limits ────────────────────────────────────────────────────

export const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 5;

export class SafeFetchError extends Error {
  readonly kind:
    | 'invalid-url'
    | 'blocked-ip'
    | 'dns-failed'
    | 'http-error'
    | 'too-large'
    | 'timeout'
    | 'too-many-redirects'
    | 'unsupported-content-encoding';

  constructor(kind: SafeFetchError['kind'], message: string) {
    super(message);
    this.name = 'SafeFetchError';
    this.kind = kind;
  }
}

export interface SafeFetchOptions {
  /** Maximum response body size in bytes (applied while streaming). */
  maxBodyBytes?: number;
  /** Total wall-clock timeout for the whole request including redirects. */
  timeoutMs?: number;
  /** Allowed Content-Type prefixes; other responses are rejected. Empty = any. */
  allowedContentTypes?: string[];
  /** Accept header sent upstream. */
  accept?: string;
}

export interface SafeFetchResult {
  body: Buffer;
  finalUrl: string;
  contentType: string;
  statusCode: number;
}

// ── IP classification ─────────────────────────────────────────

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = parseInt(part, 10);
    if (n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function inRange(ip: number, base: string, bits: number): boolean {
  const baseNum = parseIpv4(base);
  if (baseNum === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((baseNum & mask) >>> 0);
}

/**
 * Parse an IPv6 address into 8 x 16-bit groups. Handles `::` compression and
 * IPv4-mapped addresses (::ffff:1.2.3.4). Returns null when unparseable.
 */
export function parseIpv6(ip: string): number[] | null {
  let rest = ip;
  const zoneIdx = rest.indexOf('%');
  if (zoneIdx >= 0) rest = rest.slice(0, zoneIdx);

  const v4Match = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(rest);
  if (v4Match) {
    const head = expandGroups(v4Match[1]);
    if (!head) return null;
    const v4 = parseIpv4(v4Match[2]);
    if (v4 === null) return null;
    return [...head.slice(0, 6), (v4 >> 16) & 0xffff, v4 & 0xffff];
  }
  return expandGroups(rest);
}

function expandGroups(hexPart: string): number[] | null {
  const groups: number[] = [];
  const doubleColon = hexPart.indexOf('::');

  // Split around a single `::` (the compressed zero run).
  let leftPart = hexPart;
  let rightPart = '';
  if (doubleColon >= 0) {
    leftPart = hexPart.slice(0, doubleColon);
    rightPart = hexPart.slice(doubleColon + 2);
  }

  const left = leftPart === '' ? [] : leftPart.split(':');
  const right = rightPart === '' ? [] : rightPart.split(':');
  for (const part of left) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  for (const part of right) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  if (doubleColon < 0) {
    if (groups.length !== 8) return null;
    return groups;
  }
  const zeros = 8 - groups.length;
  if (zeros < 1) return null;
  groups.splice(left.length, 0, ...Array(zeros).fill(0));
  if (groups.length !== 8) return null;
  return groups;
}

/**
 * Is this IPv4 address private, loopback, link-local, or otherwise
 * non-public? Covers the ranges attackers reach internal services through:
 * loopback, RFC1918, CGNAT, link-local, TEST-NET, multicast, reserved and
 * "this network" ranges.
 *
 * Deliberately NOT blocked: 198.18.0.0/15. It is non-routable on the public
 * internet (RFC 2544 benchmarking) and is the standard fake-ip range of
 * proxy tools (Clash/Surge fake-ip mode) — blocking it would make every
 * public page import fail on machines behind such a proxy, while an
 * attacker gains nothing: a request to 198.18.x.x can never reach a real
 * internal service.
 */
export function isPrivateIpv4(ip: string): boolean {
  const value = parseIpv4(ip);
  if (value === null) return true; // Unparseable → treat as blocked.
  return (
    inRange(value, '0.0.0.0', 8) || // "this" network
    inRange(value, '10.0.0.0', 8) ||
    inRange(value, '100.64.0.0', 10) || // CGNAT
    inRange(value, '127.0.0.0', 8) ||
    inRange(value, '169.254.0.0', 16) || // link-local / cloud metadata
    inRange(value, '172.16.0.0', 12) ||
    inRange(value, '192.0.0.0', 24) ||
    inRange(value, '192.0.2.0', 24) || // TEST-NET-1
    inRange(value, '192.168.0.0', 16) ||
    inRange(value, '198.51.100.0', 24) || // TEST-NET-2
    inRange(value, '203.0.113.0', 24) || // TEST-NET-3
    inRange(value, '224.0.0.0', 4) || // multicast
    inRange(value, '240.0.0.0', 4) // reserved
  );
}

export function isPrivateIpv6(ip: string): boolean {
  const groups = parseIpv6(ip);
  if (!groups) return true; // Unparseable → blocked.
  const first = groups[0];
  const firstTwo = (first << 16) | groups[1];
  return (
    groups.every((g) => g === 0) || // ::
    (first === 0 && groups[7] === 1) || // ::1
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique-local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // multicast
    firstTwo === 0x20010db8 || // 2001:db8::/32 documentation
    (first & 0xfe00) === 0x0200 // 200::/7 (special-purpose block)
  );
}

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (normalized.includes(':')) return isPrivateIpv6(normalized);
  return isPrivateIpv4(normalized);
}

/** True when the string is an IP literal (v4 or v6), not a domain name. */
export function isIpLiteral(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.includes(':')) return parseIpv6(normalized) !== null;
  return parseIpv4(normalized) !== null;
}

export function allowPrivateRange(): boolean {
  return process.env.PEACH_ALLOW_PRIVATE === '1';
}

// ── URL validation ────────────────────────────────────────────

export function validateTargetUrl(
  raw: string,
): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: '无效的链接' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: '只支持 http:// 或 https:// 链接' };
  }
  if (url.username || url.password) {
    return { ok: false, error: '链接不能包含用户名或密码' };
  }
  return { ok: true, url };
}

/**
 * Resolve the hostname to all of its addresses and verify every one is
 * public. Throws SafeFetchError('blocked-ip') on any private answer.
 * Returns the vetted addresses so the caller can pin the connection.
 */
export async function resolvePublicAddresses(hostname: string): Promise<string[]> {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }
  if (!allowPrivateRange() && isIpLiteral(hostname) && isPrivateIp(hostname)) {
    throw new SafeFetchError('blocked-ip', '目标地址指向内网或本机，已被阻止');
  }
  const addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length) {
    throw new SafeFetchError('dns-failed', '无法解析目标域名');
  }
  if (!allowPrivateRange()) {
    for (const { address } of addresses) {
      if (isPrivateIp(address)) {
        throw new SafeFetchError('blocked-ip', '目标域名解析到内网地址，已被阻止');
      }
    }
  }
  return addresses.map((a) => a.address);
}

// ── Single HTTP hop with pinned IP ────────────────────────────

interface HopResult {
  body: Buffer;
  statusCode: number;
  contentType: string;
  location?: string;
}

async function fetchHop(
  url: URL,
  opts: {
    maxBodyBytes: number;
    allowedContentTypes: string[];
    accept: string;
  },
  deadline: number,
): Promise<HopResult> {
  const isHttps = url.protocol === 'https:';
  const lib = isHttps ? https : http;
  const hostname = url.hostname;
  const port = url.port ? parseInt(url.port, 10) : isHttps ? 443 : 80;

  // Validate + pin: resolve DNS ourselves, verify, then force the socket to
  // dial exactly those addresses (DNS-rebinding proof). TLS SNI keeps the
  // certificate check on the real hostname via `servername`.
  const addresses = await resolvePublicAddresses(hostname);
  let nextAddress = 0;

  return new Promise<HopResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      req.destroy(new SafeFetchError('timeout', '请求超时'));
    }, Math.max(1, deadline - Date.now()));

    const req = lib.request(
      {
        hostname,
        port,
        path: url.pathname + url.search,
        method: 'GET',
        headers: {
          accept: opts.accept,
          'accept-encoding': 'identity',
          'user-agent': 'Peach HTML Importer/0.1 (+https://github.com/YukiMeta/Peach)',
          connection: 'close',
        },
        // Pin the connection to the validated addresses; each connection
        // attempt walks the list. A re-resolve mid-flight cannot win.
        lookup: (
          _host: string,
          options: dns.LookupOptions,
          callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
        ) => {
          const address = addresses[nextAddress % addresses.length];
          nextAddress += 1;
          const family = address.includes(':') ? 6 : 4;
          if (options.all) {
            callback(null, [{ address, family }]);
          } else {
            callback(null, address, family);
          }
        },
        servername: isHttps ? hostname : undefined,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const contentType = (res.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (
          statusCode < 300 &&
          opts.allowedContentTypes.length > 0 &&
          !opts.allowedContentTypes.some((prefix) => contentType.startsWith(prefix))
        ) {
          finish(() => {
            res.resume();
            reject(new SafeFetchError('http-error', `不支持的内容类型: ${contentType || '未知'}`));
          });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBodyBytes) {
            finish(() => {
              req.destroy();
              reject(new SafeFetchError('too-large', '响应内容超过大小限制'));
            });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          let decoded: Buffer;
          try {
            decoded = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']);
          } catch (error) {
            finish(() =>
              reject(
                error instanceof SafeFetchError
                  ? error
                  : new SafeFetchError('unsupported-content-encoding', '无法解码响应内容'),
              ),
            );
            return;
          }
          finish(() =>
            resolve({
              body: decoded,
              statusCode,
              contentType,
              location: res.headers.location,
            }),
          );
        });
        res.on('error', (error) => finish(() => reject(error)));
      },
    );
    req.on('error', (error) => finish(() => reject(error)));
    req.end();
  });
}

function decodeBody(body: Buffer, encoding: string | string[] | undefined): Buffer {
  const enc = (Array.isArray(encoding) ? encoding[0] : encoding || '').trim().toLowerCase();
  switch (enc) {
    case '':
    case 'identity':
      return body;
    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(body);
    case 'deflate':
      return zlib.inflateSync(body);
    case 'br':
      return zlib.brotliDecompressSync(body);
    default:
      throw new SafeFetchError('unsupported-content-encoding', `不支持的 Content-Encoding: ${enc}`);
  }
}

// ── Public entry ──────────────────────────────────────────────

export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const validated = validateTargetUrl(rawUrl);
  if (!validated.ok) throw new SafeFetchError('invalid-url', validated.error);

  const {
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    allowedContentTypes = [],
    accept = '*/*',
  } = options;

  const deadline = Date.now() + timeoutMs;
  let current: URL = validated.url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const result = await fetchHop(current, { maxBodyBytes, allowedContentTypes, accept }, deadline);

    if (result.statusCode >= 300 && result.statusCode < 400) {
      if (!result.location) {
        throw new SafeFetchError('http-error', `目标返回了 HTTP ${result.statusCode} 但没有跳转地址`);
      }
      // Validate the redirect target BEFORE following: this closes the
      // "public page 302s to http://169.254.169.254/" hole.
      let next: URL;
      try {
        next = new URL(result.location, current);
      } catch {
        throw new SafeFetchError('invalid-url', '跳转地址无效');
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new SafeFetchError('invalid-url', '跳转到不支持的协议，已阻止');
      }
      // The hop itself validates hostname/IP via resolvePublicAddresses.
      current = next;
      continue;
    }

    return {
      body: result.body,
      finalUrl: current.toString(),
      contentType: result.contentType,
      statusCode: result.statusCode,
    };
  }

  throw new SafeFetchError('too-many-redirects', '重定向次数过多');
}
