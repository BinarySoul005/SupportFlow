import { Client } from 'pg';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

async function ensureRole(client: Client, role: string): Promise<void> {
  const existing = await client.query<{ exists: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1::text) AS exists',
    [role],
  );
  if (existing.rows[0]?.exists !== true) {
    await client.query(`CREATE ROLE ${quoteIdentifier(role)}`);
  }
}

async function configureRole(client: Client, role: string, password: string): Promise<void> {
  await ensureRole(client, role);
  await client.query(
    `ALTER ROLE ${quoteIdentifier(role)} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
  );
  const passwordStatement = await client.query<{ statement: string }>(
    "SELECT format('ALTER ROLE %I WITH PASSWORD %L', $1::text, $2::text) AS statement",
    [role, password],
  );
  const statement = passwordStatement.rows[0]?.statement;
  if (statement === undefined) {
    throw new Error(`Could not build password statement for role ${role}`);
  }
  await client.query(statement);
}

async function configureLookupRole(client: Client, role: string): Promise<void> {
  await ensureRole(client, role);
  await client.query(
    `ALTER ROLE ${quoteIdentifier(role)} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
  );
}

async function main(): Promise<void> {
  const adminDatabaseUrl = requireEnv('ADMIN_DATABASE_URL');
  const migratorPassword = requireEnv('SF_MIGRATOR_PASSWORD');
  const appPassword = requireEnv('SF_APP_PASSWORD');

  const client = new Client({ connectionString: adminDatabaseUrl });
  await client.connect();
  try {
    await configureRole(client, 'sf_migrator', migratorPassword);
    await configureRole(client, 'sf_app', appPassword);
    await configureLookupRole(client, 'sf_lookup');

    const databaseResult = await client.query<{ name: string }>(
      'SELECT current_database() AS name',
    );
    const databaseName = databaseResult.rows[0]?.name;
    if (databaseName === undefined) {
      throw new Error('Could not determine the current database');
    }
    const quotedDatabase = quoteIdentifier(databaseName);

    await client.query(`ALTER DATABASE ${quotedDatabase} OWNER TO sf_migrator`);
    await client.query(`REVOKE CREATE ON DATABASE ${quotedDatabase} FROM PUBLIC`);
    await client.query(`REVOKE CREATE ON DATABASE ${quotedDatabase} FROM sf_app`);
    await client.query(`REVOKE CREATE ON DATABASE ${quotedDatabase} FROM sf_lookup`);
    await client.query(`GRANT CONNECT ON DATABASE ${quotedDatabase} TO sf_app`);
    await client.query('ALTER SCHEMA public OWNER TO sf_migrator');
    await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await client.query('REVOKE CREATE ON SCHEMA public FROM sf_app');
    await client.query('REVOKE CREATE ON SCHEMA public FROM sf_lookup');
    await client.query('GRANT USAGE ON SCHEMA public TO sf_app');
  } finally {
    await client.end();
  }
}

await main();
