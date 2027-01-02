import { Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Observable, Subscription } from 'rxjs';
import { TenantContext } from './tenant-context.js';
import type { TenantRequest } from './tenant-context.js';

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly tenantContext: TenantContext) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<TenantRequest>();
    const tenant = request.tenant;
    if (tenant === undefined) {
      return next.handle();
    }
    return new Observable<unknown>((subscriber) => {
      const subscription = new Subscription();
      this.tenantContext.run(tenant, () => {
        subscription.add(next.handle().subscribe(subscriber));
      });
      return () => {
        subscription.unsubscribe();
      };
    });
  }
}
