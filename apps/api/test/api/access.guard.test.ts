import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCESS_METADATA_KEY, Access } from '../../src/access/access.decorator.js';
import { AccessGuard } from '../../src/access/access.guard.js';
import { SessionGuard } from '../../src/auth/session.guard.js';
import { APP_LOGGER, JsonLogger } from '../../src/common/logging/logger.js';
import { ProblemDetailsFilter } from '../../src/common/filters/problem-details.filter.js';
import { TenantGuard } from '../../src/organizations/tenant.guard.js';

@Controller('api/v1/test-access')
class MarkedController {
  @Get('allowed')
  @Access('Public')
  allowed(): { ok: boolean } {
    return { ok: true };
  }

  @Get('unmarked')
  unmarked(): { ok: boolean } {
    return { ok: true };
  }

  @Get('unknown')
  unknown(): { ok: boolean } {
    return { ok: true };
  }
}

describe('AccessGuard', () => {
  let app: INestApplication<Server>;
  const sessionCalls: string[] = [];
  const tenantCalls: string[] = [];

  beforeAll(async () => {
    Reflect.defineMetadata(ACCESS_METADATA_KEY, 'Public', MarkedController);
    const unknownHandler: unknown = Reflect.getOwnPropertyDescriptor(
      MarkedController.prototype,
      'unknown',
    )?.value;
    if (typeof unknownHandler !== 'function') {
      throw new Error('Expected unknown method');
    }
    Reflect.defineMetadata(ACCESS_METADATA_KEY, 'NotAnAccessRule', unknownHandler);
    const moduleRef = await Test.createTestingModule({
      controllers: [MarkedController],
      providers: [
        { provide: APP_LOGGER, useValue: new JsonLogger(() => {}) },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        {
          provide: SessionGuard,
          useValue: {
            canActivate: () => {
              sessionCalls.push('session');
              return Promise.resolve(true);
            },
          },
        },
        {
          provide: TenantGuard,
          useValue: {
            canActivate: () => {
              tenantCalls.push('tenant');
              return Promise.resolve(true);
            },
          },
        },
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('allows a method with an explicit Public declaration', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/test-access/allowed');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sessionCalls).toEqual([]);
    expect(tenantCalls).toEqual([]);
  });

  it('denies an unmarked method in a marked controller even when the class has metadata', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/test-access/unmarked');
    expect(res.status).toBe(403);
    expect((res.body as { code: string }).code).toBe('FORBIDDEN');
    expect(sessionCalls).toEqual([]);
    expect(tenantCalls).toEqual([]);
  });

  it('denies a method whose declaration is not a known rule', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/test-access/unknown');
    expect(res.status).toBe(403);
    expect((res.body as { code: string }).code).toBe('FORBIDDEN');
    expect(sessionCalls).toEqual([]);
    expect(tenantCalls).toEqual([]);
  });
});
