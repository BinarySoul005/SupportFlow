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
  UseGuards,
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
import { requireAuth } from '../auth/auth-context.js';
import type { AuthenticatedRequest } from '../auth/auth-context.js';
import { SessionGuard } from '../auth/session.guard.js';
import { clientIpFor, TRUSTED_PROXIES } from '../common/http/client-ip.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { OrganizationsService } from './organizations.service.js';
import { TenantContextInterceptor } from './tenant-context.interceptor.js';
import { TenantGuard } from './tenant.guard.js';

@Controller('api/v1/orgs')
@UseGuards(SessionGuard)
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    @Inject(TRUSTED_PROXIES) private readonly trustedProxies: ReadonlySet<string>,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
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
  @UseGuards(TenantGuard)
  @UseInterceptors(TenantContextInterceptor)
  get(): Promise<OrganizationResponse> {
    return this.organizations.get();
  }

  @Patch(':orgId')
  @UseGuards(TenantGuard)
  @UseInterceptors(TenantContextInterceptor)
  update(
    @Body(new ZodValidationPipe(updateOrganizationRequestSchema)) body: UpdateOrganizationRequest,
  ): Promise<OrganizationResponse> {
    return this.organizations.update(body);
  }
}
