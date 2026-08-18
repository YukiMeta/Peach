import { describe, expect, it } from 'vitest';
import {
  isPrivateIp,
  isIpLiteral,
  validateTargetUrl,
  parseIpv6,
} from '@/lib/server/safe-fetch';

describe('IPv4 classification', () => {
  const privateV4 = [
    '127.0.0.1',
    '127.255.255.255',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.255.255',
    '169.254.169.254', // cloud metadata
    '169.254.1.1',
    '100.64.0.1', // CGNAT
    '0.0.0.0',
    '192.0.2.1', // TEST-NET-1
    '198.51.100.7', // TEST-NET-2
    '203.0.113.9', // TEST-NET-3
    '224.0.0.1', // multicast
    '255.255.255.255',
  ];
  const publicV4 = [
    '1.1.1.1',
    '8.8.8.8',
    '23.192.228.80',
    '104.16.132.229',
    '223.5.5.5',
    '198.18.0.82', // fake-ip proxy range — deliberately allowed
  ];

  it('blocks private / loopback / metadata ranges', () => {
    for (const ip of privateV4) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('allows public and fake-ip ranges', () => {
    for (const ip of publicV4) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
});

describe('IPv6 classification', () => {
  it('blocks loopback, link-local, unique-local, documentation', () => {
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('::')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fd12:3456::1')).toBe(true);
    expect(isPrivateIp('2001:db8::1')).toBe(true);
    expect(isPrivateIp('ff02::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
  });

  it('allows public addresses', () => {
    expect(isPrivateIp('2606:4700::6810:84e5')).toBe(false);
    expect(isPrivateIp('2a00:1450:4001::1')).toBe(false);
  });

  it('parses compressed forms correctly', () => {
    expect(parseIpv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6('1::')).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseIpv6('1:2:3:4:5:6:7:8')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIpv6('::')).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseIpv6('2001:db8::1')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
  });
});

describe('validateTargetUrl', () => {
  it('accepts plain http/https URLs', () => {
    expect(validateTargetUrl('https://example.com/a?b=1').ok).toBe(true);
    expect(validateTargetUrl('http://example.com').ok).toBe(true);
  });

  it('rejects non-http schemes', () => {
    expect(validateTargetUrl('file:///etc/passwd').ok).toBe(false);
    expect(validateTargetUrl('ftp://example.com').ok).toBe(false);
    expect(validateTargetUrl('gopher://x').ok).toBe(false);
  });

  it('rejects URLs with embedded credentials', () => {
    expect(validateTargetUrl('https://user:pass@example.com/').ok).toBe(false);
  });

  it('rejects unparseable input', () => {
    expect(validateTargetUrl('not a url').ok).toBe(false);
    expect(validateTargetUrl('').ok).toBe(false);
  });
});

describe('isIpLiteral', () => {
  it('distinguishes IP literals from domains', () => {
    expect(isIpLiteral('127.0.0.1')).toBe(true);
    expect(isIpLiteral('::1')).toBe(true);
    expect(isIpLiteral('example.com')).toBe(false);
  });
});
