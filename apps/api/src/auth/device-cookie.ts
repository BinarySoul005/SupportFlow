import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const DEVICE_COOKIE_NAME = 'sf_device';
export const DEVICE_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_COOKIE_LENGTH = 512;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeviceCookie {
  userId: string;
  deviceId: string;
  issuedAt: number;
  passwordVersion: string;
}

function signature(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function devicePasswordVersion(passwordHash: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`supportflow-device-v1:${passwordHash}`)
    .digest('base64url');
}

export function createDeviceCookie(
  userId: string,
  passwordVersion: string,
  secret: string,
  now: Date,
): { value: string; deviceId: string; maxAgeMs: number } {
  const deviceId = randomBytes(16).toString('base64url');
  const issuedAt = now.getTime();
  const payload = `${userId}.${deviceId}.${String(issuedAt)}.${passwordVersion}`;
  const value = `${payload}.${signature(payload, secret)}`;
  return { value, deviceId, maxAgeMs: DEVICE_COOKIE_MAX_AGE_MS };
}

export function parseDeviceCookie(
  value: string | undefined,
  secret: string,
  now: Date,
): DeviceCookie | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_COOKIE_LENGTH) {
    return null;
  }
  const parts = value.split('.');
  if (parts.length !== 5) return null;
  const [userId, deviceId, issuedRaw, passwordVersion, providedSignature] = parts;
  if (
    userId === undefined ||
    deviceId === undefined ||
    issuedRaw === undefined ||
    passwordVersion === undefined ||
    providedSignature === undefined
  ) {
    return null;
  }
  if (
    !UUID_PATTERN.test(userId) ||
    deviceId.length === 0 ||
    passwordVersion.length === 0 ||
    passwordVersion.length > 128
  ) {
    return null;
  }
  const payload = `${userId}.${deviceId}.${issuedRaw}.${passwordVersion}`;
  const expectedSignature = signature(payload, secret);
  const a = Buffer.from(providedSignature, 'utf8');
  const b = Buffer.from(expectedSignature, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const issuedAt = Number(issuedRaw);
  if (!Number.isFinite(issuedAt)) return null;
  const age = now.getTime() - issuedAt;
  if (age > DEVICE_COOKIE_MAX_AGE_MS || age < -60_000) return null;
  return { userId, deviceId, issuedAt, passwordVersion };
}
