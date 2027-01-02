import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import type { QueryResultRow } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import type { CreateAppOptions } from '../src/bootstrap.js';
import type { PasswordHasher } from '../src/auth/password.js';
import { JsonLogger } from '../src/common/logging/logger.js';
import type { Env } from '../src/config/env.js';
import { envFor, TEST_ORIGIN, TEST_REDIS_URL, testDatabaseUrl } from './helpers.js';

export const silentLogger = new JsonLogger(() => {});

export const migratorUrl =
  process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sf_migrator:sf_migrator_dev@localhost:5432/supportflow';

export const TEST_PASSWORD = 'a-very-strong-password-123';

export class FakePasswordHasher implements PasswordHasher {
  verifyCalls = 0;
  delayMs = 0;

  hash(password: string): Promise<string> {
    return Promise.resolve(`fake:${password}`);
  }

  async verify(password: string, stored: string): Promise<boolean> {
    this.verifyCalls += 1;
    if (this.delayMs > 0) {
      await sleep(this.delayMs);
    }
    return stored === `fake:${password}`;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function queryDb<T extends QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const result = await client.query<T>(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

export async function truncateAuth(): Promise<void> {
  await queryDb('TRUNCATE TABLE sessions, auth_tokens, users CASCADE');
}

export async function truncateTenancy(): Promise<void> {
  await queryDb('TRUNCATE TABLE memberships, organizations, sessions, auth_tokens, users CASCADE');
}

export interface SeededOrganization {
  id: string;
  slug: string;
}

export async function seedOrganization(
  slug: string,
  name: string = 'Test Org',
): Promise<SeededOrganization> {
  const id = randomUUID();
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org_id', $1, true)", [id]);
    await client.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)', [
      id,
      name,
      slug,
    ]);
    await client.query('COMMIT');
    return { id, slug };
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

export async function seedMembership(
  organizationId: string,
  userId: string,
  role: 'owner' | 'admin' | 'agent' = 'agent',
  status: 'active' | 'suspended' = 'active',
): Promise<string> {
  const id = randomUUID();
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org_id', $1, true)", [organizationId]);
    await client.query(
      'INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1, $2, $3, $4, $5)',
      [id, organizationId, userId, role, status],
    );
    await client.query('COMMIT');
    return id;
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

export async function queryTenant<T extends QueryResultRow>(
  organizationId: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org_id', $1, true)", [organizationId]);
    const result = await client.query<T>(sql, params);
    await client.query('COMMIT');
    return result.rows;
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

export async function clearRateLimits(): Promise<void> {
  const redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
  try {
    const keys = await redis.keys('sf:rl:*');
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  } finally {
    redis.disconnect();
  }
}

export async function seedUser(
  email: string,
  password: string = TEST_PASSWORD,
  options: { name?: string; verified?: boolean; disabled?: boolean } = {},
): Promise<string> {
  const verifiedAt = options.verified === false ? null : new Date();
  const disabledAt = options.disabled === true ? new Date() : null;
  const rows = await queryDb<{ id: string }>(
    `INSERT INTO users (id, email, password_hash, name, email_verified_at, disabled_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)
     RETURNING id`,
    [email, `fake:${password}`, options.name ?? 'Test User', verifiedAt, disabledAt],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('Failed to seed user');
  return id;
}

export async function createTestApp(
  overrides: Partial<Record<keyof Env, string | number | boolean>> = {},
  options: CreateAppOptions = {},
  logger: JsonLogger = silentLogger,
): Promise<INestApplication<Server>> {
  const env = envFor(testDatabaseUrl, {
    ARGON2_MEMORY_COST: 8192,
    ARGON2_TIME_COST: 1,
    ARGON2_PARALLELISM: 1,
    ...overrides,
  });
  const app = await createApp(env, logger, options);
  await app.init();
  return app;
}

export function api(app: INestApplication<Server>) {
  return {
    post: (path: string) => request(app.getHttpServer()).post(path).set('Origin', TEST_ORIGIN),
    patch: (path: string) => request(app.getHttpServer()).patch(path).set('Origin', TEST_ORIGIN),
    get: (path: string) => request(app.getHttpServer()).get(path),
  };
}

export function loginRequest(app: INestApplication<Server>, email: string, password: string) {
  return api(app).post('/api/v1/auth/login').send({ email, password });
}

export function responseCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie'];
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string');
  }
  return typeof raw === 'string' ? [raw] : [];
}

export function cookiePair(
  res: { headers: Record<string, unknown> },
  name: string,
): string | undefined {
  const cookie = responseCookies(res).find((value) => value.startsWith(`${name}=`));
  if (cookie === undefined) return undefined;
  const pair = cookie.split(';')[0];
  return pair;
}

export function cookieValue(
  res: { headers: Record<string, unknown> },
  name: string,
): string | undefined {
  const pair = cookiePair(res, name);
  if (pair === undefined) return undefined;
  return pair.slice(name.length + 1);
}

export function cookieHeader(pair: string): { Cookie: string } {
  return { Cookie: pair };
}

export async function getClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Expected a TCP address'));
        return;
      }
      const port = address.port;
      server.close(() => {
        resolve(port);
      });
    });
  });
}
