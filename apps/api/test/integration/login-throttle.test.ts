import { describe, expect, it, beforeAll, beforeEach } from 'vitest';
import {
  api,
  clearRateLimits,
  cookiePair,
  cookieValue,
  createTestApp,
  FakePasswordHasher,
  getClosedPort,
  loginRequest,
  queryDb,
  seedUser,
  TEST_PASSWORD,
  truncateAuth,
} from '../auth-test-utils.js';

function normalizeProblem(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const record = { ...(body as Record<string, unknown>) };
  delete record.requestId;
  return record;
}

describe('login throttling and known-device cookies', () => {
  const hasher = new FakePasswordHasher();

  beforeAll(async () => {
    await truncateAuth();
  });

  beforeEach(async () => {
    hasher.verifyCalls = 0;
    hasher.delayMs = 0;
    await truncateAuth();
    await clearRateLimits();
  });

  it('limits failures per email and IP to 5 per 15 minutes, then even a correct password gets 429', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.10';
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          ip,
        );
        expect(res.status).toBe(401);
      }
      expect(hasher.verifyCalls).toBe(5);

      const blocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        ip,
      );
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      const retryAfter = Number(blocked.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(900);
      expect(hasher.verifyCalls).toBe(5);

      const otherIp = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.11',
      );
      expect(otherIp.status).toBe(200);
      expect(hasher.verifyCalls).toBe(6);
    } finally {
      await app.close();
    }
  });

  it('limits login failures per IP across all emails to 20 per 15 minutes, then even a correct password gets 429', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.60';
      for (let i = 1; i <= 20; i += 1) {
        const res = await loginRequest(app, `user${String(i)}@example.com`, 'wrong-password').set(
          'X-Forwarded-For',
          ip,
        );
        expect(res.status).toBe(401);
      }
      expect(hasher.verifyCalls).toBe(20);

      const blocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        ip,
      );
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      const retryAfter = Number(blocked.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(900);
      expect(hasher.verifyCalls).toBe(20);

      const otherIp = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.61',
      );
      expect(otherIp.status).toBe(200);
      expect(hasher.verifyCalls).toBe(21);
    } finally {
      await app.close();
    }
  });

  it('counts the per-IP limit atomically before password checks across emails', async () => {
    hasher.delayMs = 25;
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.70';
      const responses = await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          loginRequest(app, `user${String(index)}@example.com`, 'wrong-password').set(
            'X-Forwarded-For',
            ip,
          ),
        ),
      );
      const statuses = responses.map((res) => res.status);
      expect(statuses.filter((status) => status === 401)).toHaveLength(20);
      expect(statuses.filter((status) => status === 429)).toHaveLength(30);
      expect(statuses.filter((status) => status === 200)).toHaveLength(0);
      expect(hasher.verifyCalls).toBe(20);
    } finally {
      await app.close();
    }
  });

  it('50 parallel wrong guesses from one IP cause at most 5 password checks', async () => {
    await seedUser('ada@example.com');
    hasher.delayMs = 25;
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.20';
      const responses = await Promise.all(
        Array.from({ length: 50 }, () =>
          loginRequest(app, 'ada@example.com', 'wrong-password').set('X-Forwarded-For', ip),
        ),
      );
      const statuses = responses.map((res) => res.status);
      expect(statuses.filter((status) => status === 401)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(45);
      expect(statuses.filter((status) => status === 200)).toHaveLength(0);
      expect(hasher.verifyCalls).toBeLessThanOrEqual(5);
      expect(hasher.verifyCalls).toBe(5);
      const rows = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(rows[0]?.c ?? -1)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('many IPs cannot get past the 50 failures per hour account ceiling, even with the correct password', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      for (let i = 1; i <= 50; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }
      expect(hasher.verifyCalls).toBe(50);

      const blocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '198.51.100.51',
      );
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(hasher.verifyCalls).toBe(50);
      const rows = await queryDb<{ c: string }>('SELECT count(*)::text AS c FROM sessions');
      expect(Number(rows[0]?.c ?? -1)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('lets the victim known device log in over the account ceiling, with its own 5 failures per 15 minutes limit', async () => {
    const userId = await seedUser('ada@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const firstLogin = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.200',
      );
      expect(firstLogin.status).toBe(200);
      const device = cookieValue(firstLogin, 'sf_device');
      expect(device).toBeDefined();
      const firstDevice = device ?? '';

      for (let i = 1; i <= 50; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }
      hasher.verifyCalls = 0;

      const noDevice = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.201',
      );
      expect(noDevice.status).toBe(429);
      expect(hasher.verifyCalls).toBe(0);

      const withDevice = await loginRequest(app, 'ada@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.202')
        .set('Cookie', `sf_device=${firstDevice}`);
      expect(withDevice.status).toBe(200);
      expect(hasher.verifyCalls).toBe(1);
      const rotatedDevice = cookieValue(withDevice, 'sf_device') ?? '';
      expect(rotatedDevice.length).toBeGreaterThan(0);

      for (let i = 1; i <= 5; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password')
          .set('X-Forwarded-For', `192.0.2.${String(i)}`)
          .set('Cookie', `sf_device=${rotatedDevice}`);
        expect(res.status).toBe(401);
      }
      expect(hasher.verifyCalls).toBe(6);

      const deviceBlocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '192.0.2.6')
        .set('Cookie', `sf_device=${rotatedDevice}`);
      expect(deviceBlocked.status).toBe(429);
      expect((deviceBlocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(hasher.verifyCalls).toBe(6);

      const sessions = await queryDb<{ c: string }>(
        'SELECT count(*)::text AS c FROM sessions WHERE user_id = $1',
        [userId],
      );
      expect(Number(sessions[0]?.c ?? -1)).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('does not let a forged or another user device cookie bypass the account ceiling', async () => {
    const victimId = await seedUser('victim@example.com');
    await seedUser('attacker@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const attackerLogin = await loginRequest(app, 'attacker@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.250',
      );
      expect(attackerLogin.status).toBe(200);
      const attackerDevice = cookieValue(attackerLogin, 'sf_device') ?? '';
      expect(attackerDevice.length).toBeGreaterThan(0);

      for (let i = 1; i <= 50; i += 1) {
        const res = await loginRequest(app, 'victim@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }
      hasher.verifyCalls = 0;

      const parts = attackerDevice.split('.');
      const forgedVictimId = [victimId, parts[1], parts[2], parts[3], parts[4]].join('.');
      const signature = parts[4] ?? '';
      const tamperedSignature = [
        parts[0],
        parts[1],
        parts[2],
        parts[3],
        `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`,
      ].join('.');

      const attempts = [
        { label: 'other user cookie', device: attackerDevice, ip: '192.0.2.10' },
        { label: 'forged user id', device: forgedVictimId, ip: '192.0.2.11' },
        { label: 'tampered signature', device: tamperedSignature, ip: '192.0.2.12' },
        { label: 'garbage', device: 'garbage', ip: '192.0.2.13' },
      ];
      for (const attempt of attempts) {
        const res = await loginRequest(app, 'victim@example.com', TEST_PASSWORD)
          .set('X-Forwarded-For', attempt.ip)
          .set('Cookie', `sf_device=${attempt.device}`);
        expect(res.status, attempt.label).toBe(429);
        expect((res.body as { code: string }).code).toBe('RATE_LIMITED');
      }
      expect(hasher.verifyCalls).toBe(0);

      const attackerAgain = await loginRequest(app, 'attacker@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '192.0.2.20')
        .set('Cookie', `sf_device=${attackerDevice}`);
      expect(attackerAgain.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('treats unknown and known emails the same at the email/IP limit and the account ceiling', async () => {
    await seedUser('known@example.com');
    await seedUser('known2@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      hasher.verifyCalls = 0;
      for (let i = 0; i < 5; i += 1) {
        const res = await loginRequest(app, 'known@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          '203.0.113.30',
        );
        expect(res.status).toBe(401);
      }
      const knownPairBlocked = await loginRequest(app, 'known@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.30',
      );
      expect(hasher.verifyCalls).toBe(5);

      hasher.verifyCalls = 0;
      for (let i = 0; i < 5; i += 1) {
        const res = await loginRequest(app, 'missing@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          '203.0.113.31',
        );
        expect(res.status).toBe(401);
      }
      const unknownPairBlocked = await loginRequest(app, 'missing@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '203.0.113.31',
      );
      expect(hasher.verifyCalls).toBe(5);

      expect(knownPairBlocked.status).toBe(429);
      expect(unknownPairBlocked.status).toBe(429);
      expect(normalizeProblem(unknownPairBlocked.body)).toEqual(
        normalizeProblem(knownPairBlocked.body),
      );

      for (let i = 1; i <= 50; i += 1) {
        const knownRes = await loginRequest(app, 'known2@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.101.${String(i)}`,
        );
        expect(knownRes.status).toBe(401);
        const unknownRes = await loginRequest(app, 'missing2@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.102.${String(i)}`,
        );
        expect(unknownRes.status).toBe(401);
      }
      hasher.verifyCalls = 0;
      const knownCeilingBlocked = await loginRequest(app, 'known2@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.40')
        .set('Cookie', 'sf_device=garbage');
      const unknownCeilingBlocked = await loginRequest(app, 'missing2@example.com', TEST_PASSWORD)
        .set('X-Forwarded-For', '203.0.113.41')
        .set('Cookie', 'sf_device=garbage');
      expect(knownCeilingBlocked.status).toBe(429);
      expect(unknownCeilingBlocked.status).toBe(429);
      expect(normalizeProblem(unknownCeilingBlocked.body)).toEqual(
        normalizeProblem(knownCeilingBlocked.body),
      );
      expect(hasher.verifyCalls).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('fails closed with 503 when Redis is unavailable, while session endpoints still work from PostgreSQL', async () => {
    await seedUser('ada@example.com');
    const working = await createTestApp({}, { passwordHasher: hasher });
    let pair: string | undefined;
    try {
      const login = await loginRequest(working, 'ada@example.com', TEST_PASSWORD);
      expect(login.status).toBe(200);
      pair = cookiePair(login, 'sf_session') ?? '';
    } finally {
      await working.close();
    }

    const closedPort = await getClosedPort();
    const app = await createTestApp(
      { REDIS_URL: `redis://127.0.0.1:${String(closedPort)}/0` },
      { passwordHasher: hasher },
    );
    try {
      hasher.verifyCalls = 0;
      const login = await loginRequest(app, 'ada@example.com', TEST_PASSWORD);
      expect(login.status).toBe(503);
      expect((login.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');
      expect(hasher.verifyCalls).toBe(0);

      const register = await api(app)
        .post('/api/v1/auth/register')
        .send({ email: 'new@example.com', password: TEST_PASSWORD, name: 'New' });
      expect(register.status).toBe(503);
      expect((register.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');

      const resend = await api(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'ada@example.com' });
      expect(resend.status).toBe(503);
      expect((resend.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');

      const me = await api(app).get('/api/v1/auth/me').set('Cookie', pair);
      expect(me.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('ignores X-Forwarded-For when the peer is not a trusted proxy', async () => {
    await seedUser('ada@example.com');
    const app = await createTestApp(
      { TRUSTED_PROXY_IPS: '203.0.113.1' },
      { passwordHasher: hasher },
    );
    try {
      for (let i = 1; i <= 5; i += 1) {
        const res = await loginRequest(app, 'ada@example.com', 'wrong-password').set(
          'X-Forwarded-For',
          `198.51.100.${String(i)}`,
        );
        expect(res.status).toBe(401);
      }
      const blocked = await loginRequest(app, 'ada@example.com', TEST_PASSWORD).set(
        'X-Forwarded-For',
        '198.51.100.6',
      );
      expect(blocked.status).toBe(429);
      expect(hasher.verifyCalls).toBe(5);
    } finally {
      await app.close();
    }
  });
});
