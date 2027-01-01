import { describe, expect, it, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { deriveCsrfToken, sha256Hex } from '../../src/auth/tokens.js';
import {
  api,
  clearRateLimits,
  cookieHeader,
  cookiePair,
  cookieValue,
  createTestApp,
  FakePasswordHasher,
  queryDb,
  responseCookies,
  seedUser,
  TEST_PASSWORD,
  truncateAuth,
} from '../auth-test-utils.js';
import { TEST_ORIGIN } from '../helpers.js';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1, 12, 0, 0);

interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  csrf_hash: string;
  expires_at: Date;
  last_seen_at: Date;
  ip: string | null;
  user_agent: string | null;
}

function normalizeProblem(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const record = { ...(body as Record<string, unknown>) };
  delete record.requestId;
  return record;
}

describe('sessions, login, logout and CSRF', () => {
  let now = START;
  const clock = () => new Date(now);
  const hasher = new FakePasswordHasher();

  beforeAll(async () => {
    await truncateAuth();
  });

  beforeEach(async () => {
    now = START;
    hasher.verifyCalls = 0;
    hasher.delayMs = 0;
    await truncateAuth();
    await clearRateLimits();
  });

  it('logs in a verified user, returns a CSRF token and sets HttpOnly session and device cookies', async () => {
    const userId = await seedUser('ada@example.com', TEST_PASSWORD, { name: 'Ada' });
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const res = await api(app)
        .post('/api/v1/auth/login')
        .set('User-Agent', 'vitest-agent')
        .send({ email: 'Ada@Example.com', password: TEST_PASSWORD });
      expect(res.status).toBe(200);

      const body = res.body as {
        user: { id: string; email: string; name: string };
        csrfToken: string;
      };
      expect(body.user).toEqual({ id: userId, email: 'ada@example.com', name: 'Ada' });
      expect(typeof body.csrfToken).toBe('string');
      expect(Object.keys(body).sort()).toEqual(['csrfToken', 'user']);
      expect(JSON.stringify(body)).not.toContain(TEST_PASSWORD);

      const sessionPair = cookiePair(res, 'sf_session');
      const devicePair = cookiePair(res, 'sf_device');
      expect(sessionPair).toBeDefined();
      expect(devicePair).toBeDefined();
      const sessionCookie = responseCookies(res).find((c) => c.startsWith('sf_session=')) ?? '';
      const deviceCookie = responseCookies(res).find((c) => c.startsWith('sf_device=')) ?? '';
      for (const cookie of [sessionCookie, deviceCookie]) {
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/SameSite=Lax/i);
        expect(cookie).toMatch(/Path=\//i);
        expect(cookie).toMatch(/Max-Age=2592000/i);
        expect(cookie).not.toMatch(/;\s*Secure/i);
      }

      const sessionRaw = cookieValue(res, 'sf_session') ?? '';
      const rows = await queryDb<SessionRow>('SELECT * FROM sessions WHERE user_id = $1', [userId]);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row?.token_hash).toBe(sha256Hex(sessionRaw));
      expect(row?.token_hash).not.toBe(sessionRaw);
      expect(row?.csrf_hash).toBe(sha256Hex(body.csrfToken));
      expect(row?.csrf_hash).not.toBe(body.csrfToken);
      expect(body.csrfToken).toBe(deriveCsrfToken(sessionRaw));
      expect(row?.ip).toBeTruthy();
      expect(row?.user_agent).toBe('vitest-agent');
      expect(row?.expires_at.getTime()).toBe(now + 30 * DAY);
      expect(row?.last_seen_at.getTime()).toBe(now);
      expect(hasher.verifyCalls).toBe(1);

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(sessionPair ?? ''));
      expect(me.status).toBe(200);
      const meBody = me.body as {
        principal: { id: string; email: string; name: string };
        memberships: unknown[];
        csrfToken: string;
      };
      expect(meBody).toEqual({
        principal: { id: userId, email: 'ada@example.com', name: 'Ada' },
        memberships: [],
        csrfToken: body.csrfToken,
      });
    } finally {
      await app.close();
    }
  });

  it('sets Secure on cookies when SESSION_COOKIE_SECURE is true', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp(
      { SESSION_COOKIE_SECURE: true },
      { clock, passwordHasher: hasher },
    );
    try {
      const res = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(res.status).toBe(200);
      const cookies = responseCookies(res);
      expect(cookies.length).toBeGreaterThanOrEqual(2);
      for (const cookie of cookies) {
        expect(cookie).toMatch(/;\s*Secure/i);
        expect(cookie).toMatch(/HttpOnly/i);
      }
    } finally {
      await app.close();
    }
  });

  it('issues a new session token at every login and keeps earlier sessions when no cookie is presented', async () => {
    const userId = await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const first = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const second = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const firstPair = cookiePair(first, 'sf_session') ?? '';
      const secondPair = cookiePair(second, 'sf_session') ?? '';
      expect(firstPair).not.toBe(secondPair);

      const rows = await queryDb<SessionRow>('SELECT * FROM sessions WHERE user_id = $1', [userId]);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.token_hash).sort()).toEqual(
        [sha256Hex(firstPair.slice('sf_session='.length)), sha256Hex(secondPair.slice('sf_session='.length))].sort(),
      );

      const firstMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(firstPair));
      const secondMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(secondPair));
      expect(firstMe.status).toBe(200);
      expect(secondMe.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('rotates the session when a login request presents an old session cookie', async () => {
    const userId = await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const first = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const oldPair = cookiePair(first, 'sf_session') ?? '';
      const oldRaw = cookieValue(first, 'sf_session') ?? '';

      const second = await api(app)
        .post('/api/v1/auth/login')
        .set(cookieHeader(oldPair))
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(second.status).toBe(200);
      const newPair = cookiePair(second, 'sf_session') ?? '';
      const newRaw = cookieValue(second, 'sf_session') ?? '';
      expect(newRaw).not.toBe(oldRaw);

      const rows = await queryDb<SessionRow>('SELECT * FROM sessions WHERE user_id = $1', [userId]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.token_hash).toBe(sha256Hex(newRaw));

      const oldMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(oldPair));
      expect(oldMe.status).toBe(401);
      const newMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(newPair));
      expect(newMe.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('returns the same 401 INVALID_CREDENTIALS for unknown, wrong, unverified and disabled accounts', async () => {
    await seedUser('verified@example.com');
    await seedUser('unverified@example.com', TEST_PASSWORD, { verified: false });
    await seedUser('disabled@example.com', TEST_PASSWORD, { disabled: true });
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const attempts = [
        { label: 'unknown', email: 'unknown@example.com', password: TEST_PASSWORD, ip: '203.0.113.1' },
        { label: 'wrong', email: 'verified@example.com', password: 'wrong-password', ip: '203.0.113.2' },
        { label: 'unverified', email: 'unverified@example.com', password: TEST_PASSWORD, ip: '203.0.113.3' },
        { label: 'disabled', email: 'disabled@example.com', password: TEST_PASSWORD, ip: '203.0.113.4' },
      ];
      const problems: Record<string, unknown>[] = [];
      for (const attempt of attempts) {
        hasher.verifyCalls = 0;
        const res = await api(app)
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', attempt.ip)
          .send({ email: attempt.email, password: attempt.password });
        expect(res.status).toBe(401);
        expect((res.body as { code: string }).code).toBe('INVALID_CREDENTIALS');
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(hasher.verifyCalls).toBe(1);
        problems.push(normalizeProblem(res.body));
      }
      for (const problem of problems.slice(1)) {
        expect(problem).toEqual(problems[0]);
      }
      const rows = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(rows[0]?.c ?? -1)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('requires a session cookie at /me', async () => {
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const res = await api(app).get('/api/v1/auth/me');
      expect(res.status).toBe(401);
      expect((res.body as { code: string }).code).toBe('UNAUTHENTICATED');
    } finally {
      await app.close();
    }
  });

  it('expires a session after 7 days idle and refreshes last-seen on use', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const login = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const pair = cookiePair(login, 'sf_session') ?? '';

      now += 6 * DAY;
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(200);

      now += 6 * DAY;
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(200);

      now += 7 * DAY + 1;
      const expired = await api(app).get('/api/v1/auth/me').set(cookieHeader(pair));
      expect(expired.status).toBe(401);
      expect((expired.body as { code: string }).code).toBe('UNAUTHENTICATED');
    } finally {
      await app.close();
    }
  });

  it('expires a session after 30 days absolute even when recently used', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const login = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const pair = cookiePair(login, 'sf_session') ?? '';

      for (let i = 0; i < 4; i += 1) {
        now += 6 * DAY;
        expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(200);
      }
      now += 6 * DAY + 1;
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('rejects a session after the user is disabled', async () => {
    const userId = await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const login = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const pair = cookiePair(login, 'sf_session') ?? '';
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(200);

      await queryDb('UPDATE users SET disabled_at = now() WHERE id = $1', [userId]);
      const res = await api(app).get('/api/v1/auth/me').set(cookieHeader(pair));
      expect(res.status).toBe(401);
      expect((res.body as { code: string }).code).toBe('UNAUTHENTICATED');
    } finally {
      await app.close();
    }
  });

  it('logs out only the current session and clears the cookie', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const first = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const second = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const firstPair = cookiePair(first, 'sf_session') ?? '';
      const firstCsrf = (first.body as { csrfToken: string }).csrfToken;
      const secondPair = cookiePair(second, 'sf_session') ?? '';

      const logout = await api(app)
        .post('/api/v1/auth/logout')
        .set(cookieHeader(firstPair))
        .set('X-CSRF-Token', firstCsrf);
      expect(logout.status).toBe(204);
      const cleared = responseCookies(logout).find((c) => c.startsWith('sf_session=')) ?? '';
      expect(cleared).toMatch(/sf_session=;/);
      expect(cleared).toMatch(/(Expires=Thu, 01 Jan 1970|Max-Age=0)/i);

      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(firstPair))).status).toBe(401);
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(secondPair))).status).toBe(200);
      const rows = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(rows[0]?.c ?? -1)).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('rejects logout with a missing, wrong or another session CSRF token', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const first = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const second = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const firstPair = cookiePair(first, 'sf_session') ?? '';
      const secondCsrf = (second.body as { csrfToken: string }).csrfToken;

      const missing = await api(app)
        .post('/api/v1/auth/logout')
        .set(cookieHeader(firstPair));
      expect(missing.status).toBe(403);
      expect((missing.body as { code: string }).code).toBe('CSRF_TOKEN_INVALID');

      const wrong = await api(app)
        .post('/api/v1/auth/logout')
        .set(cookieHeader(firstPair))
        .set('X-CSRF-Token', 'not-the-token');
      expect(wrong.status).toBe(403);
      expect((wrong.body as { code: string }).code).toBe('CSRF_TOKEN_INVALID');

      const otherSession = await api(app)
        .post('/api/v1/auth/logout')
        .set(cookieHeader(firstPair))
        .set('X-CSRF-Token', secondCsrf);
      expect(otherSession.status).toBe(403);
      expect((otherSession.body as { code: string }).code).toBe('CSRF_TOKEN_INVALID');

      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(firstPair))).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('logout-all revokes every session of the user and not other users sessions', async () => {
    await seedUser('ada@example.com');
    await seedUser('bob@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const ada1 = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const ada2 = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      const bob = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'bob@example.com', password: TEST_PASSWORD });
      const ada1Pair = cookiePair(ada1, 'sf_session') ?? '';
      const ada1Csrf = (ada1.body as { csrfToken: string }).csrfToken;
      const ada2Pair = cookiePair(ada2, 'sf_session') ?? '';
      const bobPair = cookiePair(bob, 'sf_session') ?? '';

      const res = await api(app)
        .post('/api/v1/auth/logout-all')
        .set(cookieHeader(ada1Pair))
        .set('X-CSRF-Token', ada1Csrf);
      expect(res.status).toBe(204);

      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(ada1Pair))).status).toBe(401);
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(ada2Pair))).status).toBe(401);
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(bobPair))).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('rejects unsafe requests with missing or mismatched Origin, including login and logout', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { clock, passwordHasher: hasher });
    try {
      const server = app.getHttpServer();
      const noOrigin = await request(server)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(noOrigin.status).toBe(403);
      expect((noOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');

      const evilOrigin = await request(server)
        .post('/api/v1/auth/login')
        .set('Origin', 'http://evil.example')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(evilOrigin.status).toBe(403);

      const trailingSlash = await request(server)
        .post('/api/v1/auth/login')
        .set('Origin', `${TEST_ORIGIN}/`)
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(trailingSlash.status).toBe(403);

      const wrongPort = await request(server)
        .post('/api/v1/auth/login')
        .set('Origin', 'http://localhost:8081')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(wrongPort.status).toBe(403);

      const registerNoOrigin = await request(server)
        .post('/api/v1/auth/register')
        .send({ email: 'new@example.com', password: TEST_PASSWORD, name: 'New' });
      expect(registerNoOrigin.status).toBe(403);

      const login = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(login.status).toBe(200);
      const pair = cookiePair(login, 'sf_session') ?? '';
      const csrf = (login.body as { csrfToken: string }).csrfToken;

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(pair));
      expect(me.status).toBe(200);

      const logoutNoOrigin = await request(server)
        .post('/api/v1/auth/logout')
        .set('Cookie', pair)
        .set('X-CSRF-Token', csrf);
      expect(logoutNoOrigin.status).toBe(403);
      expect((logoutNoOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');
    } finally {
      await app.close();
    }
  });

  it('keeps passwords, session tokens, CSRF tokens and device cookies out of logs', async () => {
    await seedUser('ada@example.com');
    const lines: string[] = [];
    const logger = new JsonLogger((line) => {
      lines.push(line);
    });
    const consoleLines: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map((arg) => String(arg)).join(' '));
      }),
    );
    const app = await createTestApp({}, { clock, passwordHasher: hasher }, logger);
    try {
      const login = await api(app)
        .post('/api/v1/auth/login')
        .send({ email: 'ada@example.com', password: TEST_PASSWORD });
      expect(login.status).toBe(200);
      const pair = cookiePair(login, 'sf_session') ?? '';
      const sessionRaw = cookieValue(login, 'sf_session') ?? '';
      const deviceRaw = cookieValue(login, 'sf_device') ?? '';
      const csrf = (login.body as { csrfToken: string }).csrfToken;
      expect((await api(app).get('/api/v1/auth/me').set(cookieHeader(pair))).status).toBe(200);
      expect(
        (
          await api(app)
            .post('/api/v1/auth/logout')
            .set(cookieHeader(pair))
            .set('X-CSRF-Token', csrf)
        ).status,
      ).toBe(204);

      const allLogs = [...lines, ...consoleLines].join('\n');
      expect(lines.length).toBeGreaterThan(0);
      for (const secret of [
        TEST_PASSWORD,
        sessionRaw,
        csrf,
        deviceRaw,
        sha256Hex(sessionRaw),
        sha256Hex(csrf),
      ]) {
        expect(secret.length).toBeGreaterThan(5);
        expect(allLogs).not.toContain(secret);
      }
    } finally {
      await app.close();
      for (const spy of spies) spy.mockRestore();
    }
  });
});
