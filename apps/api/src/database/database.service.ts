import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_LOGGER } from '../common/logging/logger.js';
import type { JsonLogger } from '../common/logging/logger.js';

export const DATABASE_URL = Symbol('DATABASE_URL');

const READY_TIMEOUT_MS = 2000;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(
    @Inject(DATABASE_URL) databaseUrl: string,
    @Inject(APP_LOGGER) private readonly logger: JsonLogger,
  ) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 2,
      connectionTimeoutMillis: READY_TIMEOUT_MS,
      query_timeout: READY_TIMEOUT_MS,
      statement_timeout: READY_TIMEOUT_MS,
    });
    this.pool.on('error', (error) => {
      this.logger.error(error, 'DatabasePool');
    });
  }

  async isReady(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch (error) {
      this.logger.warn(
        {
          message: 'Database readiness check failed',
          error: error instanceof Error ? error.message : String(error),
        },
        'Database',
      );
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
