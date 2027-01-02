import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clearRateLimits,
  cookiePair,
  createTestApp,
  FakePasswordHasher,
  loginRequest,
  seedMembership,
  seedOrganization,
  seedUser,
  TEST_PASSWORD,
  truncateTenancy,
} from '../auth-test-utils.js';
import { TEST_ORIGIN } from '../helpers.js';
import { discoverRoutes } from '../route-catalog.js';

const ACTORS = [
  'anonymous',
  'sessionOnly',
  'agent',
  'admin',
  'owner',
  'suspended',
  'otherOrg',
] as const;

type ActorName = (typeof ACTORS)[number];
type SignedInActor = Exclude<ActorName, 'anonymous'>;

const ACTOR_EMAILS: Readonly<Record<SignedInActor, string>> = {
  sessionOnly: 'matrix-session-only@example.com',
  agent: 'matrix-agent@example.com',
  admin: 'matrix-admin@example.com',
  owner: 'matrix-owner@example.com',
  suspended: 'matrix-suspended@example.com',
  otherOrg: 'matrix-other-org@example.com',
};

function allActors(status: number): Readonly<Record<ActorName, number>> {
  return {
    anonymous: status,
    sessionOnly: status,
    agent: status,
    admin: status,
    owner: status,
    suspended: status,
    otherOrg: status,
  };
}

const EXPECTED: Readonly<Record<string, Readonly<Record<ActorName, number>>>> = {
  'GET /health/live': allActors(200),
  'GET /health/ready': allActors(200),
  'POST /api/v1/auth/register': allActors(400),
  'POST /api/v1/auth/verify-email': allActors(400),
  'POST /api/v1/auth/resend-verification': allActors(400),
  'POST /api/v1/auth/password/forgot': allActors(400),
  'POST /api/v1/auth/password/reset': allActors(400),
  'POST /api/v1/auth/login': allActors(400),
  'POST /api/v1/auth/logout': {
    anonymous: 401,
    sessionOnly: 204,
    agent: 204,
    admin: 204,
    owner: 204,
    suspended: 204,
    otherOrg: 204,
  },
  'POST /api/v1/auth/logout-all': {
    anonymous: 401,
    sessionOnly: 204,
    agent: 204,
    admin: 204,
    owner: 204,
    suspended: 204,
    otherOrg: 204,
  },
  'GET /api/v1/auth/me': {
    anonymous: 401,
    sessionOnly: 200,
    agent: 200,
    admin: 200,
    owner: 200,
    suspended: 200,
    otherOrg: 200,
  },
  'POST /api/v1/orgs': {
    anonymous: 401,
    sessionOnly: 400,
    agent: 400,
    admin: 400,
    owner: 400,
    suspended: 400,
    otherOrg: 400,
  },
  'GET /api/v1/orgs/:orgId': {
    anonymous: 401,
    sessionOnly: 404,
    agent: 200,
    admin: 200,
    owner: 200,
    suspended: 404,
    otherOrg: 404,
  },
  'PATCH /api/v1/orgs/:orgId': {
    anonymous: 401,
    sessionOnly: 404,
    agent: 403,
    admin: 200,
    owner: 200,
    suspended: 404,
    otherOrg: 404,
  },
};

const EXPECTED_CODES: Readonly<Record<number, string>> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'ORGANIZATION_NOT_FOUND',
};

let ipCounter = 100;

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String((ipCounter % 200) + 1)}`;
}

describe('route access matrix', () => {
  const hasher = new FakePasswordHasher();
  let app: INestApplication<Server>;
  let targetOrgId: string;

  beforeAll(async () => {
    await truncateTenancy();
    await clearRateLimits();
    app = await createTestApp({}, { passwordHasher: hasher });

    const target = await seedOrganization('matrix-target', 'Matrix Target');
    const other = await seedOrganization('matrix-other', 'Matrix Other');
    targetOrgId = target.id;

    const sessionOnlyId = await seedUser(ACTOR_EMAILS.sessionOnly, TEST_PASSWORD);
    const agentId = await seedUser(ACTOR_EMAILS.agent, TEST_PASSWORD);
    const adminId = await seedUser(ACTOR_EMAILS.admin, TEST_PASSWORD);
    const ownerId = await seedUser(ACTOR_EMAILS.owner, TEST_PASSWORD);
    const suspendedId = await seedUser(ACTOR_EMAILS.suspended, TEST_PASSWORD);
    const otherOrgId = await seedUser(ACTOR_EMAILS.otherOrg, TEST_PASSWORD);

    expect(sessionOnlyId.length).toBeGreaterThan(0);
    await seedMembership(target.id, agentId, 'agent');
    await seedMembership(target.id, adminId, 'admin');
    await seedMembership(target.id, ownerId, 'owner');
    await seedMembership(target.id, suspendedId, 'agent', 'suspended');
    await seedMembership(other.id, otherOrgId, 'owner');
  });

  afterAll(async () => {
    await app.close();
  });

  async function sessionFor(actor: SignedInActor): Promise<{ cookie: string; csrf: string }> {
    const res = await loginRequest(app, ACTOR_EMAILS[actor], TEST_PASSWORD).set(
      'X-Forwarded-For',
      nextIp(),
    );
    expect(res.status).toBe(200);
    const cookie = cookiePair(res, 'sf_session') ?? '';
    const csrf = (res.body as { csrfToken: string }).csrfToken;
    return { cookie, csrf };
  }

  it('has an expected result for every discovered route and no extra rows', () => {
    const routes = discoverRoutes(app);
    const discoveredKeys = routes.map((route) => route.key).sort();
    expect(discoveredKeys).toEqual(Object.keys(EXPECTED).sort());
  });

  it('enforces the expected status for every route and actor', async () => {
    const routes = discoverRoutes(app);
    const server = app.getHttpServer();

    for (const route of routes) {
      const expectedRow = EXPECTED[route.key];
      expect(expectedRow, route.key).toBeDefined();
      if (expectedRow === undefined) {
        continue;
      }
      const path = route.path.replace(':orgId', targetOrgId);
      for (const actor of ACTORS) {
        const expectedStatus = expectedRow[actor];
        const base =
          route.method === 'GET'
            ? request(server).get(path)
            : route.method === 'POST'
              ? request(server).post(path).set('Origin', TEST_ORIGIN)
              : route.method === 'PATCH'
                ? request(server).patch(path).set('Origin', TEST_ORIGIN)
                : undefined;
        if (base === undefined) {
          throw new Error(`Unsupported method in matrix: ${route.method}`);
        }
        if (actor !== 'anonymous') {
          const session = await sessionFor(actor);
          base.set('Cookie', session.cookie).set('X-CSRF-Token', session.csrf);
        }
        const body =
          route.key === 'PATCH /api/v1/orgs/:orgId' ? { name: 'Matrix Update' } : {};
        const res = route.method === 'GET' ? await base : await base.send(body);
        const label = `${route.key} as ${actor}`;
        expect.soft(res.status, label).toBe(expectedStatus);
        const expectedCode = EXPECTED_CODES[expectedStatus];
        if (expectedCode !== undefined) {
          expect.soft((res.body as { code?: unknown }).code, label).toBe(expectedCode);
        }
      }
    }
  });
});
