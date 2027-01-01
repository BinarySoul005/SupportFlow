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

export const healthStatusSchema = z.object({
  status: z.literal('ok'),
});

export type HealthStatus = z.infer<typeof healthStatusSchema>;
