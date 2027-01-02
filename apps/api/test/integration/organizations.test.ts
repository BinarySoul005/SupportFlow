import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RESERVED_ORGANIZATION_SLUGS } from '@supportflow/contracts';
import {
  api,
  clearRateLimits,
  cookieHeader,
  cookiePair,
  createTestApp,
  FakePasswordHasher,
  loginRequest,
  migratorUrl,
  queryDb,
  queryTenant,
  seedMembership,
  seedOrganization,
  seedUser,
  TEST_PASSWORD,
  truncateTenancy,
} from '../auth-test-utils.js';
import { TEST_ORIGIN } from '../helpers.js';

const adminDatabaseUrl =
  process.env.ADMIN_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/supportflow';

interface OrganizationBody {
  id: string;
  name: string;
  slug: string;
  aiEnabled: boolean;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

interface MembershipRow {
  id: string;
  user_id: string;
  role: string;
  status: string;
}

interface AuthenticatedAgent {
  userId: string;
  cookie: string;
  csrf: string;
}

let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String((ipCounter % 200) + 1)}`;
}

function normalizeProblem(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const record = { ...(body as Record<string, unknown>) };
  delete record.requestId;
  return record;
}

async function loginAgent(
  app: INestApplication<Server>,
  email: string,
  options: { verified?: boolean } = {},
): Promise<AuthenticatedAgent> {
  const userId = await seedUser(email, TEST_PASSWORD, options);
  const res = await loginRequest(app, email, TEST_PASSWORD).set('X-Forwarded-For', nextIp());
  expect(res.status).toBe(200);
  const cookie = cookiePair(res, 'sf_session') ?? '';
  const body = res.body as { csrfToken: string };
  return { userId, cookie, csrf: body.csrfToken };
}

function postOrg(
  app: INestApplication<Server>,
  auth: AuthenticatedAgent,
  body: Record<string, unknown>,
  ip: string = nextIp(),
) {
  return api(app)
    .post('/api/v1/orgs')
    .set(cookieHeader(auth.cookie))
    .set('X-CSRF-Token', auth.csrf)
    .set('X-Forwarded-For', ip)
    .send(body);
}

function getOrg(app: INestApplication<Server>, auth: AuthenticatedAgent, orgId: string) {
  return api(app).get(`/api/v1/orgs/${orgId}`).set(cookieHeader(auth.cookie));
}

function patchOrg(
  app: INestApplication<Server>,
  auth: AuthenticatedAgent,
  orgId: string,
  body: Record<string, unknown>,
) {
  return api(app)
    .patch(`/api/v1/orgs/${orgId}`)
    .set(cookieHeader(auth.cookie))
    .set('X-CSRF-Token', auth.csrf)
    .send(body);
}

describe('organizations, memberships and tenant guard', () => {
  let hasher: FakePasswordHasher;

  beforeAll(async () => {
    await truncateTenancy();
  });

  beforeEach(async () => {
    hasher = new FakePasswordHasher();
    await truncateTenancy();
    await clearRateLimits();
  });

  it('creates an organization with the creator as owner and lists it in /me', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'owner@example.com');
      const other = await loginAgent(app, 'other@example.com');
      const slug = `acme-${randomUUID().slice(0, 8)}`;

      const created = await postOrg(app, owner, { name: 'Acme Support', slug });
      expect(created.status).toBe(201);
      const organization = created.body as OrganizationBody;
      expect(organization.name).toBe('Acme Support');
      expect(organization.slug).toBe(slug);
      expect(organization.aiEnabled).toBe(true);
      expect(organization.settings).toEqual({});
      expect(organization.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(Date.parse(organization.createdAt)).not.toBeNaN();
      expect(Date.parse(organization.updatedAt)).not.toBeNaN();

      const read = await getOrg(app, owner, organization.id);
      expect(read.status).toBe(200);
      expect(read.body).toEqual(created.body);

      const memberships = await queryTenant<MembershipRow>(
        organization.id,
        'SELECT id, user_id, role, status FROM memberships WHERE organization_id = $1',
        [organization.id],
      );
      expect(memberships).toHaveLength(1);
      expect(memberships[0]?.user_id).toBe(owner.userId);
      expect(memberships[0]?.role).toBe('owner');
      expect(memberships[0]?.status).toBe('active');

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(owner.cookie));
      expect(me.status).toBe(200);
      const meBody = me.body as {
        memberships: Array<{ organizationId: string; role: string }>;
      };
      expect(meBody.memberships).toEqual([{ organizationId: organization.id, role: 'owner' }]);

      const otherMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(other.cookie));
      expect((otherMe.body as { memberships: unknown[] }).memberships).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('rolls back the organization when the owner membership insert fails', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    const client = new Client({ connectionString: migratorUrl });
    await client.connect();
    try {
      await client.query(
        "CREATE OR REPLACE FUNCTION public._t104_fail_membership_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced membership insert failure'; END; $$",
      );
      await client.query(
        'CREATE TRIGGER _t104_fail_membership_insert BEFORE INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION public._t104_fail_membership_insert()',
      );

      const owner = await loginAgent(app, 'rollback-owner@example.com');
      const slug = `rollback-${randomUUID().slice(0, 8)}`;
      const res = await postOrg(app, owner, { name: 'Rollback Org', slug });
      expect(res.status).toBe(500);

      const admin = new Client({ connectionString: adminDatabaseUrl });
      await admin.connect();
      try {
        const rows = await admin.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM organizations WHERE slug = $1',
          [slug],
        );
        expect(rows.rows[0]?.count).toBe(0);
      } finally {
        await admin.end();
      }

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(owner.cookie));
      expect((me.body as { memberships: unknown[] }).memberships).toEqual([]);
    } finally {
      await client.query(
        'DROP TRIGGER IF EXISTS _t104_fail_membership_insert ON memberships',
      );
      await client.query('DROP FUNCTION IF EXISTS public._t104_fail_membership_insert()');
      await client.end();
      await app.close();
    }
  });

  it('requires a session, a CSRF token and an allowed Origin for organization writes', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'csrf@example.com');
      const server = app.getHttpServer();

      const noSession = await api(app).post('/api/v1/orgs').send({ name: 'Nope', slug: 'nope-org' });
      expect(noSession.status).toBe(401);
      expect((noSession.body as { code: string }).code).toBe('UNAUTHENTICATED');

      const noCsrf = await api(app)
        .post('/api/v1/orgs')
        .set(cookieHeader(owner.cookie))
        .send({ name: 'Nope', slug: 'nope-org' });
      expect(noCsrf.status).toBe(403);
      expect((noCsrf.body as { code: string }).code).toBe('CSRF_TOKEN_INVALID');

      const noOrigin = await request(server)
        .post('/api/v1/orgs')
        .set('Cookie', owner.cookie)
        .set('X-CSRF-Token', owner.csrf)
        .send({ name: 'Nope', slug: 'nope-org' });
      expect(noOrigin.status).toBe(403);
      expect((noOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');

      const evilOrigin = await request(server)
        .post('/api/v1/orgs')
        .set('Origin', 'http://evil.example')
        .set('Cookie', owner.cookie)
        .set('X-CSRF-Token', owner.csrf)
        .send({ name: 'Nope', slug: 'nope-org' });
      expect(evilOrigin.status).toBe(403);
      expect((evilOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(owner.cookie));
      expect((me.body as { memberships: unknown[] }).memberships).toEqual([]);

      const created = await postOrg(app, owner, { name: 'Real', slug: 'real-org' });
      expect(created.status).toBe(201);
      const orgId = (created.body as OrganizationBody).id;

      const patchNoCsrf = await api(app)
        .patch(`/api/v1/orgs/${orgId}`)
        .set(cookieHeader(owner.cookie))
        .send({ name: 'Changed' });
      expect(patchNoCsrf.status).toBe(403);
      expect((patchNoCsrf.body as { code: string }).code).toBe('CSRF_TOKEN_INVALID');

      const patchNoOrigin = await request(server)
        .patch(`/api/v1/orgs/${orgId}`)
        .set('Cookie', owner.cookie)
        .set('X-CSRF-Token', owner.csrf)
        .send({ name: 'Changed' });
      expect(patchNoOrigin.status).toBe(403);
      expect((patchNoOrigin.body as { code: string }).code).toBe('CSRF_ORIGIN_REJECTED');

      const unchanged = await getOrg(app, owner, orgId);
      expect((unchanged.body as OrganizationBody).name).toBe('Real');
    } finally {
      await app.close();
    }
  });

  it('rejects an unverified or disabled account when creating an organization', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const unverified = await loginAgent(app, 'unverified-org@example.com');
      await queryDb('UPDATE users SET email_verified_at = NULL WHERE id = $1', [unverified.userId]);
      const unverifiedCreate = await postOrg(app, unverified, {
        name: 'Unverified',
        slug: 'unverified-org',
      });
      expect(unverifiedCreate.status).toBe(403);
      expect((unverifiedCreate.body as { code: string }).code).toBe('EMAIL_NOT_VERIFIED');

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(unverified.cookie));
      expect((me.body as { memberships: unknown[] }).memberships).toEqual([]);

      const disabled = await loginAgent(app, 'disabled-org@example.com');
      await queryDb('UPDATE users SET disabled_at = now() WHERE id = $1', [disabled.userId]);
      const disabledCreate = await postOrg(app, disabled, {
        name: 'Disabled',
        slug: 'disabled-org',
      });
      expect(disabledCreate.status).toBe(401);
      expect((disabledCreate.body as { code: string }).code).toBe('UNAUTHENTICATED');
    } finally {
      await app.close();
    }
  });

  it('validates slug rules and rejects reserved slugs with 422', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'slug@example.com');
      const invalidSlugs = [
        'ab',
        'a'.repeat(64),
        'Acme',
        'acme corp',
        'acme--corp',
        '-acme',
        'acme-',
        'acme_corp',
      ];
      for (const slug of invalidSlugs) {
        const res = await postOrg(app, owner, { name: 'Bad Slug', slug });
        expect(res.status, slug).toBe(400);
        expect((res.body as { code: string }).code).toBe('VALIDATION_ERROR');
      }

      for (const reserved of RESERVED_ORGANIZATION_SLUGS) {
        const res = await postOrg(app, owner, { name: 'Reserved', slug: reserved });
        expect(res.status, reserved).toBe(422);
        expect((res.body as { code: string }).code).toBe('SLUG_RESERVED');
      }

      const emptyName = await postOrg(app, owner, { name: '', slug: 'valid-slug' });
      expect(emptyName.status).toBe(400);
      const missingName = await postOrg(app, owner, { slug: 'valid-slug' });
      expect(missingName.status).toBe(400);

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(owner.cookie));
      expect((me.body as { memberships: unknown[] }).memberships).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('returns 409 SLUG_TAKEN for a duplicate slug and allows only one of two concurrent creates', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const first = await loginAgent(app, 'first-slug@example.com');
      const second = await loginAgent(app, 'second-slug@example.com');
      const slug = `taken-${randomUUID().slice(0, 8)}`;

      const created = await postOrg(app, first, { name: 'First', slug });
      expect(created.status).toBe(201);
      const duplicate = await postOrg(app, second, { name: 'Second', slug });
      expect(duplicate.status).toBe(409);
      expect((duplicate.body as { code: string }).code).toBe('SLUG_TAKEN');

      const raceSlug = `race-${randomUUID().slice(0, 8)}`;
      const responses = await Promise.all([
        postOrg(app, first, { name: 'Race One', slug: raceSlug }),
        postOrg(app, second, { name: 'Race Two', slug: raceSlug }),
      ]);
      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      const conflict = responses.find((res) => res.status === 409);
      expect((conflict?.body as { code: string }).code).toBe('SLUG_TAKEN');

      const firstMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(first.cookie));
      const secondMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(second.cookie));
      const winner = (created.body as OrganizationBody).id;
      const firstMemberships = (firstMe.body as { memberships: Array<{ organizationId: string }> })
        .memberships;
      const secondMemberships = (
        secondMe.body as { memberships: Array<{ organizationId: string }> }
      ).memberships;
      expect(firstMemberships).toContainEqual({ organizationId: winner, role: 'owner' });
      expect(firstMemberships).toHaveLength(2);
      expect(secondMemberships).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('enforces the organization creation rate limit per user and per IP', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const user = await loginAgent(app, 'create-limit@example.com');
      for (let i = 0; i < 5; i += 1) {
        const res = await postOrg(app, user, { name: `Org ${String(i)}`, slug: `limit-${String(i)}` });
        expect(res.status).toBe(201);
      }
      const blocked = await postOrg(app, user, { name: 'Org 5', slug: 'limit-5' });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(user.cookie));
      expect((me.body as { memberships: unknown[] }).memberships).toHaveLength(5);

      const sharedIp = '198.51.100.55';
      const ipUsers = await Promise.all([
        loginAgent(app, 'ip-user-a@example.com'),
        loginAgent(app, 'ip-user-b@example.com'),
        loginAgent(app, 'ip-user-c@example.com'),
        loginAgent(app, 'ip-user-d@example.com'),
      ]);
      const counts = [4, 4, 2];
      for (let userIndex = 0; userIndex < counts.length; userIndex += 1) {
        const agent = ipUsers[userIndex];
        if (agent === undefined) throw new Error('Missing agent');
        const count = counts[userIndex] ?? 0;
        for (let i = 0; i < count; i += 1) {
          const res = await postOrg(
            app,
            agent,
            { name: `IP Org ${String(userIndex)}-${String(i)}`, slug: `ip-${String(userIndex)}-${String(i)}` },
            sharedIp,
          );
          expect(res.status).toBe(201);
        }
      }
      const lastUser = ipUsers[3];
      const ipBlocked = await postOrg(
        app,
        lastUser,
        { name: 'IP Org blocked', slug: 'ip-blocked' },
        sharedIp,
      );
      expect(ipBlocked.status).toBe(429);
      expect((ipBlocked.body as { code: string }).code).toBe('RATE_LIMITED');
      expect(Number(ipBlocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      const lastMe = await api(app).get('/api/v1/auth/me').set(cookieHeader(lastUser.cookie));
      expect((lastMe.body as { memberships: unknown[] }).memberships).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('returns 503 RATE_LIMIT_UNAVAILABLE and creates nothing when Redis is down', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    let owner: AuthenticatedAgent;
    try {
      owner = await loginAgent(app, 'redis-down@example.com');
    } finally {
      await app.close();
    }
    const degraded = await createTestApp(
      { REDIS_URL: 'redis://127.0.0.1:1/0' },
      { passwordHasher: hasher },
    );
    try {
      const res = await postOrg(degraded, owner, { name: 'No Redis', slug: 'no-redis' });
      expect(res.status).toBe(503);
      expect((res.body as { code: string }).code).toBe('RATE_LIMIT_UNAVAILABLE');
      const me = await api(degraded).get('/api/v1/auth/me').set(cookieHeader(owner.cookie));
      expect(me.status).toBe(200);
      expect((me.body as { memberships: unknown[] }).memberships).toEqual([]);
    } finally {
      await degraded.close();
    }
  });

  it('returns the same 404 for non-members, missing organizations, invalid ids and suspended members', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'guard-owner@example.com');
      const outsider = await loginAgent(app, 'guard-outsider@example.com');
      const suspended = await loginAgent(app, 'guard-suspended@example.com');
      const created = await postOrg(app, owner, { name: 'Guard Org', slug: 'guard-org' });
      expect(created.status).toBe(201);
      const orgId = (created.body as OrganizationBody).id;
      const outsiderOrg = await seedOrganization('outsider-org');
      await seedMembership(outsiderOrg.id, outsider.userId, 'owner');
      await seedMembership(orgId, suspended.userId, 'agent', 'suspended');

      const nonMember = await getOrg(app, outsider, orgId);
      expect(nonMember.status).toBe(404);
      expect((nonMember.body as { code: string }).code).toBe('ORGANIZATION_NOT_FOUND');

      const missing = await getOrg(app, owner, randomUUID());
      expect(missing.status).toBe(404);

      const invalid = await getOrg(app, owner, 'not-a-uuid');
      expect(invalid.status).toBe(404);

      const suspendedRead = await getOrg(app, suspended, orgId);
      expect(suspendedRead.status).toBe(404);

      for (const response of [missing, invalid, suspendedRead]) {
        expect(normalizeProblem(response.body)).toEqual(normalizeProblem(nonMember.body));
      }

      const nonMemberPatch = await patchOrg(app, outsider, orgId, { name: 'Hijacked' });
      expect(nonMemberPatch.status).toBe(404);
      expect(normalizeProblem(nonMemberPatch.body)).toEqual(normalizeProblem(nonMember.body));

      const suspendedPatch = await patchOrg(app, suspended, orgId, { name: 'Hijacked' });
      expect(suspendedPatch.status).toBe(404);
      expect(normalizeProblem(suspendedPatch.body)).toEqual(normalizeProblem(nonMember.body));

      const owned = await getOrg(app, outsider, outsiderOrg.id);
      expect(owned.status).toBe(200);

      const unchanged = await getOrg(app, owner, orgId);
      expect((unchanged.body as OrganizationBody).name).toBe('Guard Org');
    } finally {
      await app.close();
    }
  });

  it('uses only the organization id from the URL and ignores header, query and body values', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'url-owner@example.com');
      const outsider = await loginAgent(app, 'url-outsider@example.com');
      const orgA = await seedOrganization('url-org-a', 'Org A');
      const orgB = await seedOrganization('url-org-b', 'Org B');
      const orgC = await seedOrganization('url-org-c', 'Org C');
      await seedMembership(orgA.id, owner.userId, 'owner');
      await seedMembership(orgB.id, owner.userId, 'admin');
      await seedMembership(orgC.id, outsider.userId, 'owner');

      const readA = await api(app)
        .get(`/api/v1/orgs/${orgA.id}?orgId=${orgB.id}`)
        .set(cookieHeader(owner.cookie))
        .set('X-Organization-Id', orgB.id)
        .set('X-Org-Id', orgB.id);
      expect(readA.status).toBe(200);
      expect((readA.body as OrganizationBody).id).toBe(orgA.id);

      const readB = await api(app)
        .get(`/api/v1/orgs/${orgB.id}?orgId=${orgA.id}`)
        .set(cookieHeader(owner.cookie))
        .set('X-Organization-Id', orgA.id);
      expect(readB.status).toBe(200);
      expect((readB.body as OrganizationBody).id).toBe(orgB.id);

      const outsiderRead = await api(app)
        .get(`/api/v1/orgs/${orgA.id}?orgId=${orgC.id}`)
        .set(cookieHeader(outsider.cookie))
        .set('X-Organization-Id', orgC.id);
      expect(outsiderRead.status).toBe(404);

      const updateA = await api(app)
        .patch(`/api/v1/orgs/${orgA.id}?orgId=${orgB.id}`)
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', owner.cookie)
        .set('X-CSRF-Token', owner.csrf)
        .set('X-Organization-Id', orgB.id)
        .send({ name: 'Org A renamed' });
      expect(updateA.status).toBe(200);
      expect((updateA.body as OrganizationBody).name).toBe('Org A renamed');

      const bodySwitch = await patchOrg(app, owner, orgA.id, {
        name: 'Body Switch',
        organizationId: orgB.id,
      });
      expect(bodySwitch.status).toBe(400);
      expect((bodySwitch.body as { code: string }).code).toBe('VALIDATION_ERROR');

      const orgBRead = await getOrg(app, owner, orgB.id);
      expect((orgBRead.body as OrganizationBody).name).toBe('Org B');
      const orgARows = await queryTenant<{ name: string }>(
        orgA.id,
        'SELECT name FROM organizations WHERE id = $1',
        [orgA.id],
      );
      expect(orgARows[0]?.name).toBe('Org A renamed');
    } finally {
      await app.close();
    }
  });

  it('allows agents to read organizations and limits updates to owners and admins', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const org = await seedOrganization('roles-org', 'Roles Org');
      const owner = await loginAgent(app, 'role-owner@example.com');
      const admin = await loginAgent(app, 'role-admin@example.com');
      const agent = await loginAgent(app, 'role-agent@example.com');
      const outsider = await loginAgent(app, 'role-outsider@example.com');
      await seedMembership(org.id, owner.userId, 'owner');
      await seedMembership(org.id, admin.userId, 'admin');
      await seedMembership(org.id, agent.userId, 'agent');
      await seedMembership(org.id, outsider.userId, 'agent', 'suspended');

      const agentRead = await getOrg(app, agent, org.id);
      expect(agentRead.status).toBe(200);

      const ownerPatch = await patchOrg(app, owner, org.id, { name: 'Owner Edit' });
      expect(ownerPatch.status).toBe(200);
      expect((ownerPatch.body as OrganizationBody).name).toBe('Owner Edit');

      const agentPatch = await patchOrg(app, agent, org.id, { name: 'Agent Edit' });
      expect(agentPatch.status).toBe(403);
      expect((agentPatch.body as { code: string }).code).toBe('FORBIDDEN');

      const adminPatch = await patchOrg(app, admin, org.id, { aiEnabled: false });
      expect(adminPatch.status).toBe(200);
      expect((adminPatch.body as OrganizationBody).aiEnabled).toBe(false);
      expect((adminPatch.body as OrganizationBody).name).toBe('Owner Edit');

      const after = await getOrg(app, owner, org.id);
      expect((after.body as OrganizationBody).name).toBe('Owner Edit');
    } finally {
      await app.close();
    }
  });

  it('updates name, aiEnabled and settings and rejects invalid update bodies', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const owner = await loginAgent(app, 'patch@example.com');
      const created = await postOrg(app, owner, { name: 'Patch Org', slug: 'patch-org' });
      expect(created.status).toBe(201);
      const orgId = (created.body as OrganizationBody).id;

      const updated = await patchOrg(app, owner, orgId, {
        name: 'Patched Name',
        aiEnabled: false,
        settings: { brandColor: '#123456', nested: { values: [1, 2, 3] } },
      });
      expect(updated.status).toBe(200);
      const body = updated.body as OrganizationBody;
      expect(body.name).toBe('Patched Name');
      expect(body.aiEnabled).toBe(false);
      expect(body.settings).toEqual({ brandColor: '#123456', nested: { values: [1, 2, 3] } });

      const read = await getOrg(app, owner, orgId);
      expect(read.body).toEqual(updated.body);

      const stored = await queryTenant<{ settings: unknown; ai_enabled: boolean }>(
        orgId,
        'SELECT settings, ai_enabled FROM organizations WHERE id = $1',
        [orgId],
      );
      expect(stored[0]?.settings).toEqual({ brandColor: '#123456', nested: { values: [1, 2, 3] } });
      expect(stored[0]?.ai_enabled).toBe(false);

      const invalidBodies: Record<string, unknown>[] = [
        {},
        { name: '' },
        { settings: 'not-an-object' },
        { settings: [1, 2, 3] },
        { aiEnabled: 'yes' },
        { slug: 'new-slug' },
        { id: randomUUID() },
      ];
      for (const invalid of invalidBodies) {
        const res = await patchOrg(app, owner, orgId, invalid);
        expect(res.status, JSON.stringify(invalid)).toBe(400);
        expect((res.body as { code: string }).code).toBe('VALIDATION_ERROR');
      }
    } finally {
      await app.close();
    }
  });

  it('keeps concurrent tenant requests separate', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const multi = await loginAgent(app, 'concurrent-multi@example.com');
      const other = await loginAgent(app, 'concurrent-other@example.com');
      const createdA = await postOrg(app, multi, { name: 'Concurrent A', slug: 'concurrent-a' });
      const createdB = await postOrg(app, multi, { name: 'Concurrent B', slug: 'concurrent-b' });
      const createdC = await postOrg(app, other, { name: 'Concurrent C', slug: 'concurrent-c' });
      expect(createdA.status).toBe(201);
      expect(createdB.status).toBe(201);
      expect(createdC.status).toBe(201);
      const orgA = (createdA.body as OrganizationBody).id;
      const orgB = (createdB.body as OrganizationBody).id;
      const orgC = (createdC.body as OrganizationBody).id;

      const requests = Array.from({ length: 40 }, (_, index) => {
        if (index % 5 === 4) {
          return getOrg(app, multi, orgC).then((res) => ({ expected: null, res }));
        }
        const expected = index % 2 === 0 ? orgA : orgB;
        return getOrg(app, multi, expected).then((res) => ({ expected, res }));
      });
      const results = await Promise.all(requests);
      for (const { expected, res } of results) {
        if (expected === null) {
          expect(res.status).toBe(404);
        } else {
          expect(res.status).toBe(200);
          expect((res.body as OrganizationBody).id).toBe(expected);
        }
      }

      const otherRead = await getOrg(app, other, orgC);
      expect((otherRead.body as OrganizationBody).id).toBe(orgC);
    } finally {
      await app.close();
    }
  });

  it('lists only the active memberships of the session user in /auth/me', async () => {
    const app = await createTestApp({}, { passwordHasher: hasher });
    try {
      const user = await loginAgent(app, 'me-memberships@example.com');
      const activeA = await seedOrganization('me-active-a', 'Active A');
      const activeB = await seedOrganization('me-active-b', 'Active B');
      const suspendedOrg = await seedOrganization('me-suspended', 'Suspended');
      const foreignOrg = await seedOrganization('me-foreign', 'Foreign');
      await seedMembership(activeA.id, user.userId, 'owner');
      await seedMembership(activeB.id, user.userId, 'agent');
      await seedMembership(suspendedOrg.id, user.userId, 'admin', 'suspended');
      const foreignMembership = await seedMembership(foreignOrg.id, user.userId, 'owner', 'suspended');

      const me = await api(app).get('/api/v1/auth/me').set(cookieHeader(user.cookie));
      expect(me.status).toBe(200);
      const body = me.body as {
        memberships: Array<{ organizationId: string; role: string }>;
      };
      expect(body.memberships).toHaveLength(2);
      expect(body.memberships).toEqual(
        expect.arrayContaining([
          { organizationId: activeA.id, role: 'owner' },
          { organizationId: activeB.id, role: 'agent' },
        ]),
      );
      expect(body.memberships.some((item) => item.organizationId === suspendedOrg.id)).toBe(false);
      expect(body.memberships.some((item) => item.organizationId === foreignOrg.id)).toBe(false);
      expect(foreignMembership.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
