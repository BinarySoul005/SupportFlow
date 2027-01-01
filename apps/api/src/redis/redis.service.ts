import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_LOGGER } from '../common/logging/logger.js';
import type { JsonLogger } from '../common/logging/logger.js';

export const REDIS_URL = Symbol('REDIS_URL');

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  readonly client: Redis;

  constructor(@Inject(REDIS_URL) redisUrl: string, @Inject(APP_LOGGER) logger: JsonLogger) {
    this.client = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      commandTimeout: 1000,
    });
    this.client.on('error', (error: Error) => {
      logger.error({ name: error.name, message: error.message }, 'Redis');
    });
  }

  async onModuleInit(): Promise<void> {
    await new Promise<void>((resolve) => {
      const settle = (): void => {
        this.client.off('ready', settle);
        this.client.off('error', settle);
        resolve();
      };
      this.client.once('ready', settle);
      this.client.once('error', settle);
      this.client.connect().catch(settle);
    });
  }

  async eval(script: string, keys: string[], args: Array<string | number>): Promise<unknown> {
    const result: unknown = await this.client.eval(script, keys.length, ...keys, ...args);
    return result;
  }

  async scan(match: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await this.client.scan(cursor, 'MATCH', match, 'COUNT', 100);
      keys.push(...batch);
      cursor = next;
    } while (cursor !== '0');
    return keys;
  }

  async del(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.client.del(...keys);
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }
}
