import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import {
  createOrganizationRequestSchema,
  updateOrganizationRequestSchema,
} from '@supportflow/contracts';
import type {
  CreateOrganizationRequest,
  OrganizationResponse,
  UpdateOrganizationRequest,
} from '@supportflow/contracts';
import { Access } from '../access/access.decorator.js';
import { requireAuth } from '../auth/auth-context.js';
import type { AuthenticatedRequest } from '../auth/auth-context.js';
import { clientIpFor, TRUSTED_PROXIES } from '../common/http/client-ip.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { OrganizationsService } from './organizations.service.js';
import { TenantContextInterceptor } from './tenant-context.interceptor.js';

@Controller('api/v1/orgs')
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    @Inject(TRUSTED_PROXIES) private readonly trustedProxies: ReadonlySet<string>,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Access('Session')
  async create(
    @Body(new ZodValidationPipe(createOrganizationRequestSchema)) body: CreateOrganizationRequest,
    @Req() request: AuthenticatedRequest,
  ): Promise<OrganizationResponse> {
    return this.organizations.create(
      requireAuth(request).userId,
      body,
      clientIpFor(request, this.trustedProxies),
    );
  }

  @Get(':orgId')
  @Access('organization:read')
  @UseInterceptors(TenantContextInterceptor)
  get(): Promise<OrganizationResponse> {
    return this.organizations.get();
  }

  @Patch(':orgId')
  @Access('organization:update')
  @UseInterceptors(TenantContextInterceptor)
  update(
    @Body(new ZodValidationPipe(updateOrganizationRequestSchema)) body: UpdateOrganizationRequest,
  ): Promise<OrganizationResponse> {
    return this.organizations.update(body);
  }
}
