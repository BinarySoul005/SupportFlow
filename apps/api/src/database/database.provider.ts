import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { DATABASE_URL } from './database.service.js';
import { createDatabase, type Database } from '@supportflow/database';

@Injectable()
export class DatabaseProvider implements OnModuleDestroy {
  readonly db: Database;

  constructor(@Inject(DATABASE_URL) databaseUrl: string) {
    this.db = createDatabase(databaseUrl);
  }

  async onModuleDestroy(): Promise<void> {
    await this.db.close();
  }
}