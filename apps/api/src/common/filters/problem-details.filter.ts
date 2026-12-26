import { Catch, HttpException, HttpStatus } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Request, Response } from "express";

type ProblemDetails = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  errors: unknown[];
  requestId: string | undefined;
};

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.message
        : "Internal server error";

    const errors =
      exception instanceof HttpException
        ? (exception.getResponse() as { message?: unknown }).message
        : undefined;

    const problem: ProblemDetails = {
      type: "about:blank",
      title: message,
      status,
      code: `HTTP_${String(status)}`,
      detail: message,
      errors: Array.isArray(errors) ? errors : [],
      requestId: request.headers["x-request-id"] as string | undefined,
    };

    response.status(status).json(problem);
  }
}
