import { Catch, HttpException, HttpStatus, Inject } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_LOGGER } from '../logging/logger.js';
import type { JsonLogger } from '../logging/logger.js';

type ProblemDetails = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  errors: unknown[];
  requestId: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(@Inject(APP_LOGGER) private readonly logger: JsonLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    const payload = exception instanceof HttpException ? exception.getResponse() : undefined;

    const message =
      exception instanceof HttpException ? exception.message : 'Internal server error';

    const code =
      isRecord(payload) && typeof payload.code === 'string'
        ? payload.code
        : `HTTP_${String(status)}`;

    const errors = isRecord(payload) && Array.isArray(payload.errors) ? payload.errors : [];

    if (!(exception instanceof HttpException)) {
      this.logger.error(exception, 'ProblemDetailsFilter');
    } else if (isRecord(payload) && typeof payload.retryAfterSeconds === 'number') {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil(payload.retryAfterSeconds))));
    }

    const requestIdHeader = request.headers['x-request-id'];
    const requestId = typeof requestIdHeader === 'string' ? requestIdHeader : null;

    const problem: ProblemDetails = {
      type: 'about:blank',
      title: message,
      status,
      code,
      detail: message,
      errors,
      requestId,
    };

    response.status(status).json(problem);
  }
}
