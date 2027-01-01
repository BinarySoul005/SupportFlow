import { describe, expect, it } from 'vitest';
import {
  parseIpList,
  resolveClientIp,
} from '../../src/common/http/client-ip.js';

describe('resolveClientIp', () => {
  it('ignores X-Forwarded-For from an untrusted peer', () => {
    const trusted = parseIpList('127.0.0.1,::1');
    expect(resolveClientIp('198.51.100.20', '203.0.113.7', trusted)).toBe('198.51.100.20');
  });

  it('uses X-Forwarded-For from a trusted peer', () => {
    const trusted = parseIpList('127.0.0.1,::1');
    expect(resolveClientIp('127.0.0.1', '203.0.113.7', trusted)).toBe('203.0.113.7');
    expect(resolveClientIp('::ffff:127.0.0.1', '203.0.113.7', trusted)).toBe('203.0.113.7');
  });

  it('walks the forwarded chain from right to left and skips trusted proxies', () => {
    const trusted = parseIpList('127.0.0.1,10.0.0.1,10.0.0.2');
    expect(
      resolveClientIp('127.0.0.1', '198.51.100.9, 203.0.113.50, 10.0.0.2, 10.0.0.1', trusted),
    ).toBe('203.0.113.50');
  });

  it('ignores spoofed left entries before the first untrusted hop from the right', () => {
    const trusted = parseIpList('127.0.0.1,10.0.0.1');
    expect(resolveClientIp('127.0.0.1', '1.1.1.1, 203.0.113.50, 10.0.0.1', trusted)).toBe(
      '203.0.113.50',
    );
  });

  it('skips invalid entries and falls back to the peer when all hops are trusted', () => {
    const trusted = parseIpList('127.0.0.1,10.0.0.1');
    expect(resolveClientIp('127.0.0.1', 'not-an-ip, 10.0.0.1', trusted)).toBe('10.0.0.1');
    expect(resolveClientIp('127.0.0.1', undefined, trusted)).toBe('127.0.0.1');
    expect(resolveClientIp(undefined, '203.0.113.7', trusted)).toBe('unknown');
  });
});
