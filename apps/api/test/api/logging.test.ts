import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';
import { runWithRequestId } from '../../src/common/logging/request-context.js';
import { envFor, unreachableDatabaseUrl } from '../helpers.js';

function parseLine(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Log line is not a JSON object');
  }
  return value as Record<string, unknown>;
}

describe('structured logging', () => {
  it('writes JSON with request id and redacts sensitive values', () => {
    const lines: string[] = [];
    const logger = new JsonLogger((line) => {
      lines.push(line);
    });

    runWithRequestId('req-unit-1', () => {
      logger.log(
        {
          password: 'unit-password-secret',
          nested: {
            token: 'unit-token-secret',
            cookie: 'unit-cookie-secret',
            authorization: 'Bearer unit-auth-secret',
            apiKey: 'unit-key-secret',
          },
          databaseUrl: 'postgresql://user:unit-db-secret@localhost:5432/supportflow',
          note: 'failed to connect to postgresql://user:unit-db-secret@db:5432/supportflow',
        },
        'UnitTest',
      );
    });

    expect(lines).toHaveLength(1);
    const raw = lines[0] ?? '';
    expect(raw).not.toMatch(/unit-password-secret|unit-token-secret|unit-cookie-secret/);
    expect(raw).not.toMatch(/unit-auth-secret|unit-key-secret|unit-db-secret/);

    const entry = parseLine(raw);
    expect(entry.level).toBe('info');
    expect(entry.context).toBe('UnitTest');
    expect(entry.requestId).toBe('req-unit-1');
    expect(raw).toContain('[REDACTED]');
  });

  it('redacts secrets in error messages', () => {
    const lines: string[] = [];
    const logger = new JsonLogger((line) => {
      lines.push(line);
    });
    logger.error(
      new Error(
        'Authorization: Bearer error-secret-token at postgresql://user:error-secret@localhost/db',
      ),
      'ErrorTest',
    );
    const raw = lines[0] ?? '';
    expect(raw).not.toContain('error-secret-token');
    expect(raw).not.toContain('error-secret@');
    expect(raw).toContain('[REDACTED]');
  });

  it('logs HTTP requests with the request id and redacts query secrets', async () => {
    const lines: string[] = [];
    const logger = new JsonLogger((line) => {
      lines.push(line);
    });
    const app = await createApp(envFor(unreachableDatabaseUrl), logger);
    await app.init();
    try {
      const response = await request(app.getHttpServer())
        .get('/health/live?token=query-token-secret&password=query-password-secret')
        .set('x-request-id', 'req-http-1')
        .set('Authorization', 'Bearer header-auth-secret')
        .set('Cookie', 'session=header-cookie-secret');
      expect(response.status).toBe(200);
      expect(response.headers['x-request-id']).toBe('req-http-1');
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });

      const entries = lines.map(parseLine);
      const httpEntry = entries.find((entry) => entry.context === 'HTTP');
      expect(httpEntry).toBeDefined();
      expect(httpEntry?.requestId).toBe('req-http-1');

      const all = lines.join('\n');
      expect(all).not.toMatch(/query-token-secret|query-password-secret/);
      expect(all).not.toMatch(/header-auth-secret|header-cookie-secret/);
    } finally {
      await app.close();
    }
  });
});
