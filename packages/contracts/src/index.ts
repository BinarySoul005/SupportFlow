import { z } from 'zod';

export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string(),
  errors: z.array(z.unknown()),
  requestId: z.string().nullable(),
});

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

export const registerRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
  name: z.string().min(1).max(100),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const verifyEmailRequestSchema = z.object({
  token: z.string().min(1),
});

export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;

export const resendVerificationRequestSchema = z.object({
  email: z.email(),
});

export type ResendVerificationRequest = z.infer<typeof resendVerificationRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const loginUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
});

export const loginResponseSchema = z.object({
  user: loginUserSchema,
  csrfToken: z.string(),
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const forgotPasswordRequestSchema = z.object({
  email: z.email(),
});

export type ForgotPasswordRequest = z.infer<typeof forgotPasswordRequestSchema>;

export const resetPasswordRequestSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(1),
});

export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;

export const organizationRoleSchema = z.enum(['owner', 'admin', 'agent']);

export type OrganizationRole = z.infer<typeof organizationRoleSchema>;

export const permissionSchema = z.enum(['organization:read', 'organization:update']);

export type Permission = z.infer<typeof permissionSchema>;

export const rolePermissions: Readonly<Record<OrganizationRole, readonly Permission[]>> = {
  owner: ['organization:read', 'organization:update'],
  admin: ['organization:read', 'organization:update'],
  agent: ['organization:read'],
};

export function roleHasPermission(role: OrganizationRole, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}

export const accessRuleSchema = z.union([
  z.literal('Public'),
  z.literal('Session'),
  permissionSchema,
]);

export type AccessRule = z.infer<typeof accessRuleSchema>;

export const membershipSummarySchema = z.object({
  organizationId: z.uuid(),
  role: organizationRoleSchema,
});

export const meResponseSchema = z.object({
  principal: loginUserSchema,
  memberships: z.array(membershipSummarySchema),
  csrfToken: z.string(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

export const organizationSlugSchema = z
  .string()
  .min(3)
  .max(63)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Slug must use lowercase letters, digits and single hyphens',
  );

export const RESERVED_ORGANIZATION_SLUGS: ReadonlySet<string> = new Set([
  'api',
  'auth',
  'app',
  'admin',
  'www',
  'portal',
  'docs',
  'health',
  'support',
  'help',
  'status',
  'login',
  'signup',
  'billing',
  'widget',
  'public',
  'static',
  'assets',
]);

export const organizationSettingsSchema = z.record(z.string(), z.unknown());

export const createOrganizationRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: organizationSlugSchema,
});

export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>;

export const updateOrganizationRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    aiEnabled: z.boolean().optional(),
    settings: organizationSettingsSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined || value.aiEnabled !== undefined || value.settings !== undefined,
    { error: 'At least one field is required' },
  );

export type UpdateOrganizationRequest = z.infer<typeof updateOrganizationRequestSchema>;

export const organizationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  aiEnabled: z.boolean(),
  settings: organizationSettingsSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type OrganizationResponse = z.infer<typeof organizationSchema>;

export const healthStatusSchema = z.object({
  status: z.literal('ok'),
});

export type HealthStatus = z.infer<typeof healthStatusSchema>;
