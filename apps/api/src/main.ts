import 'reflect-metadata';
import { start } from './bootstrap.js';
import { JsonLogger } from './common/logging/logger.js';

const logger = new JsonLogger();

start(process.env, logger).catch((error: unknown) => {
  logger.error(error, 'Bootstrap');
  process.exitCode = 1;
});
