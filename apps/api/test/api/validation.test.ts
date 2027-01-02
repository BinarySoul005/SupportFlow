import 'reflect-metadata';
import type { Server } from 'node:http';
import { Body, Controller, Logger, Post } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { healthStatusSchema, problemDetailsSchema } from '@supportflow/contracts';
import type { HealthStatus } from '@supportflow/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access/access.decorator.js';
import { AppModule } from '../../src/app.module.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { ZodValidationPipe } from '../../src/common/pipes/zod-validation.pipe.js';
import { envFor, TEST_ORIGIN, unreachableDatabaseUrl } from '../helpers.js';

@Controller('probe')
class ProbeController {
  @Post('status')
  @Access('Public')
  status(@Body(new ZodValidationPipe(healthStatusSchema)) body: HealthStatus): HealthStatus {
    return body;
  }
}

async function createProbeApp(): Promise<INestApplication<Server>> {
  const logger = new JsonLogger(() => {});
  Logger.overrideLogger(logger);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(envFor(unreachableDatabaseUrl), logger)],
    controllers: [ProbeController],
  }).compile();
  const app = moduleRef.createNestApplication<INestApplication<Server>>();
  app.useLogger(logger);
  await app.init();
  return app;
}

describe('Zod validation pipe', () => {
  it('returns the standard error shape for an invalid body', async () => {
    const app = await createProbeApp();
    try {
      const response = await request(app.getHttpServer())
        .post('/probe/status')
        .set('Origin', TEST_ORIGIN)
        .send({ status: 'not-ok' });
      expect(response.status).toBe(400);
      const problem = problemDetailsSchema.parse(response.body);
      expect(problem.status).toBe(400);
      expect(problem.code).toBe('VALIDATION_ERROR');
      expect(problem.title).toBe('Validation failed');
      expect(problem.errors.length).toBeGreaterThan(0);
      expect(problem.requestId).toBe(response.headers['x-request-id']);
    } finally {
      await app.close();
    }
  });

  it('passes a valid body through', async () => {
    const app = await createProbeApp();
    try {
      const response = await request(app.getHttpServer())
        .post('/probe/status')
        .set('Origin', TEST_ORIGIN)
        .send({ status: 'ok' });
      expect(response.status).toBe(201);
      expect(healthStatusSchema.parse(response.body)).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });
});
