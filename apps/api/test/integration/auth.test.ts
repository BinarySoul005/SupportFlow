import 'reflect-metadata';
import { Client } from 'pg';
import request from 'supertest';
import { describe, expect, it, beforeAll, beforeEach } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { envFor, testDatabaseUrl } from '../helpers.js';

const silentLogger = new JsonLogger(() => {});

const migratorUrl = process.env.MIGRATION_DATABASE_URL ?? 'postgresql://sf_migrator:sf_migrator_dev@localhost:5432/supportflow';

async function truncate(): Promise<void> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query('TRUNCATE TABLE auth_tokens, users CASCADE');
  } finally {
    await client.end();
  }
}

async function countUsers(email: string): Promise<number> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const res = await client.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM users WHERE lower(email) = lower($1)',
      [email],
    );
    return Number(res.rows[0]?.c ?? 0);
  } finally {
    await client.end();
  }
}

describe('auth register and verify', () => {
  beforeAll(async () => {
    await truncate();
  });
  beforeEach(async () => {
    await truncate();
    await clearMailpit();
  });

  it('returns 202 for a new email', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'New@Example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(res.status).toBe(202);
    } finally {
      await app.close();
    }
  });

  it('returns 202 for a known email and does not change password or name', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'known@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      // capture original hash
      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const before = await client.query<{ password_hash: string; name: string }>(
        "SELECT password_hash, name FROM users WHERE lower(email) = 'known@example.com'",
      );
      await client.end();

      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'KNOWN@example.com', password: 'different-password-456', name: 'Changed' });
      expect(res.status).toBe(202);

      const client2 = new Client({ connectionString: migratorUrl });
      await client2.connect();
      const after = await client2.query<{ password_hash: string; name: string }>(
        "SELECT password_hash, name FROM users WHERE lower(email) = 'known@example.com'",
      );
      await client2.end();
      expect(after.rows[0]?.password_hash).toBe(before.rows[0]?.password_hash);
      expect(after.rows[0]?.name).toBe('Ada');
    } finally {
      await app.close();
    }
  });

  it('returns 422 for a weak password', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'weak@example.com', password: 'password', name: 'Ada' });
      expect(res.status).toBe(422);
    } finally {
      await app.close();
    }
  });

  it('stores only the token hash', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'hash@example.com', password: 'a-very-strong-password-123', name: 'Ada' });

      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const res = await client.query<{ token_hash: string }>('SELECT token_hash FROM auth_tokens');
      await client.end();
      expect(res.rows.length).toBe(1);
      // token_hash should be a sha256 hex string
      expect(res.rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await app.close();
    }
  });

  it('verifies once and rejects reuse with 410', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'verify@example.com', password: 'a-very-strong-password-123', name: 'Ada' });

      // fetch raw token from Mailpit
      const rawToken = await fetchLatestToken('verify@example.com');
      expect(rawToken).toBeTruthy();

      const first = await request(app.getHttpServer())
        .post('/api/v1/auth/verify-email')
        .send({ token: rawToken });
      expect(first.status).toBe(204);

      const second = await request(app.getHttpServer())
        .post('/api/v1/auth/verify-email')
        .send({ token: rawToken });
      expect(second.status).toBe(410);

      // user verified
      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const u = await client.query<{ email_verified_at: string | null }>(
        "SELECT email_verified_at FROM users WHERE lower(email) = 'verify@example.com'",
      );
      await client.end();
      expect(u.rows[0]?.email_verified_at).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('returns 410 for an expired/unknown token', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/verify-email')
        .send({ token: 'does-not-exist' });
      expect(res.status).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('concurrent verify of one token: exactly one 204 and one 410', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'conc@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const rawToken = await fetchLatestToken('conc@example.com');
      expect(rawToken).toBeTruthy();

      const [a, b] = await Promise.all([
        request(app.getHttpServer()).post('/api/v1/auth/verify-email').send({ token: rawToken }),
        request(app.getHttpServer()).post('/api/v1/auth/verify-email').send({ token: rawToken }),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([204, 410]);
    } finally {
      await app.close();
    }
  });

  it('concurrent register of same new email: both 202, one account', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const [a, b] = await Promise.all([
        request(app.getHttpServer())
          .post('/api/v1/auth/register')
          .send({ email: 'race@example.com', password: 'a-very-strong-password-123', name: 'Ada' }),
        request(app.getHttpServer())
          .post('/api/v1/auth/register')
          .send({ email: 'race@example.com', password: 'a-very-strong-password-123', name: 'Ada' }),
      ]);
      expect(a.status).toBe(202);
      expect(b.status).toBe(202);
      const c = await countUsers('race@example.com');
      expect(c).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('verified account gets no new verification token', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'verified@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const rawToken = await fetchLatestToken('verified@example.com');
      await request(app.getHttpServer()).post('/api/v1/auth/verify-email').send({ token: rawToken });

      // count tokens before
      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const before = await client.query<{ c: string }>(
        "SELECT count(*)::text AS c FROM auth_tokens WHERE user_id = (SELECT id FROM users WHERE lower(email)='verified@example.com')",
      );
      await client.end();

      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'verified@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(res.status).toBe(202);

      const client2 = new Client({ connectionString: migratorUrl });
      await client2.connect();
      const after = await client2.query<{ c: string }>(
        "SELECT count(*)::text AS c FROM auth_tokens WHERE user_id = (SELECT id FROM users WHERE lower(email)='verified@example.com')",
      );
      await client2.end();
      expect(Number(after.rows[0]?.c)).toBe(Number(before.rows[0]?.c));
    } finally {
      await app.close();
    }
  });

  it('logs contain no secret', async () => {
    const lines: string[] = [];
    const logger = new JsonLogger((line) => lines.push(line));
    const app = await createApp(envFor(testDatabaseUrl), logger);
    await app.init();
    try {
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ email: 'log@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const joined = lines.join('\n');
      expect(joined).not.toContain('a-very-strong-password-123');
    } finally {
      await app.close();
    }
  });
});

async function clearMailpit(): Promise<void> {
  const mailpitUrl = process.env.MAILPIT_HTTP_URL ?? 'http://127.0.0.1:8025';
  try {
    await fetch(`${mailpitUrl}/api/v1/messages`, { method: 'DELETE' });
  } catch {
    // ignore
  }
}

async function fetchLatestToken(email: string): Promise<string | null> {
  // Poll Mailpit for the latest message to this email and extract a token.
  // CI SMTP delivery can lag behind the HTTP response, so poll generously.
  for (let i = 0; i < 60; i++) {
    try {
      const mailpitUrl = process.env.MAILPIT_HTTP_URL ?? 'http://127.0.0.1:8025';
      const res = await fetch(`${mailpitUrl}/api/v1/messages`);
      console.error('DEBUG fetch status:', res.status, 'url:', mailpitUrl);
      if (res.ok) {
        const data = (await res.json()) as { messages?: Array<{ ID: string; To: Array<{ Address: string }> }> };
        const msgs = data.messages ?? [];
        console.error('DEBUG msgs count:', msgs.length);
        if (msgs.length > 0) {
          console.error('DEBUG first To:', JSON.stringify(msgs[0]?.To));
        }
        // Take the most recent message first (Mailpit sorts newest first).
        for (const m of msgs) {
          const detail = await fetch(`${mailpitUrl}/api/v1/message/${m.ID}`);
          if (detail.ok) {
            const d = (await detail.json()) as { Text?: string; To?: Array<{ Address: string }> };
            const text = d.Text ?? '';
            const match = text.match(/token to verify your email: ([A-Za-z0-9_-]+)/i) ?? text.match(/: ([A-Za-z0-9_-]{20,})/);
            if (match?.[1]) return match[1];
          }
        }
      }
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}
