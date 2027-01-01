import { describe, expect, it } from 'vitest';
import {
  DEVICE_COOKIE_MAX_AGE_MS,
  createDeviceCookie,
  parseDeviceCookie,
} from '../../src/auth/device-cookie.js';

const SECRET = 'test-device-secret-0123456789abcdef';
const USER_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('device cookie', () => {
  it('round-trips a freshly issued cookie', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, SECRET, now);
    expect(created.maxAgeMs).toBe(DEVICE_COOKIE_MAX_AGE_MS);
    const parsed = parseDeviceCookie(created.value, SECRET, now);
    expect(parsed).toEqual({ userId: USER_ID, deviceId: created.deviceId, issuedAt: now.getTime() });
  });

  it('rejects a tampered payload or signature', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, SECRET, now);
    const parts = created.value.split('.');
    const tamperedUser = [OTHER_USER_ID, parts[1], parts[2], parts[3]].join('.');
    expect(parseDeviceCookie(tamperedUser, SECRET, now)).toBeNull();
    const signature = parts[3] ?? '';
    const flipped = `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
    const tamperedSignature = [parts[0], parts[1], parts[2], flipped].join('.');
    expect(parseDeviceCookie(tamperedSignature, SECRET, now)).toBeNull();
  });

  it('rejects a cookie signed with another secret', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, SECRET, now);
    expect(parseDeviceCookie(created.value, 'another-device-secret-0123456789abcd', now)).toBeNull();
  });

  it('rejects expired, future-dated or malformed cookies', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, SECRET, now);
    const expired = new Date(now.getTime() + DEVICE_COOKIE_MAX_AGE_MS + 1);
    expect(parseDeviceCookie(created.value, SECRET, expired)).toBeNull();
    const justAfter = new Date(now.getTime() + 59_000);
    expect(parseDeviceCookie(created.value, SECRET, justAfter)).not.toBeNull();
    expect(parseDeviceCookie(created.value, SECRET, new Date(now.getTime() - 61_000))).toBeNull();
    expect(parseDeviceCookie('garbage', SECRET, now)).toBeNull();
    expect(parseDeviceCookie('not-a-uuid.device.0.sig', SECRET, now)).toBeNull();
    expect(parseDeviceCookie(undefined, SECRET, now)).toBeNull();
  });
});
