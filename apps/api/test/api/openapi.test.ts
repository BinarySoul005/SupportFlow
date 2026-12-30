import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { envFor, unreachableDatabaseUrl } from '../helpers.js';

function parseJson(text: string): unknown {
  return JSON.parse(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('OpenAPI document', () => {
  it('contains schemas generated from the contract schemas', async () => {
    const app = await createApp(envFor(unreachableDatabaseUrl), new JsonLogger(() => {}));
    await app.init();
    try {
      const response = await request(app.getHttpServer()).get('/docs-json');
      expect(response.status).toBe(200);
      const document = parseJson(response.text);
      expect(isRecord(document)).toBe(true);
      if (!isRecord(document)) {
        return;
      }
      const components = document.components;
      expect(isRecord(components)).toBe(true);
      if (!isRecord(components)) {
        return;
      }
      const schemas = components.schemas;
      expect(isRecord(schemas)).toBe(true);
      if (!isRecord(schemas)) {
        return;
      }

      const problemDetails = schemas.ProblemDetails;
      expect(isRecord(problemDetails)).toBe(true);
      if (!isRecord(problemDetails) || !isRecord(problemDetails.properties)) {
        return;
      }
      expect(Object.keys(problemDetails.properties)).toEqual(
        expect.arrayContaining([
          'type',
          'title',
          'status',
          'code',
          'detail',
          'errors',
          'requestId',
        ]),
      );

      const healthStatus = schemas.HealthStatus;
      expect(isRecord(healthStatus)).toBe(true);
      if (!isRecord(healthStatus) || !isRecord(healthStatus.properties)) {
        return;
      }
      expect(healthStatus.properties.status).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
