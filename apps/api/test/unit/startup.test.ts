import { describe, expect, it } from 'vitest';
import { start } from '../../src/bootstrap.js';
import { JsonLogger } from '../../src/common/logging/logger.js';

describe('startup', () => {
  it('stops startup when a required environment variable is missing', async () => {
    const lines: string[] = [];
    const logger = new JsonLogger((line) => {
      lines.push(line);
    });

    await expect(start({}, logger)).rejects.toThrow(/Invalid environment/);
    expect(lines).toEqual([]);
  });
});
