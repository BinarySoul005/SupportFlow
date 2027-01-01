import 'reflect-metadata';
import type { Server } from 'node:http';
import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import type { AuthModuleOptions } from './auth/auth.module.js';
import { loadEnv } from './config/env.js';
import type { Env } from './config/env.js';
import { JsonLogger } from './common/logging/logger.js';
import { setupOpenApi } from './openapi.js';

export type CreateAppOptions = AuthModuleOptions;

export async function createApp(
  env: Env,
  logger: JsonLogger,
  options: CreateAppOptions = {},
): Promise<INestApplication<Server>> {
  Logger.overrideLogger(logger);
  const app = await NestFactory.create<INestApplication<Server>>(
    AppModule.register(env, logger, options),
  );
  app.useLogger(logger);
  setupOpenApi(app);
  return app;
}

export async function start(
  envSource: NodeJS.ProcessEnv = process.env,
  logger: JsonLogger = new JsonLogger(),
): Promise<INestApplication<Server>> {
  const env = loadEnv(envSource);
  const app = await createApp(env, logger);
  await app.listen(env.PORT);
  return app;
}
