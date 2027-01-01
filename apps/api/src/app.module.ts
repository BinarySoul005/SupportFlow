import { Module } from '@nestjs/common';
import type { DynamicModule, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter.js';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware.js';
import { RequestLogMiddleware } from './common/middleware/request-log.middleware.js';
import { JsonLogger } from './common/logging/logger.js';
import { LoggerModule } from './common/logging/logger.module.js';
import type { Env } from './config/env.js';

@Module({})
export class AppModule implements NestModule {
  static register(env: Env, logger: JsonLogger): DynamicModule {
    return {
      module: AppModule,
      imports: [LoggerModule.register(logger), HealthModule.register(env.DATABASE_URL), AuthModule.register(env.DATABASE_URL, env)],
      providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }, RequestLogMiddleware],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware, RequestLogMiddleware).forRoutes('*');
  }
}
