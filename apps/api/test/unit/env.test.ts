import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { TEST_DEVICE_SECRET, TEST_REDIS_URL, testDatabaseUrl } from '../helpers.js';

describe('loadEnv', () => {
  it('fails when DATABASE_URL is missing', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment/);
  });

  it('fails when DATABASE_URL is not a PostgreSQL URL', () => {
    expect(() => loadEnv({ DATABASE_URL: 'http://localhost:5432/supportflow' })).toThrow(
      /Invalid environment/,
    );
  });

  it('fails when REDIS_URL is missing or not a Redis URL', () => {
    expect(() =>
      loadEnv({ DATABASE_URL: testDatabaseUrl, DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET }),
    ).toThrow(/Invalid environment/);
    expect(() =>
      loadEnv({
        DATABASE_URL: testDatabaseUrl,
        REDIS_URL: 'http://localhost:6379',
        DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET,
      }),
    ).toThrow(/Invalid environment/);
  });

  it('fails when DEVICE_COOKIE_SECRET is missing or too short', () => {
    expect(() =>
      loadEnv({ DATABASE_URL: testDatabaseUrl, REDIS_URL: TEST_REDIS_URL }),
    ).toThrow(/Invalid environment/);
    expect(() =>
      loadEnv({
        DATABASE_URL: testDatabaseUrl,
        REDIS_URL: TEST_REDIS_URL,
        DEVICE_COOKIE_SECRET: 'short',
      }),
    ).toThrow(/Invalid environment/);
  });

  it('fails when TRUSTED_PROXY_IPS or ALLOWED_ORIGINS is invalid', () => {
    expect(() =>
      loadEnv({
        DATABASE_URL: testDatabaseUrl,
        REDIS_URL: TEST_REDIS_URL,
        DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET,
        TRUSTED_PROXY_IPS: 'not-an-ip',
      }),
    ).toThrow(/Invalid environment/);
    expect(() =>
      loadEnv({
        DATABASE_URL: testDatabaseUrl,
        REDIS_URL: TEST_REDIS_URL,
        DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET,
        ALLOWED_ORIGINS: 'http://localhost:8080/path',
      }),
    ).toThrow(/Invalid environment/);
  });

  it('parses a valid environment', () => {
    const env = loadEnv({
      DATABASE_URL: testDatabaseUrl,
      REDIS_URL: TEST_REDIS_URL,
      DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET,
      PORT: '4000',
    });
    expect(env.PORT).toBe(4000);
    expect(env.DATABASE_URL).toBe(testDatabaseUrl);
    expect(env.REDIS_URL).toBe(TEST_REDIS_URL);
    expect(env.SESSION_COOKIE_SECURE).toBe(true);
  });
});
