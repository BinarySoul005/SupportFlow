import { Module } from '@nestjs/common';
import type { DynamicModule, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { AccessGuard } from './access/access.guard.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import type { AuthModuleOptions } from './auth/auth.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { OriginGuard, parseOrigins } from './common/guards/origin.guard.js';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter.js';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware.js';
import { RequestLogMiddleware } from './common/middleware/request-log.middleware.js';
import { JsonLogger } from './common/logging/logger.js';
import { LoggerModule } from './common/logging/logger.module.js';
import type { Env } from './config/env.js';

@Module({})
export class AppModule implements NestModule {
  static register(env: Env, logger: JsonLogger, options: AuthModuleOptions = {}): DynamicModule {
    const authModule = AuthModule.register(env.DATABASE_URL, env, options);
    return {
      module: AppModule,
      imports: [
        LoggerModule.register(logger),
        HealthModule.register(env.DATABASE_URL),
        authModule,
        OrganizationsModule.register(authModule),
        DiscoveryModule,
      ],
      providers: [
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        {
          provide: APP_GUARD,
          useFactory: () => new OriginGuard(parseOrigins(env.ALLOWED_ORIGINS)),
        },
        { provide: APP_GUARD, useClass: AccessGuard },
        RequestLogMiddleware,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware, RequestLogMiddleware).forRoutes('*');
  }
}
