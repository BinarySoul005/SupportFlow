import { describe, expect, it } from 'vitest';
import {
  DEVICE_COOKIE_MAX_AGE_MS,
  createDeviceCookie,
  devicePasswordVersion,
  parseDeviceCookie,
} from '../../src/auth/device-cookie.js';

const SECRET = 'test-device-secret-0123456789abcdef';
const USER_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const PASSWORD_VERSION = devicePasswordVersion('fake:old-password', SECRET);

describe('device cookie', () => {
  it('round-trips a freshly issued cookie', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, PASSWORD_VERSION, SECRET, now);
    expect(created.maxAgeMs).toBe(DEVICE_COOKIE_MAX_AGE_MS);
    const parsed = parseDeviceCookie(created.value, SECRET, now);
    expect(parsed).toEqual({
      userId: USER_ID,
      deviceId: created.deviceId,
      issuedAt: now.getTime(),
      passwordVersion: PASSWORD_VERSION,
    });
  });

  it('rejects a tampered payload or signature', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, PASSWORD_VERSION, SECRET, now);
    const parts = created.value.split('.');
    const tamperedUser = [OTHER_USER_ID, parts[1], parts[2], parts[3], parts[4]].join('.');
    expect(parseDeviceCookie(tamperedUser, SECRET, now)).toBeNull();
    const tamperedVersion = [parts[0], parts[1], parts[2], 'other-version', parts[4]].join('.');
    expect(parseDeviceCookie(tamperedVersion, SECRET, now)).toBeNull();
    const signature = parts[4] ?? '';
    const flipped = `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
    const tamperedSignature = [parts[0], parts[1], parts[2], parts[3], flipped].join('.');
    expect(parseDeviceCookie(tamperedSignature, SECRET, now)).toBeNull();
  });

  it('rejects a cookie signed with another secret', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, PASSWORD_VERSION, SECRET, now);
    expect(parseDeviceCookie(created.value, 'another-device-secret-0123456789abcd', now)).toBeNull();
  });

  it('rejects expired, future-dated or malformed cookies', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const created = createDeviceCookie(USER_ID, PASSWORD_VERSION, SECRET, now);
    const expired = new Date(now.getTime() + DEVICE_COOKIE_MAX_AGE_MS + 1);
    expect(parseDeviceCookie(created.value, SECRET, expired)).toBeNull();
    const justAfter = new Date(now.getTime() + 59_000);
    expect(parseDeviceCookie(created.value, SECRET, justAfter)).not.toBeNull();
    expect(parseDeviceCookie(created.value, SECRET, new Date(now.getTime() - 61_000))).toBeNull();
    expect(parseDeviceCookie('garbage', SECRET, now)).toBeNull();
    expect(parseDeviceCookie('not-a-uuid.device.0.sig', SECRET, now)).toBeNull();
    expect(parseDeviceCookie(undefined, SECRET, now)).toBeNull();
  });

  it('derives a different password version for a different password hash', () => {
    expect(devicePasswordVersion('fake:new-password', SECRET)).not.toBe(PASSWORD_VERSION);
  });
});
