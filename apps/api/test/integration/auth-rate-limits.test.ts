import { describe, expect, it, beforeAll, beforeEach } from 'vitest';
import {
  api,
  clearRateLimits,
  createTestApp,
  FakePasswordHasher,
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

describe('register and resend throttling', () => {
  const hasher = new FakePasswordHasher();

  beforeAll(async () => {
    await truncateAuth();
  });

  beforeEach(async () => {
    hasher.verifyCalls = 0;
    await truncateAuth();
    await clearRateLimits();
  });

  it('limits register to 3 per email per hour for unknown and known emails', async () => {
    await seedUser('known-reg@example.com');
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/register')
          .set('X-Forwarded-For', `203.0.113.${String(60 + i)}`)
          .send({ email: 'unknown-reg@example.com', password: TEST_PASSWORD, name: 'New' });
        expect(res.status).toBe(202);
      }
      const unknownFourth = await api(app)
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', '203.0.113.63')
        .send({ email: 'unknown-reg@example.com', password: TEST_PASSWORD, name: 'New' });
      expect(unknownFourth.status).toBe(429);
      expect((unknownFourth.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(Number(unknownFourth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      const unknownBlocked = normalizeProblem(unknownFourth.body);

      for (let i = 0; i < 3; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/register')
          .set('X-Forwarded-For', `203.0.113.${String(64 + i)}`)
          .send({ email: 'known-reg@example.com', password: TEST_PASSWORD, name: 'New' });
        expect(res.status).toBe(202);
      }
      const knownFourth = await api(app)
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', '203.0.113.67')
        .send({ email: 'known-reg@example.com', password: TEST_PASSWORD, name: 'New' });
      expect(knownFourth.status).toBe(429);
      expect(normalizeProblem(knownFourth.body)).toEqual(unknownBlocked);
    } finally {
      await app.close();
    }
  });

  it('limits register to 10 per IP per hour', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.70';
      for (let i = 0; i < 10; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/register')
          .set('X-Forwarded-For', ip)
          .send({ email: `ip-reg-${String(i)}@example.com`, password: TEST_PASSWORD, name: 'New' });
        expect(res.status).toBe(202);
      }
      const blocked = await api(app)
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', ip)
        .send({ email: 'ip-reg-10@example.com', password: TEST_PASSWORD, name: 'New' });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      const rows = await queryDb<{ c: string }>(
        "SELECT count(*)::text AS c FROM users WHERE email = 'ip-reg-10@example.com'",
      );
      expect(Number(rows[0]?.c ?? -1)).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('limits resend to 3 per email per 15 minutes for unknown and unverified emails', async () => {
    await seedUser('resend-known@example.com', TEST_PASSWORD, { verified: false });
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/resend-verification')
          .set('X-Forwarded-For', `203.0.113.${String(80 + i)}`)
          .send({ email: 'resend-unknown@example.com' });
        expect(res.status).toBe(202);
      }
      const unknownFourth = await api(app)
        .post('/api/v1/auth/resend-verification')
        .set('X-Forwarded-For', '203.0.113.83')
        .send({ email: 'resend-unknown@example.com' });
      expect(unknownFourth.status).toBe(429);
      expect((unknownFourth.body as { code: string }).code).toBe('RATE_LIMITED');

      for (let i = 0; i < 3; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/resend-verification')
          .set('X-Forwarded-For', `192.0.2.${String(80 + i)}`)
          .send({ email: 'resend-known@example.com' });
        expect(res.status).toBe(202);
      }
      const knownFourth = await api(app)
        .post('/api/v1/auth/resend-verification')
        .set('X-Forwarded-For', '192.0.2.83')
        .send({ email: 'resend-known@example.com' });
      expect(knownFourth.status).toBe(429);
      expect(normalizeProblem(knownFourth.body)).toEqual(normalizeProblem(unknownFourth.body));
    } finally {
      await app.close();
    }
  });

  it('limits resend to 10 per IP per 15 minutes', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const ip = '203.0.113.90';
      for (let i = 0; i < 10; i += 1) {
        const res = await api(app)
          .post('/api/v1/auth/resend-verification')
          .set('X-Forwarded-For', ip)
          .send({ email: `resend-ip-${String(i)}@example.com` });
        expect(res.status).toBe(202);
      }
      const blocked = await api(app)
        .post('/api/v1/auth/resend-verification')
        .set('X-Forwarded-For', ip)
        .send({ email: 'resend-ip-10@example.com' });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
    } finally {
      await app.close();
    }
  });
});
