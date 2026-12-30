import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import type { HealthStatus } from '@supportflow/contracts';
import { DatabaseService } from '../database/database.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get('live')
  live(): HealthStatus {
    return { status: 'ok' };
  }

  @Get('ready')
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
