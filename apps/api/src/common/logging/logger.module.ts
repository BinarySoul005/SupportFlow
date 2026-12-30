import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_LOGGER } from './logger.js';
import type { JsonLogger } from './logger.js';

@Global()
@Module({})
export class LoggerModule {
  static register(logger: JsonLogger): DynamicModule {
    return {
      module: LoggerModule,
      providers: [{ provide: APP_LOGGER, useValue: logger }],
      exports: [APP_LOGGER],
    };
  }
}
