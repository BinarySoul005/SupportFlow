import { healthStatusSchema, problemDetailsSchema } from '@supportflow/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { envFor, testDatabaseUrl, unreachableDatabaseUrl } from '../helpers.js';

const silentLogger = new JsonLogger(() => {});

describe('health endpoints', () => {
  it('reports live without touching the database', async () => {
    const app = await createApp(envFor(unreachableDatabaseUrl), silentLogger);
    await app.init();
    try {
      const response = await request(app.getHttpServer()).get('/health/live');
      expect(response.status).toBe(200);
      expect(healthStatusSchema.parse(response.body)).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });

  it('reports ready when the database is reachable', async () => {
    const app = await createApp(envFor(testDatabaseUrl), silentLogger);
    await app.init();
    try {
      const response = await request(app.getHttpServer()).get('/health/ready');
      expect(response.status).toBe(200);
      expect(healthStatusSchema.parse(response.body)).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });

  it('returns 503 with the problem details shape when the database is unreachable', async () => {
    const app = await createApp(envFor(unreachableDatabaseUrl), silentLogger);
    await app.init();
    try {
      const response = await request(app.getHttpServer()).get('/health/ready');
      expect(response.status).toBe(503);
      const problem = problemDetailsSchema.parse(response.body);
      expect(problem.status).toBe(503);
      expect(problem.code).toBe('DATABASE_UNAVAILABLE');
      expect(problem.title).toBe('Database is unavailable');
      expect(problem.detail).toBe('Database is unavailable');
      expect(problem.errors).toEqual([]);
      expect(problem.requestId).toBe(response.headers['x-request-id']);
      expect(typeof problem.requestId).toBe('string');
    } finally {
      await app.close();
    }
  });
});
