import { Inject, Injectable } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { APP_LOGGER } from '../logging/logger.js';
import type { JsonLogger } from '../logging/logger.js';
import { runWithRequestId } from '../logging/request-context.js';

@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  constructor(@Inject(APP_LOGGER) private readonly logger: JsonLogger) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const header = res.getHeader('x-request-id');
      const requestId = typeof header === 'string' ? header : 'unknown';
      runWithRequestId(requestId, () => {
        this.logger.log(
          {
            method: req.method,
            url: req.originalUrl,
            status: res.statusCode,
            durationMs: Number((process.hrtime.bigint() - started) / 1000000n),
          },
          'HTTP',
        );
      });
    });
    next();
  }
}
