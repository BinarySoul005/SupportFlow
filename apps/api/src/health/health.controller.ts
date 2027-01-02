import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import type { HealthStatus } from '@supportflow/contracts';
import { Access } from '../access/access.decorator.js';
import { DatabaseService } from '../database/database.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get('live')
  @Access('Public')
  live(): HealthStatus {
    return { status: 'ok' };
  }

  @Get('ready')
  @Access('Public')
  async ready(): Promise<HealthStatus> {
    const ready = await this.database.isReady();
    if (!ready) {
      throw new ServiceUnavailableException({
        message: 'Database is unavailable',
        code: 'DATABASE_UNAVAILABLE',
      });
    }
    return { status: 'ok' };
  }
}
