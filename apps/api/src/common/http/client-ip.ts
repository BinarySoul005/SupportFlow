import type { IncomingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';

export const TRUSTED_PROXIES = Symbol('TRUSTED_PROXIES');

const MAX_FORWARDED_ENTRIES = 20;

export function normalizeIp(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return trimmed;
}

export function parseIpList(raw: string): ReadonlySet<string> {
  const items = raw
    .split(',')
    .map((item) => normalizeIp(item))
    .filter((item) => isIP(item) !== 0);
  return new Set(items);
}

export function resolveClientIp(
  peerAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxies: ReadonlySet<string>,
): string {
  const peer = peerAddress === undefined ? '' : normalizeIp(peerAddress);
  if (isIP(peer) === 0) return 'unknown';
  if (!trustedProxies.has(peer)) return peer;

  const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : (forwardedFor ?? '');
  const entries = header
    .split(',')
    .map((entry) => normalizeIp(entry))
    .filter((entry) => isIP(entry) !== 0)
    .slice(-MAX_FORWARDED_ENTRIES);
  const rightmost = entries.at(-1);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const candidate = entries[index];
    if (candidate !== undefined && !trustedProxies.has(candidate)) return candidate;
  }
  return rightmost ?? peer;
}

export interface ClientIpRequest {
  socket: { remoteAddress?: string | undefined };
  headers: IncomingHttpHeaders;
}

export function clientIpFor(
  request: ClientIpRequest,
  trustedProxies: ReadonlySet<string>,
): string {
  return resolveClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for'], trustedProxies);
}
