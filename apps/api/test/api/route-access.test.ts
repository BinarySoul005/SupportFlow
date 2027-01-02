import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { accessRuleSchema } from '@supportflow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { envFor, unreachableDatabaseUrl } from '../helpers.js';
import { discoverRoutes } from '../route-catalog.js';

describe('route access catalog', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    app = await createApp(envFor(unreachableDatabaseUrl), new JsonLogger(() => {}));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('discovers all controllers from application metadata', () => {
    const routes = discoverRoutes(app);
    expect(routes.length).toBeGreaterThan(0);
    const controllers = new Set(routes.map((route) => route.controller));
    expect(controllers.has('AuthController')).toBe(true);
    expect(controllers.has('HealthController')).toBe(true);
    expect(controllers.has('OrganizationsController')).toBe(true);
  });

  it('fails when any route has no access declaration', () => {
    const routes = discoverRoutes(app);
    const declared = routes.filter(
      (route) => accessRuleSchema.safeParse(route.declaredRule).success,
    );
    const undeclared = routes
      .filter((route) => !accessRuleSchema.safeParse(route.declaredRule).success)
      .map((route) => route.key);
    expect(undeclared).toEqual([]);
    expect(declared.length).toBe(routes.length);
  });
});
