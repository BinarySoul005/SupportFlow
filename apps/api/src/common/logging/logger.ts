import type { LoggerService } from '@nestjs/common';
import { getRequestId } from './request-context.js';
import { redact } from './redact.js';

export const APP_LOGGER = Symbol('APP_LOGGER');

export type LogSink = (line: string) => void;
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

const defaultSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

function normalizeMessage(message: unknown): unknown {
  if (message instanceof Error) {
    return { name: message.name, message: message.message, stack: message.stack };
  }
  return message;
}

export class JsonLogger implements LoggerService {
  constructor(
    private readonly sink: LogSink = defaultSink,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  log(message: unknown, ...optionalParams: unknown[]): void {
    this.write('info', message, optionalParams);
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.write('error', message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.write('warn', message, optionalParams);
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.write('debug', message, optionalParams);
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.write('debug', message, optionalParams);
  }

  fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.write('fatal', message, optionalParams);
  }

  private write(level: LogLevel, message: unknown, optionalParams: unknown[]): void {
    const params = [...optionalParams];
    const last = params.at(-1);
    const context = typeof last === 'string' ? last : undefined;
    if (context !== undefined) {
      params.pop();
    }
    const requestId = getRequestId();
    const entry: Record<string, unknown> = {
      time: this.clock().toISOString(),
      level,
      ...(context === undefined ? {} : { context }),
      ...(requestId === undefined ? {} : { requestId }),
      message: normalizeMessage(message),
      ...(params.length === 0 ? {} : { details: params }),
    };
    this.sink(JSON.stringify(redact(entry)));
  }
}
