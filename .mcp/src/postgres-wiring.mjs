// Per-app database credential management for the deployment runner.
// Secrets are created once per app and reused; values never reach the model, the repo or tool output.
import { createHash, randomBytes } from 'node:crypto';

export const APP_DB_USER = 'appuser';

// Key Vault names are globally unique, so the name must differ per environment. The resource
// group is part of the hash: the same app in the dev and the prod group can never compute the
// same vault name, and neither can collide with a vault an earlier naming scheme left behind.
export function appSecretsVaultName(slug, subscriptionId, resourceGroup = '') {
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(slug || '')) throw new Error('invalid_app_slug');
  if (!resourceGroup) throw new Error('app_secrets_vault_resource_group_required');
  const hash = createHash('sha256').update(`${subscriptionId}:${resourceGroup}:${slug}`).digest('hex').slice(0, 6);
  const compact = slug.replace(/[^a-z0-9]/g, '').slice(0, 15) || 'app';
  return `kv${compact}${hash}`.slice(0, 24);
}
export function secretNames(resourceName) {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(resourceName || '')) throw new Error('invalid_postgres_resource_name');
  return {
    admin: `pg-${resourceName}-admin-password`,
    app: `pg-${resourceName}-app-password`,
    url: `pg-${resourceName}-database-url`,
  };
}
// Azure PostgreSQL rejects several punctuation classes in passwords; keep it alphanumeric and long.
export function generatePassword(bytes = 32) {
  return randomBytes(bytes).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 40).padEnd(40, 'x');
}
export function buildConnectionString({ fqdn, database, user = APP_DB_USER, password }) {
  if (!/^[a-z0-9.-]+$/i.test(fqdn || '')) throw new Error('invalid_postgres_fqdn');
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(database || '')) throw new Error('invalid_postgres_database');
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${fqdn}:5432/${database}?sslmode=require`;
}
export function grantStatements(database) {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(database || '')) throw new Error('invalid_postgres_database');
  const db = `"${database}"`;
  return [
    `GRANT CONNECT ON DATABASE ${db} TO "${APP_DB_USER}"`,
    `GRANT USAGE, CREATE ON SCHEMA public TO "${APP_DB_USER}"`,
    `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${APP_DB_USER}"`,
    `GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${APP_DB_USER}"`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO "${APP_DB_USER}"`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO "${APP_DB_USER}"`,
  ];
}
// CREATE/ALTER ROLE are utility statements: PostgreSQL rejects bind parameters in them, so the
// password must be inlined. Only long alphanumeric values are accepted, which cannot break quoting.
export function passwordLiteral(password) {
  if (!/^[A-Za-z0-9]{16,128}$/.test(password || '')) throw new Error('invalid_postgres_password');
  return `'${password}'`;
}
// Idempotent: creates the login on first deployment, then only re-asserts the stored password.
export async function ensureAppDatabaseUser({ client, database, password }) {
  const literal = passwordLiteral(password);
  const statements = grantStatements(database);
  try {
    const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_DB_USER]);
    const action = existing.rowCount === 0 ? 'CREATE' : 'ALTER';
    await client.query(`${action} ROLE "${APP_DB_USER}" WITH LOGIN PASSWORD ${literal}`);
    for (const statement of statements) await client.query(statement);
    return existing.rowCount === 0 ? 'created' : 'updated';
  } catch (error) {
    // Database errors can quote the offending statement; never let the password reach the log.
    throw new Error(String(error?.message || error).split(password).join('***'));
  }
}
// Same effect as ensureAppDatabaseUser, as one idempotent psql script. Used when the server is
// reachable only from the private network and the statements run inside a Container Apps job.
export function appDatabaseUserSql(database, password) {
  const literal = passwordLiteral(password);
  return [
    'DO $mcp$ BEGIN',
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_DB_USER}') THEN CREATE ROLE "${APP_DB_USER}" WITH LOGIN PASSWORD ${literal};`,
    `  ELSE ALTER ROLE "${APP_DB_USER}" WITH LOGIN PASSWORD ${literal}; END IF;`,
    'END $mcp$;',
    ...grantStatements(database).map(statement => `${statement};`),
  ].join('\n') + '\n';
}
export function databaseEnvironmentVariables(connectionString) {
  const url = new URL(connectionString);
  return {
    DATABASE_URL: connectionString,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.replace(/^\//, ''),
    PGSSLMODE: 'require',
  };
}
