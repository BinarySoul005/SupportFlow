import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import request from 'supertest';
import { describe, expect, it, beforeAll, beforeEach, vi } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { envFor, TEST_ORIGIN, TEST_REDIS_URL, testDatabaseUrl } from '../helpers.js';

const silentLogger = new JsonLogger(() => {});

function api(app: INestApplication<Server>) {
  return {
    post: (path: string) => request(app.getHttpServer()).post(path).set('Origin', TEST_ORIGIN),
  };
}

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
    await clearRateLimits();
  });

  it('returns 202 for a new email', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const res = await api(app)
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
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'known@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      // capture original hash
      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const before = await client.query<{ password_hash: string; name: string }>(
        "SELECT password_hash, name FROM users WHERE lower(email) = 'known@example.com'",
      );
      await client.end();

      const res = await api(app)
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
      const res = await api(app)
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
      await api(app)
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
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'verify@example.com', password: 'a-very-strong-password-123', name: 'Ada' });

      // fetch raw token from Mailpit
      const rawToken = await fetchLatestToken();
      expect(rawToken).toBeTruthy();

      const first = await api(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: rawToken });
      expect(first.status).toBe(204);

      const second = await api(app)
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
      const res = await api(app)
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
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'conc@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const rawToken = await fetchLatestToken();
      expect(rawToken).toBeTruthy();

      const [a, b] = await Promise.all([
        api(app).post('/api/v1/auth/verify-email').send({ token: rawToken }),
        api(app).post('/api/v1/auth/verify-email').send({ token: rawToken }),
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
        api(app)
          .post('/api/v1/auth/register')
          .send({ email: 'race@example.com', password: 'a-very-strong-password-123', name: 'Ada' }),
        api(app)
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
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'verified@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const rawToken = await fetchLatestToken();
      await api(app).post('/api/v1/auth/verify-email').send({ token: rawToken });

      // count tokens before
      const client = new Client({ connectionString: migratorUrl });
      await client.connect();
      const before = await client.query<{ c: string }>(
        "SELECT count(*)::text AS c FROM auth_tokens WHERE user_id = (SELECT id FROM users WHERE lower(email)='verified@example.com')",
      );
      await client.end();

      const res = await api(app)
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
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'log@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const joined = lines.join('\n');
      expect(joined).not.toContain('a-very-strong-password-123');
    } finally {
      await app.close();
    }
  });

  it('rejects an expired real token with 410', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'expired@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      const rawToken = await fetchLatestToken();
      expect(rawToken).toBeTruthy();
      if (rawToken === null) throw new Error('Expected a verification token');

      await setTokenExpired(sha256(rawToken));

      const res = await api(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: rawToken });
      expect(res.status).toBe(410);
      expect(await getEmailVerifiedAt('expired@example.com')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('logs contain no raw token or hash for register, resend and verify', async () => {
    const captured = captureConsole();
    const lines: string[] = [];
    const logger = new JsonLogger((line) => lines.push(line));
    const app = await createApp(envFor(testDatabaseUrl), logger);
    await app.init();
    try {
      await clearMailpit();
      const register = await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'logs@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(register.status).toBe(202);
      const registerToken = await fetchLatestToken();
      expect(registerToken).toBeTruthy();
      if (registerToken === null) throw new Error('Expected a register token');
      const registerHash = sha256(registerToken);

      await clearMailpit();
      const resend = await api(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'logs@example.com' });
      expect(resend.status).toBe(202);
      const resendToken = await fetchLatestToken();
      expect(resendToken).toBeTruthy();
      if (resendToken === null) throw new Error('Expected a resend token');
      const resendHash = sha256(resendToken);

      const verify = await api(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: resendToken });
      expect(verify.status).toBe(204);

      const all = [...lines, ...captured.lines].join('\n');
      expect(all).not.toContain(registerToken);
      expect(all).not.toContain(registerHash);
      expect(all).not.toContain(resendToken);
      expect(all).not.toContain(resendHash);
    } finally {
      captured.restore();
      await app.close();
    }
  });

  it('mail failure logs contain no raw token or hash', async () => {
    const smtp = await startRejectingSmtpServer();
    const captured = captureConsole();
    const lines: string[] = [];
    const logger = new JsonLogger((line) => lines.push(line));
    const app = await createApp(
      envFor(testDatabaseUrl, { SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port }),
      logger,
    );
    await app.init();
    try {
      const res = await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'mailfail@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(res.status).toBe(202);

      const logged = await waitFor(() =>
        captured.lines.some((line) => line.includes('Failed to send verification email')),
      );
      expect(logged).toBe(true);
      expect(await countUsers('mailfail@example.com')).toBe(1);

      const rawToken = smtp.lastToken();
      expect(rawToken).toBeTruthy();
      if (rawToken === null) throw new Error('Expected the SMTP message to contain the token');
      const tokenHash = sha256(rawToken);

      const all = [...lines, ...captured.lines].join('\n');
      expect(all).not.toContain(rawToken);
      expect(all).not.toContain(tokenHash);
    } finally {
      captured.restore();
      await app.close();
      await smtp.close();
    }
  });

  it('resend returns the same response for unknown, unverified and verified emails and mails only the unverified', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      await clearMailpit();
      const register = await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'resend@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(register.status).toBe(202);
      const registerToken = await fetchLatestToken();
      expect(registerToken).toBeTruthy();
      if (registerToken === null) throw new Error('Expected a register token');

      await clearMailpit();
      expect(await waitFor(async () => (await mailpitMessageCount()) === 0)).toBe(true);

      const unverifiedResend = await api(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'resend@example.com' });
      expect(unverifiedResend.status).toBe(202);
      expect(await waitFor(async () => (await mailpitMessageCount()) === 1)).toBe(true);
      const resendToken = await fetchLatestToken();
      expect(resendToken).toBeTruthy();
      if (resendToken === null) throw new Error('Expected a resend token');

      const verify = await api(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: resendToken });
      expect(verify.status).toBe(204);

      await clearMailpit();
      expect(await waitFor(async () => (await mailpitMessageCount()) === 0)).toBe(true);
      const tokensBefore = await countTokensForEmail('resend@example.com');

      const verifiedResend = await api(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'resend@example.com' });
      await sleep(1200);
      const verifiedMail = await mailpitMessageCount();
      const tokensAfter = await countTokensForEmail('resend@example.com');

      const unknownResend = await api(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'unknown@example.com' });
      await sleep(1200);
      const unknownMail = await mailpitMessageCount();

      for (const res of [unverifiedResend, verifiedResend, unknownResend]) {
        expect(res.status).toBe(202);
        expect(res.text).toBe('');
      }
      expect(verifiedMail).toBe(0);
      expect(unknownMail).toBe(0);
      expect(tokensAfter).toBe(tokensBefore);
    } finally {
      await app.close();
    }
  });

  it('register and resend return 202 promptly when SMTP is hanging or down', async () => {
    const captured = captureConsole();
    const hanging = await startHangingSmtpServer();
    try {
      const app = await createApp(
        envFor(testDatabaseUrl, { SMTP_HOST: '127.0.0.1', SMTP_PORT: hanging.port }),
        silentLogger,
      );
      await app.init();
      try {
        const started = Date.now();
        const register = await api(app)
          .post('/api/v1/auth/register')
          .send({ email: 'hanging@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
        const registerMs = Date.now() - started;
        expect(register.status).toBe(202);
        expect(registerMs).toBeLessThan(2000);
        expect(await countUsers('hanging@example.com')).toBe(1);

        const resendStarted = Date.now();
        const resend = await api(app)
          .post('/api/v1/auth/resend-verification')
          .send({ email: 'hanging@example.com' });
        const resendMs = Date.now() - resendStarted;
        expect(resend.status).toBe(202);
        expect(resendMs).toBeLessThan(2000);
      } finally {
        await app.close();
      }
    } finally {
      await hanging.close();
    }

    const downPort = await getClosedPort();
    const downApp = await createApp(
      envFor(testDatabaseUrl, { SMTP_HOST: '127.0.0.1', SMTP_PORT: downPort }),
      silentLogger,
    );
    await downApp.init();
    try {
      const register = await request(downApp.getHttpServer())
        .post('/api/v1/auth/register')
        .set('Origin', TEST_ORIGIN)
        .send({ email: 'down@example.com', password: 'a-very-strong-password-123', name: 'Ada' });
      expect(register.status).toBe(202);
      expect(await countUsers('down@example.com')).toBe(1);

      const resend = await request(downApp.getHttpServer())
        .post('/api/v1/auth/resend-verification')
        .set('Origin', TEST_ORIGIN)
        .send({ email: 'down@example.com' });
      expect(resend.status).toBe(202);
      expect(await countUsers('down@example.com')).toBe(1);
    } finally {
      await downApp.close();
      captured.restore();
    }
  });
});

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(100);
  }
  return check();
}

function mailpitHttpUrl(): string {
  return process.env.MAILPIT_HTTP_URL ?? 'http://127.0.0.1:8025';
}

async function mailpitMessageCount(): Promise<number> {
  const res = await fetch(`${mailpitHttpUrl()}/api/v1/messages`);
  if (!res.ok) return -1;
  const data = (await res.json()) as { total?: number; messages?: unknown[] };
  return data.total ?? data.messages?.length ?? 0;
}

async function clearMailpit(): Promise<void> {
  try {
    await fetch(`${mailpitHttpUrl()}/api/v1/messages`, { method: 'DELETE' });
  } catch {
    // ignore
  }
}

async function clearRateLimits(): Promise<void> {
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

async function fetchLatestToken(): Promise<string | null> {
  // Poll Mailpit for the latest message to this email and extract a token.
  // CI SMTP delivery can lag behind the HTTP response, so poll generously.
  for (let i = 0; i < 30; i++) {
    try {
      const mailpitUrl = mailpitHttpUrl();
      const res = await fetch(`${mailpitUrl}/api/v1/messages`);
      if (res.ok) {
        const data = (await res.json()) as {
          messages?: Array<{ ID: string; To: Array<{ Address: string }> }>;
        };
        const msgs = data.messages ?? [];
        // Take the most recent message first (Mailpit sorts newest first).
        for (const m of msgs) {
          const detail = await fetch(`${mailpitUrl}/api/v1/message/${m.ID}`);
          if (detail.ok) {
            const d = (await detail.json()) as { Text?: string; To?: Array<{ Address: string }> };
            const text = d.Text ?? '';
            const match =
              text.match(/token to verify your email: ([A-Za-z0-9_-]+)/i) ??
              text.match(/: ([A-Za-z0-9_-]{20,})/);
            if (match?.[1]) return match[1];
          }
        }
      }
    } catch {
      // ignore
    }
    await sleep(200);
  }
  return null;
}

async function setTokenExpired(tokenHash: string): Promise<void> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query(
      "UPDATE auth_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1",
      [tokenHash],
    );
  } finally {
    await client.end();
  }
}

async function getEmailVerifiedAt(email: string): Promise<Date | null> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const res = await client.query<{ email_verified_at: Date | null }>(
      'SELECT email_verified_at FROM users WHERE lower(email) = lower($1)',
      [email],
    );
    return res.rows[0]?.email_verified_at ?? null;
  } finally {
    await client.end();
  }
}

async function countTokensForEmail(email: string): Promise<number> {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const res = await client.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM auth_tokens WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower($1))',
      [email],
    );
    return Number(res.rows[0]?.c ?? 0);
  } finally {
    await client.end();
  }
}

function stringifyLogValue(value: unknown): string {
  if (value instanceof Error) {
    const record: Record<string, unknown> = {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
    for (const [key, item] of Object.entries(value as unknown as Record<string, unknown>)) {
      record[key] = item;
    }
    return JSON.stringify(record);
  }
  if (typeof value === 'string') return value;
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' ? serialized : String(value);
  } catch {
    return String(value);
  }
}

function captureConsole(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const record = (...args: unknown[]): void => {
    lines.push(args.map(stringifyLogValue).join(' '));
  };
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(record),
    vi.spyOn(console, 'info').mockImplementation(record),
    vi.spyOn(console, 'warn').mockImplementation(record),
    vi.spyOn(console, 'error').mockImplementation(record),
    vi.spyOn(console, 'debug').mockImplementation(record),
  ];
  return {
    lines,
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

function extractToken(rawMessage: string): string | null {
  const candidates: string[] = [rawMessage];
  const headerEnd = rawMessage.indexOf('\r\n\r\n');
  if (headerEnd !== -1) {
    const headers = rawMessage.slice(0, headerEnd);
    const rawBody = rawMessage.slice(headerEnd + 4);
    if (/Content-Transfer-Encoding:\s*base64/i.test(headers)) {
      candidates.push(Buffer.from(rawBody.replace(/\s+/g, ''), 'base64').toString('utf8'));
    } else if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(headers)) {
      candidates.push(decodeQuotedPrintable(rawBody.replace(/=\r?\n/g, '')));
    }
  }
  for (const candidate of candidates) {
    const unfolded = candidate.replace(/=\r?\n/g, '');
    const match =
      unfolded.match(/token to verify your email:\s*([A-Za-z0-9_-]+)/i) ??
      unfolded.match(/token[^:]*:\s*([A-Za-z0-9_-]{20,})/i);
    const token = match?.[1];
    if (token !== undefined) return token;
  }
  return null;
}

function decodeQuotedPrintable(body: string): string {
  return body.replace(/=([0-9A-Fa-f]{2})/g, (whole: string, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return Number.isNaN(code) ? whole : String.fromCharCode(code);
  });
}

function startRejectingSmtpServer(): Promise<{
  port: number;
  lastToken: () => string | null;
  close: () => Promise<void>;
}> {
  const sockets = new Set<Socket>();
  let lastMessage: string | null = null;
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => {
        sockets.delete(socket);
      });
      socket.write('220 localhost ESMTP\r\n');
      let buffer = '';
      let inData = false;
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end === -1) return;
            lastMessage = buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            inData = false;
            socket.write('550 Rejected\r\n');
            continue;
          }
          const lineEnd = buffer.indexOf('\r\n');
          if (lineEnd === -1) return;
          const line = buffer.slice(0, lineEnd).trim().toUpperCase();
          buffer = buffer.slice(lineEnd + 2);
          if (line.startsWith('EHLO') || line.startsWith('HELO')) {
            socket.write('250 localhost\r\n');
          } else if (line === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (line === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Expected a TCP address'));
        return;
      }
      resolve({
        port: address.port,
        lastToken: () => (lastMessage === null ? null : extractToken(lastMessage)),
        close: () =>
          new Promise<void>((resolveClose) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => {
              resolveClose();
            });
          }),
      });
    });
  });
}

function startHangingSmtpServer(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => {
        sockets.delete(socket);
      });
      const timer = setTimeout(() => {
        socket.destroy();
      }, 5000);
      timer.unref();
      socket.on('close', () => {
        clearTimeout(timer);
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Expected a TCP address'));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((resolveClose) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => {
              resolveClose();
            });
          }),
      });
    });
  });
}

function getClosedPort(): Promise<number> {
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
