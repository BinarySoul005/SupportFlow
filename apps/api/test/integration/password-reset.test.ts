import { describe, expect, it, beforeAll, beforeEach, vi } from 'vitest';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { sha256Hex } from '../../src/auth/tokens.js';
import type { Mailer } from '../../src/auth/mailer.js';
import type { PasswordHasher } from '../../src/auth/password.js';
import {
  api,
  clearRateLimits,
  cookieHeader,
  cookiePair,
  cookieValue,
  createTestApp,
  FakePasswordHasher,
  getClosedPort,
  loginRequest,
  migratorUrl,
  queryDb,
  responseCookies,
  seedUser,
  sleep,
  TEST_PASSWORD,
  truncateAuth,
} from '../auth-test-utils.js';

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12, 0, 0);
const NEW_PASSWORD = 'a-new-strong-password-456';

function normalizeProblem(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const record = { ...(body as Record<string, unknown>) };
  delete record.requestId;
  return record;
}

class RecordingMailer implements Mailer {
  verificationEmails: Array<{ to: string; token: string }> = [];
  resetEmails: Array<{ to: string; token: string }> = [];
  resetDelayMs = 0;
  failReset: Error | null = null;

  sendVerificationEmail(to: string, token: string): Promise<void> {
    this.verificationEmails.push({ to, token });
    return Promise.resolve();
  }

  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    if (this.resetDelayMs > 0) await sleep(this.resetDelayMs);
    this.resetEmails.push({ to, token });
    if (this.failReset !== null) throw this.failReset;
  }
}

class GatedPasswordHasher implements PasswordHasher {
  verifyCalls = 0;
  onVerifyStart: (() => void) | null = null;
  private gate: Promise<void> | null = null;
  private releaseGate: (() => void) | null = null;

  hash(password: string): Promise<string> {
    return Promise.resolve(`fake:${password}`);
  }

  blockVerify(): void {
    this.gate = new Promise((resolve) => {
      this.releaseGate = resolve;
    });
  }

  release(): void {
    this.releaseGate?.();
    this.gate = null;
    this.releaseGate = null;
  }

  async verify(password: string, stored: string): Promise<boolean> {
    this.verifyCalls += 1;
    this.onVerifyStart?.();
    if (this.gate !== null) await this.gate;
    return stored === `fake:${password}`;
  }
}

function forgotRequest(app: INestApplication<Server>, email: string, ip: string) {
  return api(app).post('/api/v1/auth/password/forgot').set('X-Forwarded-For', ip).send({ email });
}

function resetRequest(
  app: INestApplication<Server>,
  token: string,
  password: string,
  ip: string,
) {
  return api(app)
    .post('/api/v1/auth/password/reset')
    .set('X-Forwarded-For', ip)
    .send({ token, password });
}

async function getResetToken(
  app: INestApplication<Server>,
  mailer: RecordingMailer,
  email: string,
  ip: string,
): Promise<string> {
  const before = mailer.resetEmails.length;
  const res = await forgotRequest(app, email, ip);
  expect(res.status).toBe(202);
  const mail = mailer.resetEmails[before] ?? mailer.resetEmails.at(-1);
  const token = mail?.token;
  if (token === undefined) throw new Error('Expected a password reset email');
  return token;
}

function captureConsole(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const record = (...args: unknown[]): void => {
    lines.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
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

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}

describe('password reset', () => {
  let now = START;
  const clock = () => new Date(now);
  let hasher: FakePasswordHasher;
  let mailer: RecordingMailer;

  beforeAll(async () => {
    await truncateAuth();
  });

  beforeEach(async () => {
    now = START;
    hasher = new FakePasswordHasher();
    mailer = new RecordingMailer();
    await truncateAuth();
    await clearRateLimits();
  });

  it('forgot returns the same 202 for unknown, unverified, disabled and valid emails and mails only the valid account', async () => {
    const validId = await seedUser('valid@example.com');
    await seedUser('unverified@example.com', TEST_PASSWORD, { verified: false });
    await seedUser('disabled@example.com', TEST_PASSWORD, { disabled: true });
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const cases = [
        { email: 'missing@example.com', ip: '203.0.113.1' },
        { email: 'unverified@example.com', ip: '203.0.113.2' },
        { email: 'disabled@example.com', ip: '203.0.113.3' },
        { email: 'valid@example.com', ip: '203.0.113.4' },
      ];
      for (const item of cases) {
        const res = await forgotRequest(app, item.email, item.ip);
        expect(res.status).toBe(202);
        expect(res.text).toBe('');
      }
      expect(mailer.resetEmails).toHaveLength(1);
      const mail = mailer.resetEmails[0];
      expect(mail?.to).toBe('valid@example.com');
      const token = mail?.token ?? '';
      expect(token.length).toBeGreaterThan(20);

      const rows = await queryDb<{
        user_id: string;
        purpose: string;
        token_hash: string;
        used_at: Date | null;
      }>('SELECT user_id, purpose, token_hash, used_at FROM auth_tokens');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.purpose).toBe('password_reset');
      expect(rows[0]?.user_id).toBe(validId);
      expect(rows[0]?.token_hash).toBe(sha256Hex(token));
      expect(rows[0]?.token_hash).not.toBe(token);
      expect(rows[0]?.used_at).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('forgot does not wait for the mail send', async () => {
    await seedUser('valid@example.com');
    mailer.resetDelayMs = 2000;
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const started = Date.now();
      const res = await forgotRequest(app, 'valid@example.com', '203.0.113.5');
      const elapsed = Date.now() - started;
      expect(res.status).toBe(202);
      expect(elapsed).toBeLessThan(1000);
    } finally {
      await app.close();
    }
  });

  it('forgot limits requests per email to 3 per 15 minutes for unknown and known emails with the same response', async () => {
    await seedUser('known@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await forgotRequest(app, 'unknown@example.com', `203.0.113.${String(10 + i)}`);
        expect(res.status).toBe(202);
      }
      const unknownFourth = await forgotRequest(app, 'unknown@example.com', '203.0.113.13');
      expect(unknownFourth.status).toBe(429);
      expect((unknownFourth.body as { code: string }).code).toBe('RATE_LIMITED');
      const retryAfter = Number(unknownFourth.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(900);

      for (let i = 0; i < 3; i += 1) {
        const res = await forgotRequest(app, 'known@example.com', `192.0.2.${String(10 + i)}`);
        expect(res.status).toBe(202);
      }
      const knownFourth = await forgotRequest(app, 'known@example.com', '192.0.2.13');
      expect(knownFourth.status).toBe(429);
      expect(normalizeProblem(knownFourth.body)).toEqual(normalizeProblem(unknownFourth.body));
      expect(mailer.resetEmails).toHaveLength(3);
    } finally {
      await app.close();
    }
  });

  it('forgot limits requests per IP to 10 per 15 minutes', async () => {
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const ip = '203.0.113.20';
      for (let i = 0; i < 10; i += 1) {
        const res = await forgotRequest(app, `user${String(i)}@example.com`, ip);
        expect(res.status).toBe(202);
      }
      const blocked = await forgotRequest(app, 'user10@example.com', ip);
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  });

  it('reset changes the password, deletes all sessions and clears the session and device cookies', async () => {
    const adaId = await seedUser('ada@example.com');
    await seedUser('bob@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const ada1 = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.30',
      );
      const ada2 = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.31',
      );
      const bob = await loginRequest(app, 'bob@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.32',
      );
      expect(ada1.status).toBe(200);
      expect(ada2.status).toBe(200);
      expect(bob.status).toBe(200);
      const ada1Pair = cookiePair(ada1, 'sf_session') ?? '';
      const ada2Pair = cookiePair(ada2, 'sf_session') ?? '';
      const bobPair = cookiePair(bob, 'sf_session') ?? '';

      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.33');
      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.34');
      expect(reset.status).toBe(204);
      expect(reset.text).toBe('');
      const cleared = responseCookies(reset);
      const clearedSession = cleared.find((c) => c.startsWith('sf_session=')) ?? '';
      const clearedDevice = cleared.find((c) => c.startsWith('sf_device=')) ?? '';
      for (const cookie of [clearedSession, clearedDevice]) {
        expect(cookie).toMatch(/=;/);
        expect(cookie).toMatch(/(Expires=Thu, 01 Jan 1970|Max-Age=0)/i);
      }

      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(ada1Pair))).status).toBe(401);
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(ada2Pair))).status).toBe(401);
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(bobPair))).status).toBe(200);

      const sessions = await queryDb<{ c: string }>(
        'SELECT count(*)::text AS c FROM sessions WHERE user_id = $1',
        [adaId],
      );
      expect(Number(sessions[0]?.c ?? -1)).toBe(0);

      const oldLogin = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.35',
      );
      expect(oldLogin.status).toBe(401);
      const newLogin = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.36',
      );
      expect(newLogin.status).toBe(200);

      const users = await queryDb<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [adaId],
      );
      expect(users[0]?.password_hash).toBe(`fake:${NEW_PASSWORD}`);
      const rows = await queryDb<{ used_at: Date | null }>(
        'SELECT used_at FROM auth_tokens WHERE token_hash = $1',
        [sha256Hex(token)],
      );
      expect(rows[0]?.used_at).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('reset voids other outstanding reset tokens for the same user', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const firstToken = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.40');
      const secondToken = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.41');
      expect(firstToken).not.toBe(secondToken);

      const first = await resetRequest(app, firstToken, NEW_PASSWORD, '203.0.113.42');
      expect(first.status).toBe(204);
      const second = await resetRequest(app, secondToken, 'another-strong-password-789', '203.0.113.43');
      expect(second.status).toBe(410);
      expect((second.body as { code: string }).code).toBe('TOKEN_INVALID');

      const wrong = await loginRequest(app, 'ada@example.com', 'another-strong-password-789').set(
        'X-Forwarded-For',
        '203.0.113.44',
      );
      expect(wrong.status).toBe(401);
      const right = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.45',
      );
      expect(right.status).toBe(200);

      const rows = await queryDb<{ c: string }>(
        "SELECT count(*)::text AS c FROM auth_tokens WHERE purpose = 'password_reset' AND used_at IS NULL",
      );
      expect(Number(rows[0]?.c ?? -1)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('rejects expired and unknown reset tokens with the same 410 and keeps the old password', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.50');
      now = START + HOUR + 1;
      const expired = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.51');
      expect(expired.status).toBe(410);
      expect((expired.body as { code: string }).code).toBe('TOKEN_INVALID');

      const unknown = await resetRequest(app, 'not-a-real-token', NEW_PASSWORD, '203.0.113.52');
      expect(unknown.status).toBe(410);
      expect(normalizeProblem(unknown.body)).toEqual(normalizeProblem(expired.body));

      const login = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.53',
      );
      expect(login.status).toBe(200);
      const users = await queryDb<{ password_hash: string }>(
        "SELECT password_hash FROM users WHERE email = 'ada@example.com'",
      );
      expect(users[0]?.password_hash).toBe(`fake:${TEST_PASSWORD}`);
    } finally {
      await app.close();
    }
  });

  it('rejects a reused token with 410 and keeps the first new password', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.55');
      const first = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.56');
      expect(first.status).toBe(204);
      const reuse = await resetRequest(app, token, 'another-strong-password-789', '203.0.113.57');
      expect(reuse.status).toBe(410);
      expect((reuse.body as { code: string }).code).toBe('TOKEN_INVALID');

      const second = await loginRequest(app, 'ada@example.com', 'another-strong-password-789').set(
        'X-Forwarded-For',
        '203.0.113.58',
      );
      expect(second.status).toBe(401);
      const firstNew = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.59',
      );
      expect(firstNew.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('rejects an 11-character or common password with 422 on reset and keeps the token usable', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.60');
      const eleven = await resetRequest(app, token, 'abcdefghijk', '203.0.113.61');
      expect(eleven.status).toBe(422);
      expect((eleven.body as { code: string }).code).toBe('WEAK_PASSWORD');
      const common = await resetRequest(app, token, 'password', '203.0.113.62');
      expect(common.status).toBe(422);
      expect((common.body as { code: string }).code).toBe('WEAK_PASSWORD');

      const unused = await queryDb<{ used_at: Date | null }>(
        'SELECT used_at FROM auth_tokens WHERE token_hash = $1',
        [sha256Hex(token)],
      );
      expect(unused[0]?.used_at).toBeNull();

      const twelve = await resetRequest(app, token, 'abcdefghijkl', '203.0.113.63');
      expect(twelve.status).toBe(204);
      const login = await loginRequest(app, 'ada@example.com', 'abcdefghijkl').set(
        'X-Forwarded-For',
        '203.0.113.64',
      );
      expect(login.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('enforces the 12-character minimum on register and lets existing shorter passwords log in', async () => {
    await seedUser('legacy@example.com', 'short-pass');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const eleven = await api(app)
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', '203.0.113.65')
        .send({ email: 'eleven@example.com', password: 'abcdefghijk', name: 'Eleven' });
      expect(eleven.status).toBe(422);
      expect((eleven.body as { code: string }).code).toBe('WEAK_PASSWORD');
      const rowsAfterEleven = await queryDb<{ c: string }>(
        "SELECT count(*)::text AS c FROM users WHERE email = 'eleven@example.com'",
      );
      expect(Number(rowsAfterEleven[0]?.c ?? -1)).toBe(0);

      const twelve = await api(app)
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', '203.0.113.66')
        .send({ email: 'twelve@example.com', password: 'abcdefghijkl', name: 'Twelve' });
      expect(twelve.status).toBe(202);
      const rowsAfterTwelve = await queryDb<{ c: string }>(
        "SELECT count(*)::text AS c FROM users WHERE email = 'twelve@example.com'",
      );
      expect(Number(rowsAfterTwelve[0]?.c ?? -1)).toBe(1);
      expect(mailer.verificationEmails).toHaveLength(1);

      const legacyLogin = await loginRequest(app, 'legacy@example.com', 'short-pass').set(
        'X-Forwarded-For',
        '203.0.113.67',
      );
      expect(legacyLogin.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('counts reset requests per IP to 10 per 15 minutes', async () => {
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const ip = '203.0.113.70';
      for (let i = 0; i < 10; i += 1) {
        const res = await resetRequest(app, `missing-token-${String(i)}`, 'abcdefghijkl', ip);
        expect(res.status).toBe(410);
      }
      const blocked = await resetRequest(app, 'missing-token-10', 'abcdefghijkl', ip);
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  });

  it('allows only one of five parallel resets with the same token', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.75');
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => resetRequest(app, token, NEW_PASSWORD, '203.0.113.76')),
      );
      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([204, 410, 410, 410, 410]);
      expect(statuses).not.toContain(500);

      const sessions = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(sessions[0]?.c ?? -1)).toBe(0);
      const login = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.77',
      );
      expect(login.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('two parallel resets with different valid tokens for one user give one 204, one 410 and no 500', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const firstToken = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.80');
      const secondToken = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.81');
      const firstPassword = 'first-strong-password-111';
      const secondPassword = 'second-strong-password-222';
      const lockClient = new Client({ connectionString: migratorUrl });
      await lockClient.connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(
          "SELECT id FROM users WHERE lower(email) = 'ada@example.com' FOR UPDATE",
        );
        const firstPromise = resetRequest(app, firstToken, firstPassword, '203.0.113.82').then(
          (res) => res,
        );
        const secondPromise = resetRequest(app, secondToken, secondPassword, '203.0.113.83').then(
          (res) => res,
        );
        await sleep(400);
        await lockClient.query('COMMIT');
        const [first, second] = await Promise.all([firstPromise, secondPromise]);
        const statuses = [first.status, second.status].sort((a, b) => a - b);
        expect(statuses).toEqual([204, 410]);
        expect(statuses).not.toContain(500);

        const sessions = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
        expect(Number(sessions[0]?.c ?? -1)).toBe(0);

        const firstLogin = await loginRequest(app, 'ada@example.com', firstPassword).set(
          'X-Forwarded-For',
          '203.0.113.84',
        );
        const secondLogin = await loginRequest(app, 'ada@example.com', secondPassword).set(
          'X-Forwarded-For',
          '203.0.113.85',
        );
        const successes = [firstLogin.status, secondLogin.status].filter((s) => s === 200);
        expect(successes).toHaveLength(1);
      } finally {
        await lockClient.end();
      }
    } finally {
      await app.close();
    }
  });

  it('old device cookies stop working after a reset', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const beforeReset = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.90',
      );
      expect(beforeReset.status).toBe(200);
      const oldDevice = cookieValue(beforeReset, 'sf_device') ?? '';
      expect(oldDevice.length).toBeGreaterThan(0);

      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.91');
      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.92');
      expect(reset.status).toBe(204);

      const freshLogin = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.93',
      );
      expect(freshLogin.status).toBe(200);
      const freshDevice = cookieValue(freshLogin, 'sf_device') ?? '';
      expect(freshDevice.length).toBeGreaterThan(0);
      expect(freshDevice).not.toBe(oldDevice);

      for (let i = 1; i <= 50; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }

      const withFresh = await loginRequest(app, 'ada@example.com', NEW_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.94')
        .set('Cookie', `sf_device=${freshDevice}`);
      expect(withFresh.status).toBe(200);

      const withOld = await loginRequest(app, 'ada@example.com', NEW_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.95')
        .set('Cookie', `sf_device=${oldDevice}`);
      expect(withOld.status).toBe(429);
      expect((withOld.body as { code: string }).code).toBe('RATE_LIMITED');
    } finally {
      await app.close();
    }
  });

  it('clears account and pair login failures after a reset so a new device can log in', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const pairIp = '203.0.113.100';
      for (let i = 0; i < 5; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          pairIp,
        );
        expect(res.status).toBe(401);
      }
      for (let i = 1; i <= 45; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }
      const blocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.101',
      );
      expect(blocked.status).toBe(429);

      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.102');
      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.103');
      expect(reset.status).toBe(204);

      const fromNewIp = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.104',
      );
      expect(fromNewIp.status).toBe(200);

      const fromPairIp = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        pairIp,
      );
      expect(fromPairIp.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('does not clear per-IP login limits after a reset', async () => {
    await seedUser('victim@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const blockedIp = '203.0.113.110';
      for (let i = 0; i < 20; i += 1) {
        const res = await loginRequest(app, `unknown${String(i)}@example.com`, 'wrong-password').set(
          'X-Forwarded-For',
          blockedIp,
        );
        expect(res.status).toBe(401);
      }
      const ipBlocked = await loginRequest(app, 'victim@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        blockedIp,
      );
      expect(ipBlocked.status).toBe(429);

      const token = await getResetToken(app, mailer, 'victim@example.com', '203.0.113.111');
      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.112');
      expect(reset.status).toBe(204);

      const stillBlocked = await loginRequest(app, 'victim@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        blockedIp,
      );
      expect(stillBlocked.status).toBe(429);
      expect((stillBlocked.body as { code: string }).code).toBe('RATE_LIMITED');

      const allowed = await loginRequest(app, 'victim@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.113',
      );
      expect(allowed.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('a login that overlaps a reset does not create a session with the old password', async () => {
    await seedUser('ada@example.com');
    const gated = new GatedPasswordHasher();
    const app = await createTestApp({}, { clock, passwordHasher: gated, mailer });
    try {
      const token = await getResetToken(app, mailer, 'ada@example.com', '203.0.113.120');
      let verifyStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        verifyStarted = resolve;
      });
      gated.onVerifyStart = () => {
        verifyStarted();
      };
      gated.blockVerify();

      const loginPromise = loginRequest(app, 'ada@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.121')
        .then((res) => res);
      await started;

      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.122');
      expect(reset.status).toBe(204);
      gated.release();
      const login = await loginPromise;
      expect(login.status).toBe(401);
      expect((login.body as { code: string }).code).toBe('INVALID_CREDENTIALS');

      const sessions = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(sessions[0]?.c ?? -1)).toBe(0);

      const newLogin = await loginRequest(app, 'ada@example.com', NEW_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.123',
      );
      expect(newLogin.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('requires an allowed Origin on both reset routes', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer });
    try {
      const server = app.getHttpServer();
      const forgotNoOrigin = await request(server)
        .post('/api/v1/auth/password/forgot')
        .send({ email: 'ada@example.com' });
      expect(forgotNoOrigin.status).toBe(403);
      expect((forgotNoOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');
      const forgotEvil = await request(server)
        .post('/api/v1/auth/password/forgot')
        .set('Origin', 'http://evil.example')
        .send({ email: 'ada@example.com' });
      expect(forgotEvil.status).toBe(403);

      const resetNoOrigin = await request(server)
        .post('/api/v1/auth/password/reset')
        .send({ token: 'some-token', password: 'abcdefghijkl' });
      expect(resetNoOrigin.status).toBe(403);
      expect((resetNoOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');
      const resetEvil = await request(server)
        .post('/api/v1/auth/password/reset')
        .set('Origin', 'http://evil.example')
        .send({ token: 'some-token', password: 'abcdefghijkl' });
      expect(resetEvil.status).toBe(403);
      expect(mailer.resetEmails).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('keeps passwords, raw tokens and token hashes out of logs for forgot, reset and mail failure', async () => {
    await seedUser('ada@example.com');
    const captured = captureConsole();
    const lines: string[] = [];
    const logger = new JsonLogger((line) => lines.push(line));
    mailer.failReset = new Error('smtp down');
    const app = await createTestApp({}, { clock, passwordHasher: hasher, mailer }, logger);
    try {
      const forgot = await forgotRequest(app, 'ada@example.com', '203.0.113.130');
      expect(forgot.status).toBe(202);
      const token = mailer.resetEmails[0]?.token ?? '';
      expect(token.length).toBeGreaterThan(20);
      expect(await waitFor(() => captured.lines.some((l) => l.includes('Failed to send password reset email')))).toBe(true);

      const reset = await resetRequest(app, token, NEW_PASSWORD, '203.0.113.131');
      expect(reset.status).toBe(204);

      const all = [...lines, ...captured.lines].join('\n');
      expect(lines.length).toBeGreaterThan(0);
      for (const secret of [TEST_PASSWORD, NEW_PASSWORD, token, sha256Hex(token)]) {
        expect(all).not.toContain(secret);
      }
    } finally {
      captured.restore();
      await app.close();
    }
  });

  it('fails closed with 503 when Redis is unavailable on forgot and reset', async () => {
    await seedUser('ada@example.com');
    const closedPort = await getClosedPort();
    const app = await createTestApp(
      { REDIS_URL: `redis://127.0.0.1:${String(closedPort)}/0` },
      { clock, passwordHasher: hasher, mailer },
    );
    try {
      const forgot = await forgotRequest(app, 'ada@example.com', '203.0.113.140');
      expect(forgot.status).toBe(503);
      expect((forgot.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');

      const reset = await resetRequest(app, 'some-token', 'abcdefghijkl', '203.0.113.141');
      expect(reset.status).toBe(503);
      expect((reset.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');

      const tokens = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM auth_tokens');
      expect(Number(tokens[0]?.c ?? -1)).toBe(0);
      const users = await queryDb<{ password_hash: string }>(
        "SELECT password_hash FROM users WHERE email = 'ada@example.com'",
      );
      expect(users[0]?.password_hash).toBe(`fake:${TEST_PASSWORD}`);
      expect(mailer.resetEmails).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
