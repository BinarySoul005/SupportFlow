import { defineConfig } from 'prisma/config';

const migrationDatabaseUrl = process.env.MIGRATION_DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  ...(migrationDatabaseUrl === undefined ? {} : { datasource: { url: migrationDatabaseUrl } }),
});
