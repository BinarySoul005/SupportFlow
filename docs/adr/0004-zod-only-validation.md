# ADR-0004: Zod only, no class-validator

## Status
Accepted.

## Context
The API is NestJS and the web app is Next.js. Both need request and response shapes. NestJS examples commonly use `class-validator` decorators on DTO classes, which duplicates types in a second place and does not share them with the front end.

`packages/contracts` already exports Zod schemas for problem details and health status. `apps/api/src/openapi.ts` generates OpenAPI schemas from those Zod schemas. `apps/api/src/common/pipes/zod-validation.pipe.ts` validates input with a Zod schema and throws the standard problem-details error with field paths.

## Options considered
1. `class-validator` DTO classes in the API plus hand-written types in the web app. Idiomatic NestJS, but two sources of truth and no validation in the browser.
2. Zod schemas in `packages/contracts`, used by a small custom NestJS validation pipe and by web forms. One schema validates both sides and feeds OpenAPI.
3. Generate TypeScript types from OpenAPI. Keeps the API first, but generation adds a build step and still needs runtime validation on the server.

## Choice
Option 2. Zod is the only validation library. Schemas live in `packages/contracts`. The API validates with `ZodValidationPipe`, which returns `422` style validation errors as problem details with `path` and `message` per issue. OpenAPI is generated from the contracts with `z.toJSONSchema`. Web forms use the same schemas.

## Consequences
- OpenAPI generation needs a small keyword allowlist; unsupported keywords fail the build instead of being ignored (`apps/api/src/openapi.ts`).
- The custom pipe and OpenAPI glue are maintained in this repository and covered by tests.
- A schema change updates web, API and OpenAPI together, and a response contract can be checked in API tests.
- No second validation library appears in the lockfile.
