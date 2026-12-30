import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { testDatabaseUrl } from '../helpers.js';

describe('loadEnv', () => {
  it('fails when DATABASE_URL is missing', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment/);
  });

  it('fails when DATABASE_URL is not a PostgreSQL URL', () => {
    expect(() => loadEnv({ DATABASE_URL: 'http://localhost:5432/supportflow' })).toThrow(
      /Invalid environment/,
    );
  });

  it('parses a valid environment', () => {
    const env = loadEnv({ DATABASE_URL: testDatabaseUrl, PORT: '4000' });
    expect(env.PORT).toBe(4000);
    expect(env.DATABASE_URL).toBe(testDatabaseUrl);
  });
});
