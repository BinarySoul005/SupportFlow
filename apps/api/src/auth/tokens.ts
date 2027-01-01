import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_TOKEN_BYTES = 32;

export function randomToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function deriveCsrfToken(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('supportflow-csrf-v1').digest('base64url');
}

export function hashesEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
