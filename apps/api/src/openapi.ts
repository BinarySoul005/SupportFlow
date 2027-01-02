import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import {
  createOrganizationRequestSchema,
  forgotPasswordRequestSchema,
  healthStatusSchema,
  loginRequestSchema,
  loginResponseSchema,
  meResponseSchema,
  organizationSchema,
  problemDetailsSchema,
  resetPasswordRequestSchema,
  updateOrganizationRequestSchema,
} from '@supportflow/contracts';
import { z } from 'zod';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function toSchemaObject(value: unknown): SchemaObject {
  if (!isRecord(value)) {
    throw new Error('Zod JSON Schema must be an object');
  }
  const schema: SchemaObject = {};
  for (const [key, item] of Object.entries(value)) {
    switch (key) {
      case 'type':
        if (typeof item === 'string' || isStringArray(item)) {
          schema.type = item;
        } else {
          throw new Error('Unsupported JSON Schema type value');
        }
        break;
      case 'properties':
        if (!isRecord(item)) {
          throw new Error('JSON Schema properties must be an object');
        }
        schema.properties = Object.fromEntries(
          Object.entries(item).map(([name, property]) => [name, toSchemaObject(property)]),
        );
        break;
      case 'required':
        if (!isStringArray(item)) {
          throw new Error('JSON Schema required must be a string array');
        }
        schema.required = item;
        break;
      case 'additionalProperties':
        if (typeof item === 'boolean') {
          schema.additionalProperties = item;
        } else {
          schema.additionalProperties = toSchemaObject(item);
        }
        break;
      case 'items':
        schema.items = toSchemaObject(item);
        break;
      case 'nullable':
        if (typeof item !== 'boolean') {
          throw new Error('JSON Schema nullable must be a boolean');
        }
        schema.nullable = item;
        break;
      case 'enum':
        if (!Array.isArray(item)) {
          throw new Error('JSON Schema enum must be an array');
        }
        schema.enum = item;
        break;
      case 'format':
        if (typeof item !== 'string') {
          throw new Error('JSON Schema format must be a string');
        }
        schema.format = item;
        break;
      case 'pattern':
        if (typeof item !== 'string') {
          throw new Error('JSON Schema pattern must be a string');
        }
        schema.pattern = item;
        break;
      case 'minLength':
        if (typeof item !== 'number') {
          throw new Error('JSON Schema minLength must be a number');
        }
        schema.minLength = item;
        break;
      case 'maxLength':
        if (typeof item !== 'number') {
          throw new Error('JSON Schema maxLength must be a number');
        }
        schema.maxLength = item;
        break;
      case 'minimum':
        if (typeof item !== 'number') {
          throw new Error('JSON Schema minimum must be a number');
        }
        schema.minimum = item;
        break;
      case 'maximum':
        if (typeof item !== 'number') {
          throw new Error('JSON Schema maximum must be a number');
        }
        schema.maximum = item;
        break;
      default:
        throw new Error(`Unsupported Zod JSON Schema keyword: ${key}`);
    }
  }
  return schema;
}

function contractSchema(schema: z.ZodType): SchemaObject {
  return toSchemaObject(z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'output' }));
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('SupportFlow API')
    .setDescription('SupportFlow REST API')
    .setVersion('0.0.0')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  document.components = {
    ...document.components,
    schemas: {
      ...document.components?.schemas,
      ProblemDetails: contractSchema(problemDetailsSchema),
      HealthStatus: contractSchema(healthStatusSchema),
      LoginRequest: contractSchema(loginRequestSchema),
      LoginResponse: contractSchema(loginResponseSchema),
      MeResponse: contractSchema(meResponseSchema),
      ForgotPasswordRequest: contractSchema(forgotPasswordRequestSchema),
      ResetPasswordRequest: contractSchema(resetPasswordRequestSchema),
      CreateOrganizationRequest: contractSchema(createOrganizationRequestSchema),
      UpdateOrganizationRequest: contractSchema(updateOrganizationRequestSchema),
      Organization: contractSchema(organizationSchema),
    },
  };
  return document;
}

export function setupOpenApi(app: INestApplication): OpenAPIObject {
  const document = buildOpenApiDocument(app);
  SwaggerModule.setup('docs', app, document);
  return document;
}
