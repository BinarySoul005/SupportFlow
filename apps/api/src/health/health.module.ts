import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { DatabaseService, DATABASE_URL } from '../database/database.service.js';
import { HealthController } from './health.controller.js';

@Module({})
export class HealthModule {
  static register(databaseUrl: string): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [{ provide: DATABASE_URL, useValue: databaseUrl }, DatabaseService],
    };
  }
}
