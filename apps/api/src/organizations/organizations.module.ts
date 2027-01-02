import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';
import { TenantContext } from './tenant-context.js';
import { TenantContextInterceptor } from './tenant-context.interceptor.js';
import { TenantGuard } from './tenant.guard.js';

@Module({})
export class OrganizationsModule {
  static register(authModule: DynamicModule): DynamicModule {
    return {
      module: OrganizationsModule,
      imports: [authModule],
      controllers: [OrganizationsController],
      providers: [TenantContext, TenantGuard, TenantContextInterceptor, OrganizationsService],
      exports: [TenantGuard],
    };
  }
}
