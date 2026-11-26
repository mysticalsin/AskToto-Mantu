// Per-app credential management for Azure Database for MySQL flexible server, the MySQL
// counterpart of postgres-wiring.mjs. Secrets are created once per app and reused; values never
// reach the model, the repo or tool output.
import { APP_DB_USER, generatePassword } from './postgres-wiring.mjs';

export { APP_DB_USER, generatePassword };
export const MYSQL_ADMIN_USER = 'appadmin';
export const MYSQL_PORT = 3306;
// Manifest version -> the value Microsoft.DBforMySQL/flexibleServers expects in properties.version.
// Limited to what the pinned GA API version (2024-12-30) lists, like the Postgres majors.
export const MYSQL_SERVER_VERSIONS = Object.freeze({ '8.0': '8.0.21' });

const DATABASE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

export function mysqlSecretNames(resourceName) {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(resourceName || '')) throw new Error('invalid_mysql_resource_name');
  return {
    admin: `mysql-${resourceName}-admin-password`,
    app: `mysql-${resourceName}-app-password`,
    url: `mysql-${resourceName}-database-url`,
  };
}
// The server enforces TLS (require_secure_transport=ON). ssl-mode=REQUIRED is the MySQL URI
// spelling; drivers that use another option name must still enable TLS themselves.
export function buildMysqlConnectionString({ fqdn, database, user = APP_DB_USER, password }) {
  if (!/^[a-z0-9.-]+$/i.test(fqdn || '')) throw new Error('invalid_mysql_fqdn');
  if (!DATABASE_NAME.test(database || '')) throw new Error('invalid_mysql_database');
  return `mysql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${fqdn}:${MYSQL_PORT}/${database}?ssl-mode=REQUIRED`;
}
// CREATE/ALTER USER take the password as a literal. Only long alphanumeric values are accepted,
// which cannot break quoting.
export function mysqlPasswordLiteral(password) {
  if (!/^[A-Za-z0-9]{16,128}$/.test(password || '')) throw new Error('invalid_mysql_password');
  return `'${password}'`;
}
// Idempotent: creates the login on first deployment, then only re-asserts the stored password.
// The login may only connect over TLS and only holds rights on the requested database.
export function mysqlUserStatements(database, password) {
  if (!DATABASE_NAME.test(database || '')) throw new Error('invalid_mysql_database');
  const literal = mysqlPasswordLiteral(password);
  const account = `'${APP_DB_USER}'@'%'`;
  return [
    `CREATE USER IF NOT EXISTS ${account} IDENTIFIED BY ${literal} REQUIRE SSL`,
    `ALTER USER ${account} IDENTIFIED BY ${literal} REQUIRE SSL`,
    `GRANT ALL PRIVILEGES ON \`${database}\`.* TO ${account}`,
  ];
}
export async function ensureMysqlAppUser({ connection, database, password }) {
  const statements = mysqlUserStatements(database, password);
  try {
    for (const statement of statements) await connection.query(statement);
  } catch (error) {
    // Database errors can quote the offending statement; never let the password reach the log.
    throw new Error(String(error?.message || error).split(password).join('***'));
  }
}
// Same effect as ensureMysqlAppUser, as one script for the mysql client. Used when the server is
// reachable only from the private network and the statements run inside a Container Apps job.
export function mysqlAppUserSql(database, password) {
  return mysqlUserStatements(database, password).map(statement => `${statement};`).join('\n') + '\n';
}
export function mysqlEnvironmentVariables(connectionString) {
  const url = new URL(connectionString);
  return {
    DATABASE_URL: connectionString,
    MYSQL_HOST: url.hostname,
    MYSQL_PORT: url.port || String(MYSQL_PORT),
    MYSQL_USER: decodeURIComponent(url.username),
    MYSQL_PASSWORD: decodeURIComponent(url.password),
    MYSQL_DATABASE: url.pathname.replace(/^\//, ''),
    MYSQL_SSL_MODE: 'REQUIRED',
  };
}
