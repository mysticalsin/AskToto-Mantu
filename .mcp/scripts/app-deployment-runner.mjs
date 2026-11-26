// MCP-generated runtime included under .mcp in each app PR. Repository controls are editable; review is the trust boundary.
import { readFile, writeFile, mkdir, readdir, lstat, cp, access, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { prepareManagedEnvironments, provisionWithReadiness } from '../src/deployment-readiness.mjs';
import { resolveDevPlacement, createRegionChecker, generateSharedEnvironmentBicep, stageTemplates, withRegionalNames, regionalNameVariants, usesSharedDevEnvironment, adoptExistingNames, assertNoDuplicateResources } from '../src/dev-region-placement.mjs';
import { AdoRestClient } from '../src/ado-rest.mjs';
import { acrPullIdentityName, appDeploymentConfig, normalizeDeploymentManifest, buildBicepDeploymentContract, generateBicepMain, generateBicepParameters, manifestResourceRepoPath, managedEnvironmentSpecs, resourceNamePlan, keyVaultOwnerObjectId } from '../src/custom-tools.mjs';
import { runAppenginePreflight } from '../src/appengine-guide.mjs';
import { DEPLOYMENT_WORKFLOW_VERSION, assertMergedIntegrationCommit, settingsHash } from '../src/deployment-security.mjs';
import { deploymentEnvironment, normalizeDeploymentEnvironment, registeredAppSlug, appBasePath, environmentIntegrationBranch, normalizeApplicationEngineUrl } from '../src/deployment-environments.mjs';
import { appSecretsVaultName, secretNames, generatePassword, buildConnectionString, ensureAppDatabaseUser, appDatabaseUserSql, databaseEnvironmentVariables } from '../src/postgres-wiring.mjs';
import { MYSQL_ADMIN_USER, MYSQL_PORT, mysqlSecretNames, buildMysqlConnectionString, ensureMysqlAppUser, mysqlAppUserSql, mysqlEnvironmentVariables } from '../src/mysql-wiring.mjs';

export const ALLOWED_ARM_TYPES = new Set([
  'Microsoft.Storage/storageAccounts', 'Microsoft.Storage/storageAccounts/blobServices',
  'Microsoft.Storage/storageAccounts/blobServices/containers', 'Microsoft.Storage/storageAccounts/fileServices',
  'Microsoft.Storage/storageAccounts/fileServices/shares', 'Microsoft.Storage/storageAccounts/queueServices/queues',
  'Microsoft.KeyVault/vaults', 'Microsoft.KeyVault/vaults/accessPolicies',
  'Microsoft.DBforPostgreSQL/flexibleServers', 'Microsoft.DBforPostgreSQL/flexibleServers/databases',
  'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules', 'Microsoft.Cache/redis',
  'Microsoft.DBforMySQL/flexibleServers', 'Microsoft.DBforMySQL/flexibleServers/databases',
  'Microsoft.DBforMySQL/flexibleServers/firewallRules',
  'Microsoft.ContainerRegistry/registries', 'Microsoft.App/managedEnvironments',
  'Microsoft.App/managedEnvironments/storages', 'Microsoft.App/containerApps', 'Microsoft.Network/virtualNetworks',
  // Private layout only: database private endpoint and its DNS registration.
  'Microsoft.Network/privateEndpoints', 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups',
  // APP_DEPLOYMENT_ACR_MANAGED_IDENTITY only: the image pull identity. Its role assignment is not
  // allowed in general; assertArmPolicy accepts exactly AcrPull on a registry (see below).
  'Microsoft.ManagedIdentity/userAssignedIdentities',
]);
const ACR_PULL_ROLE_DEFINITION = "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')]";
function isAcrPullRoleAssignment(r) {
  return r.type === 'Microsoft.Authorization/roleAssignments'
    && r.properties?.roleDefinitionId === ACR_PULL_ROLE_DEFINITION
    && r.properties?.principalType === 'ServicePrincipal'
    && /^\[resourceId\('Microsoft\.ContainerRegistry\/registries', /.test(String(r.scope || ''))
    && /^\[reference\(resourceId\('Microsoft\.ManagedIdentity\/userAssignedIdentities', /.test(String(r.properties?.principalId || ''));
}
// AUTH-01: per-app secret VibeApps adds as X-Gateway-Secret; the container reads it as GATEWAY_SECRET.
export const GATEWAY_SECRET_VAULT_NAME = 'vibeapps-gateway-secret';
export const GATEWAY_SECRET_CONTAINER_SECRET = 'gateway-secret';
export function generateGatewaySecret() { return randomBytes(32).toString('base64url'); }
export function assertArmPolicy(template) {
  function visit(resources, parentType = '') {
    for (const r of Array.isArray(resources) ? resources : Object.values(resources || {})) {
      if (r.existing) continue;
      const type = r.type?.startsWith('Microsoft.') ? r.type : `${parentType}/${r.type}`;
      if (!ALLOWED_ARM_TYPES.has(type) && !(type === r.type && isAcrPullRoleAssignment(r))) throw new Error(`unapproved_arm_resource:${type}`);
      visit(r.resources, type);
    }
  }
  visit(template.resources);
}
export async function assertSafeTree(root) {
  let count = 0;
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || path.relative(root, path.join(dir, entry.name)) === path.join('.mcp', 'node_modules')) continue;
      if (++count > 50000) throw new Error('app_file_limit_exceeded');
      const file = path.join(dir, entry.name), st = await lstat(file);
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) throw new Error('app_symlinks_and_special_files_not_allowed');
      if (st.isDirectory()) await walk(file);
    }
  }
  await walk(root);
}
async function exists(file) { try { await access(file); return true; } catch { return false; } }
// Content hash of a build context, used by the dev fast path to reuse an image that was already built.
export async function directoryHash(dir, extra = '') {
  const hash = createHash('sha256');
  hash.update(`${extra}\0`);
  async function walk(current) {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const file = path.join(current, entry.name);
      hash.update(`${path.relative(dir, file)}\0`);
      if (entry.isDirectory()) await walk(file);
      else hash.update(await readFile(file));
    }
  }
  await walk(dir);
  return hash.digest('hex');
}
// True when the running revision already has the wanted image, plain env vars and secret references.
export function containerUpToDate(container, image, environment, secretRefs) {
  if (!container || container.image !== image) return false;
  const current = new Map((container.env || []).map(e => [e.name, e]));
  for (const [name, value] of Object.entries(environment)) {
    if (String(current.get(name)?.value ?? '') !== String(value)) return false;
  }
  for (const [name, ref] of Object.entries(secretRefs)) {
    if (current.get(name)?.secretRef !== ref) return false;
  }
  return true;
}
const jsonFile = async file => JSON.parse(await readFile(file, 'utf8'));
// Values passed after these flags are secrets and must never reach the build log.
const SECRET_VALUE_FLAGS = new Set(['--value', '--password', '--secrets', '--admin-password', '--federated-token', '--registry-password']);
export function redactCommandOutput(text, args = []) {
  let output = String(text || '');
  for (let i = 0; i < args.length; i += 1) {
    if (!SECRET_VALUE_FLAGS.has(args[i])) continue;
    for (let j = i + 1; j < args.length && !String(args[j]).startsWith('--'); j += 1) {
      const value = String(args[j]).includes('=') ? String(args[j]).split('=').slice(1).join('=') : String(args[j]);
      if (value.length >= 8) output = output.split(value).join('***');
    }
  }
  return output;
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.status !== 0) {
    // Surface the tool's own diagnostics; without them an exit code alone is not actionable.
    const details = redactCommandOutput(`${result.stderr || ''}\n${result.stdout || ''}`, args).trim().slice(-4000);
    throw new Error(`trusted_runner_command_failed:${command}:${args[0]}:exit_${result.status}${details ? `\n${details}` : ''}`);
  }
  return result.stdout.trim();
}
function az(args) { return run('az', [...args, '--only-show-errors']); }
function azJson(args) { return JSON.parse(az([...args, '--output', 'json'])); }
// A container app rejects changes while an earlier provisioning operation is still running,
// which happens right after the template created or updated it. Wait it out instead of failing.
function azRetry(args, { attempts = 10, waitMs = 20000, retryOn = ['ContainerAppOperationInProgress'] } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return az(args); } catch (error) {
      const message = String(error?.message || '');
      if (attempt >= attempts || !retryOn.some(code => message.includes(code))) throw error;
      console.log(`Azure reported ${retryOn.find(code => message.includes(code))}; retrying in ${waitMs / 1000}s (attempt ${attempt}/${attempts - 1}).`);
      sleepSync(waitMs);
    }
  }
}
function sleepSync(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${Number(ms)})`], { stdio: 'ignore' }); }

export async function loadApprovedApp(root, config, environment) {
  await assertSafeTree(root);
  const environmentId = normalizeDeploymentEnvironment(environment);
  const target = config.environments?.[environmentId];
  if (!target) throw new Error(`deployment_environment_not_configured:${environmentId}`);
  // The resource group comes from the pipeline's environment, never from the repository. Guard
  // against a configuration where dev and prod point at the same group: an app deployed to prod
  // would then land in the dev group and squat its globally unique resource names.
  const groups = Object.entries(config.environments).map(([id, env]) => [id, String(env?.resourceGroup || '').toLowerCase()]);
  if (groups.some(([id, group]) => id !== environmentId && group && group === String(target.resourceGroup || '').toLowerCase())) {
    throw new Error(`deployment_environment_resource_group_shared:${environmentId}:${target.resourceGroup}`);
  }
  const app = await jsonFile(path.join(root, '.appengine/app.json'));
  if (app.workflowVersion !== DEPLOYMENT_WORKFLOW_VERSION) throw new Error('app_workflow_version_mismatch');
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(app.slug || '')) throw new Error('invalid_app_slug');
  // The registered slug, and with it every Azure resource name and the /run/<slug>/ base path,
  // is derived here from the pipeline's own environment; the repository cannot choose it.
  const registeredSlug = registeredAppSlug(app.slug, environmentId);
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(registeredSlug)) throw new Error('invalid_app_slug');
  for (const field of ['name', 'ownerEmail', 'ownerName']) {
    if (typeof app[field] !== 'string' || !app[field].trim() || app[field].length > 512 || /[\x00-\x1f]/.test(app[field])) throw new Error(`invalid_app_metadata:${field}`);
  }
  // Generated repoPath is verified separately; no caller-chosen filesystem paths are trusted.
  const input = app.deploymentManifest;
  if (!input?.resources) throw new Error('app_manifest_missing');
  const manifest = normalizeDeploymentManifest({ deploymentManifest: { ...input,
    resources: input.resources.map(({ repoPath, ...resource }) => resource) } });
  for (const resource of manifest.resources) {
    if (!['containerapp', 'worker', 'staticwebsite'].includes(resource.type)) continue;
    const expected = manifestResourceRepoPath(resource, manifest.resources.length);
    const original = input.resources.find(r => r.name === resource.name);
    if (original.repoPath !== expected) throw new Error(`app_resource_path_mismatch:${resource.name}`);
    resource.repoPath = expected;
    const resourceRoot = path.join(root, expected);
    if (!(await exists(resourceRoot))) throw new Error(`resource_path_not_found:${resource.name}`);
    if (resource.type !== 'staticwebsite' && !(await exists(path.join(resourceRoot, 'Dockerfile')))) throw new Error(`container_requires_dockerfile:${resource.name}`);
  }
  const preflight = await runAppenginePreflight({ rootDir: root, slug: app.slug });
  if (!preflight.summary.ready) throw new Error('deployment_preflight_failed');
  return { ...app, environment: environmentId, registeredSlug, basePath: appBasePath(app.slug, environmentId),
    deploymentTarget: target,
    deploymentManifest: manifest,
    // Registries are keyed per environment. A legacy flat map is still honoured.
    registries: config.registries?.[environmentId] || (config.registries?.dev || config.registries?.prod ? {} : config.registries) || {} };
}
async function verifyMain(config, app) {
  if (process.env.BUILD_REPOSITORY_NAME?.split('/').pop() !== app.slug) throw new Error('app_repository_identity_mismatch');
  // Both environments deploy only from a merged integration-branch commit. Dev's pull request is
  // merged by the MCP without human review; prod's must be merged by a human.
  if (!deploymentEnvironment(app.environment).requiresPullRequest) return;
  const integrationBranch = environmentIntegrationBranch(app.environment);
  const collection = new URL(process.env.SYSTEM_COLLECTIONURI || process.env.SYSTEM_TEAMFOUNDATIONCOLLECTIONURI);
  const org = collection.hostname === 'dev.azure.com' ? collection.pathname.split('/').filter(Boolean)[0] : collection.hostname.endsWith('.visualstudio.com') ? collection.hostname.slice(0, -'.visualstudio.com'.length) : '';
  if (!org) throw new Error('invalid_azure_devops_collection_url');
  const client = new AdoRestClient({ organization: org, token: process.env.SYSTEM_ACCESSTOKEN, defaultProject: process.env.SYSTEM_TEAMPROJECT });
  await assertMergedIntegrationCommit(client, process.env.SYSTEM_TEAMPROJECT, process.env.BUILD_REPOSITORY_ID,
    process.env.BUILD_SOURCEVERSION, process.env.BUILD_SOURCEBRANCH, process.env.BUILD_REASON, integrationBranch);
}
// The environment decides the base path, so the same package builds correctly for dev and prod.
function basePathEnvironment(app) {
  return { APP_BASE_PATH: app.basePath, BASE_PATH: app.basePath, PUBLIC_URL: app.basePath,
    VITE_BASE_PATH: app.basePath, APP_ENVIRONMENT: app.environment, APP_SLUG: app.registeredSlug };
}
async function buildStatic(root, app, output) {
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'build.json'), JSON.stringify({ commit: process.env.BUILD_SOURCEVERSION, slug: app.slug, environment: app.environment }));
  for (const r of app.deploymentManifest.resources.filter(r => r.type === 'staticwebsite')) {
    const dir = path.join(root, r.repoPath);
    if (await exists(path.join(dir, 'package.json'))) {
      // No Azure task, service connection, OAuth token or credentials are supplied to app scripts.
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true', ...basePathEnvironment(app) };
      run('npm', ['ci'], { cwd: dir, env });
      run('npm', ['run', 'build'], { cwd: dir, env });
    }
    const source = await exists(path.join(dir, 'dist')) ? path.join(dir, 'dist') : dir;
    await assertSafeTree(source);
    if (!(await exists(path.join(source, r.indexPath)))) throw new Error(`static_entry_missing:${r.name}`);
    await cp(source, path.join(output, r.name), { recursive: true, filter: sourcePath => !sourcePath.split(path.sep).includes('node_modules') });
  }
}
// --- Per-app database credentials -------------------------------------------------
// Secrets are generated once per app and reused on every later deployment.
function currentPrincipalObjectId() {
  const token = JSON.parse(az(['account', 'get-access-token', '--resource', 'https://management.azure.com/', '--output', 'json'])).accessToken;
  const claims = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  const oid = claims.oid || claims.sub;
  if (!/^[0-9a-f-]{36}$/i.test(oid || '')) throw new Error('cannot_resolve_deployment_principal');
  return oid;
}
function ensureAppSecretsVault(slug, { subscriptionId, resourceGroup }, pinnedName) {
  const name = pinnedName || appSecretsVaultName(slug, subscriptionId, resourceGroup);
  let vault = null;
  try { vault = azJson(['keyvault', 'show', '--name', name, '--resource-group', resourceGroup]); } catch { vault = null; }
  if (!vault) {
    const location = azJson(['group', 'show', '--name', resourceGroup]).location;
    vault = azJson(['keyvault', 'create', '--name', name, '--resource-group', resourceGroup, '--location', location,
      '--enable-rbac-authorization', 'false', '--enabled-for-template-deployment', 'true', '--retention-days', '90']);
  }
  az(['keyvault', 'set-policy', '--name', name, '--resource-group', resourceGroup, '--object-id', currentPrincipalObjectId(),
    '--secret-permissions', 'get', 'list', 'set', '--output', 'none']);
  return { name, id: vault.id };
}
// Returns the existing secret value, or creates it once. Values are never printed.
function ensureSecretValue(vaultName, secretName, factory) {
  try {
    const existing = azJson(['keyvault', 'secret', 'show', '--vault-name', vaultName, '--name', secretName]);
    if (existing?.value) return { value: existing.value, created: false };
  } catch { /* secret does not exist yet */ }
  const value = factory();
  az(['keyvault', 'secret', 'set', '--vault-name', vaultName, '--name', secretName, '--value', value, '--output', 'none']);
  return { value, created: true };
}
function setSecretValue(vaultName, secretName, value) {
  az(['keyvault', 'secret', 'set', '--vault-name', vaultName, '--name', secretName, '--value', value, '--output', 'none']);
}
async function agentPublicIp() {
  const response = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(20000) });
  const ip = (await response.text()).trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('cannot_detect_agent_ip_for_postgres_firewall');
  return ip;
}
// Private layout: the server has no public endpoint, so a pipeline agent cannot reach it. The
// login is created by a short-lived Container Apps job inside the shared private environment;
// the job, which holds the passwords as secrets, is deleted again whatever the outcome.
const DB_INIT_IMAGE = 'mcp-tools/postgres:16-alpine';
const MYSQL_INIT_IMAGE = 'mcp-tools/mysql:8.4';
// The mysql client reads the admin password from MYSQL_PWD, so it never appears in the command line.
const MYSQL_INIT_COMMAND = 'printf "%s" "$INIT_SQL" | mysql --protocol=TCP --ssl-mode=REQUIRED --connect-timeout=30 --host="$MYSQL_HOST" --port="$MYSQL_TCP_PORT" --user="$MYSQL_ADMIN" "$MYSQL_DATABASE"';
const JOBS_API = '2024-03-01';
function armUrl(id, suffix = '') { return `https://management.azure.com${id}${suffix}?api-version=${JOBS_API}`; }
async function runPrivateDatabaseInit({ app, contract, fqdn, database, adminPassword, appPassword, engine = 'postgres' }) {
  const mysql = engine === 'mysql';
  const initImage = mysql ? MYSQL_INIT_IMAGE : DB_INIT_IMAGE;
  const initSource = mysql ? 'docker.io/library/mysql:8.4' : 'docker.io/library/postgres:16-alpine';
  const { subscriptionId, resourceGroup, privateNetwork, acrManagedIdentity } = app.deploymentTarget;
  const [registryOwner, acr] = Object.entries(app.registries || {})[0] || [];
  if (!acr) throw new Error(`private_${engine}_requires_container_registry`);
  try { az(['acr', 'repository', 'show', '--name', acr, '--image', initImage, '--output', 'none']); }
  catch { az(['acr', 'import', '--name', acr, '--source', initSource, '--image', initImage, '--force', '--output', 'none']); }
  // Admin user disabled: the job pulls with the container app's AcrPull identity instead of registry credentials.
  const ownerApp = contract?.resources?.find(r => r.logicalName === registryOwner);
  if (acrManagedIdentity && !ownerApp) throw new Error(`private_${engine}_registry_identity_missing`);
  const pullIdentityId = acrManagedIdentity
    ? `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${acrPullIdentityName(ownerApp.azureName)}`
    : null;
  const credentials = acrManagedIdentity ? null : azJson(['acr', 'credential', 'show', '--name', acr]);
  const location = azJson(['resource', 'show', '--ids', privateNetwork.environmentId, '--query', '{location:location}']).location;
  const name = `dbinit-${app.registeredSlug}`.slice(0, 32).replace(/-+$/g, '');
  const jobId = `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.App/jobs/${name}`;
  const spec = { location, ...(pullIdentityId ? { identity: { type: 'UserAssigned', userAssignedIdentities: { [pullIdentityId]: {} } } } : {}),
    properties: { environmentId: privateNetwork.environmentId,
    configuration: { triggerType: 'Manual', replicaTimeout: 600, replicaRetryLimit: 0,
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 },
      secrets: [{ name: 'admin-password', value: adminPassword },
        { name: 'init-sql', value: mysql ? mysqlAppUserSql(database, appPassword) : appDatabaseUserSql(database, appPassword) },
        ...(credentials ? [{ name: 'registry-password', value: credentials.passwords[0].value }] : [])],
      registries: [credentials
        ? { server: `${acr}.azurecr.io`, username: credentials.username, passwordSecretRef: 'registry-password' }
        : { server: `${acr}.azurecr.io`, identity: pullIdentityId }] },
    template: { containers: [{ name: 'dbinit', image: `${acr}.azurecr.io/${initImage}`,
      command: ['/bin/sh', '-c', mysql ? MYSQL_INIT_COMMAND : 'printf "%s" "$INIT_SQL" | psql -X -q -v ON_ERROR_STOP=1'],
      env: mysql ? [{ name: 'MYSQL_HOST', value: fqdn }, { name: 'MYSQL_TCP_PORT', value: String(MYSQL_PORT) }, { name: 'MYSQL_ADMIN', value: MYSQL_ADMIN_USER },
        { name: 'MYSQL_DATABASE', value: database }, { name: 'MYSQL_PWD', secretRef: 'admin-password' }, { name: 'INIT_SQL', secretRef: 'init-sql' }]
      : [{ name: 'PGHOST', value: fqdn }, { name: 'PGPORT', value: '5432' }, { name: 'PGUSER', value: 'appadmin' },
        { name: 'PGDATABASE', value: database }, { name: 'PGSSLMODE', value: 'require' }, { name: 'PGCONNECT_TIMEOUT', value: '30' },
        { name: 'PGPASSWORD', secretRef: 'admin-password' }, { name: 'INIT_SQL', secretRef: 'init-sql' }],
      resources: { cpu: 0.25, memory: '0.5Gi' } }] } } };
  const body = path.join(process.env.AGENT_TEMPDIRECTORY || '/tmp', `mcp-dbinit-${process.env.BUILD_BUILDID || process.pid}.json`);
  await writeFile(body, JSON.stringify(spec), { mode: 0o600 });
  try {
    az(['rest', '--method', 'put', '--url', armUrl(jobId), '--body', `@${body}`, '--output', 'none']);
    await rm(body, { force: true });
    for (let i = 0; ; i += 1) {
      const state = az(['resource', 'show', '--ids', jobId, '--query', 'properties.provisioningState', '--output', 'tsv']);
      if (state === 'Succeeded') break;
      if (state === 'Failed' || state === 'Canceled' || i >= 60) throw new Error(`database_init_job_provisioning_${String(state).toLowerCase() || 'timeout'}`);
      sleepSync(5000);
    }
    const execution = azJson(['rest', '--method', 'post', '--url', armUrl(jobId, '/start')]);
    const executionName = execution?.name || String(execution?.id || '').split('/').pop();
    if (!/^[A-Za-z0-9-]+$/.test(executionName || '')) throw new Error('database_init_job_start_failed');
    for (let i = 0; ; i += 1) {
      sleepSync(10000);
      const status = azJson(['rest', '--method', 'get', '--url', armUrl(jobId, `/executions/${executionName}`)])?.properties?.status;
      if (status === 'Succeeded') break;
      if (['Failed', 'Stopped', 'Degraded'].includes(status) || i >= 60) {
        throw new Error(`database_init_job_${String(status || 'timeout').toLowerCase()}:${name}/${executionName}:see_the_private_environment_logs`);
      }
    }
    console.log(`Database login ensured from inside the private network (${name}/${executionName}).`);
  } finally {
    await rm(body, { force: true }).catch(() => {});
    try { az(['rest', '--method', 'delete', '--url', armUrl(jobId), '--output', 'none']); } catch { console.log(`Warning: could not delete ${name}; delete it manually.`); }
  }
}
// A container app cannot move between environments. When an app predates the private layout,
// stop with an explicit instruction instead of failing deep inside the template deployment.
function assertPrivateEnvironmentMembership(app, contract) {
  const { resourceGroup, privateNetwork } = app.deploymentTarget;
  for (const c of contract.resources.filter(c => ['containerapp', 'worker'].includes(c.type))) {
    let current = '';
    try { current = az(['containerapp', 'show', '--resource-group', resourceGroup, '--name', c.azureName, '--query', 'properties.managedEnvironmentId', '--output', 'tsv']); } catch { current = ''; }
    if (current && current.toLowerCase() !== privateNetwork.environmentId.toLowerCase()) {
      throw new Error(`container_app_environment_migration_required:${c.azureName}:delete_it_once_then_redeploy_into_the_private_environment`);
    }
  }
}
// MySQL flexible server: creates the least-privilege application login and its connection string.
async function wireMysqlResources({ app, contract, vault }) {
  const { resourceGroup } = app.deploymentTarget;
  const environmentByContainer = new Map();
  for (const resource of app.deploymentManifest.resources.filter(r => r.type === 'mysql')) {
    const server = contract.resources.find(c => c.logicalName === resource.name).azureName;
    const names = mysqlSecretNames(resource.name);
    const fqdn = az(['mysql', 'flexible-server', 'show', '--resource-group', resourceGroup, '--name', server,
      '--query', 'fullyQualifiedDomainName', '--output', 'tsv']);
    const adminPassword = ensureSecretValue(vault.name, names.admin, generatePassword).value;
    const appPassword = ensureSecretValue(vault.name, names.app, generatePassword).value;
    if (app.deploymentTarget.privateNetwork) {
      await runPrivateDatabaseInit({ app, contract, fqdn, database: resource.databaseName, adminPassword, appPassword, engine: 'mysql' });
    } else {
      const mysqlClient = await import('mysql2/promise');
      const rule = `mcp-agent-${process.env.BUILD_BUILDID}`.slice(0, 79);
      const ip = await agentPublicIp();
      // az mysql names the server --name and the rule --rule-name (unlike az postgres since 2.87).
      az(['mysql', 'flexible-server', 'firewall-rule', 'create', '--resource-group', resourceGroup, '--name', server,
        '--rule-name', rule, '--start-ip-address', ip, '--end-ip-address', ip, '--output', 'none']);
      let connection = null;
      try {
        connection = await mysqlClient.createConnection({ host: fqdn, port: MYSQL_PORT, user: MYSQL_ADMIN_USER, password: adminPassword,
          database: resource.databaseName, ssl: { rejectUnauthorized: true }, connectTimeout: 30000 });
        await ensureMysqlAppUser({ connection, database: resource.databaseName, password: appPassword });
      } catch (error) {
        // Driver errors can echo connection details; never let a password reach the log.
        throw new Error(String(error?.message || error).split(adminPassword).join('***').split(appPassword).join('***'));
      } finally {
        if (connection) await connection.end().catch(() => {});
        az(['mysql', 'flexible-server', 'firewall-rule', 'delete', '--resource-group', resourceGroup, '--name', server,
          '--rule-name', rule, '--yes', '--output', 'none']);
      }
    }
    const connectionString = buildMysqlConnectionString({ fqdn, database: resource.databaseName, password: appPassword });
    setSecretValue(vault.name, names.url, connectionString);
    for (const container of app.deploymentManifest.resources) {
      if (!['containerapp', 'worker'].includes(container.type)) continue;
      if (!(container.dependsOn || []).includes(resource.name)) continue;
      environmentByContainer.set(container.name, mysqlEnvironmentVariables(connectionString));
    }
    console.log(`Database credentials ready for ${resource.name}; connection string stored in ${vault.name}.`);
  }
  return environmentByContainer;
}
// Creates the least-privilege application login and its connection string.
async function wirePostgresResources({ app, config, contract, vault }) {
  const { resourceGroup } = app.deploymentTarget;
  const { Client } = await import('pg');
  const environmentByContainer = new Map();
  for (const resource of app.deploymentManifest.resources.filter(r => r.type === 'postgres')) {
    const server = contract.resources.find(c => c.logicalName === resource.name).azureName;
    const names = secretNames(resource.name);
    const fqdn = az(['postgres', 'flexible-server', 'show', '--resource-group', resourceGroup, '--name', server,
      '--query', 'fullyQualifiedDomainName', '--output', 'tsv']);
    const adminPassword = ensureSecretValue(vault.name, names.admin, generatePassword).value;
    const appPassword = ensureSecretValue(vault.name, names.app, generatePassword).value;
    if (app.deploymentTarget.privateNetwork) {
      await runPrivateDatabaseInit({ app, contract, fqdn, database: resource.databaseName, adminPassword, appPassword });
    } else {
    const rule = `mcp-agent-${process.env.BUILD_BUILDID}`.slice(0, 79);
    const ip = await agentPublicIp();
    // az CLI 2.87 standardized these commands on --server-name for the server and --name for the rule.
    az(['postgres', 'flexible-server', 'firewall-rule', 'create', '--resource-group', resourceGroup, '--server-name', server,
      '--name', rule, '--start-ip-address', ip, '--end-ip-address', ip, '--output', 'none']);
    const client = new Client({ host: fqdn, port: 5432, user: 'appadmin', password: adminPassword,
      database: resource.databaseName, ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 30000 });
    try {
      await client.connect();
      await ensureAppDatabaseUser({ client, database: resource.databaseName, password: appPassword });
    } finally {
      await client.end().catch(() => {});
      az(['postgres', 'flexible-server', 'firewall-rule', 'delete', '--resource-group', resourceGroup, '--server-name', server,
        '--name', rule, '--yes', '--output', 'none']);
    }
    }
    const connectionString = buildConnectionString({ fqdn, database: resource.databaseName, password: appPassword });
    setSecretValue(vault.name, names.url, connectionString);
    for (const container of app.deploymentManifest.resources) {
      if (!['containerapp', 'worker'].includes(container.type)) continue;
      if (!(container.dependsOn || []).includes(resource.name)) continue;
      environmentByContainer.set(container.name, databaseEnvironmentVariables(connectionString));
    }
    console.log(`Database credentials ready for ${resource.name}; connection string stored in ${vault.name}.`);
  }
  return environmentByContainer;
}
// Generates the app template and its parameters (including Key Vault password references).
async function buildTemplates(app, config, temp, existingManagedEnvironments = [], prefix = '') {
  const bicep = path.join(temp, `${prefix}main.bicep`), armPath = path.join(temp, `${prefix}main.json`), paramsPath = path.join(temp, `${prefix}parameters.json`);
  await writeFile(bicep, generateBicepMain({ metadata: app, existingManagedEnvironments }), { mode: 0o600 });
  const params = JSON.parse(generateBicepParameters({ metadata: app }));
  params.parameters.containerImages = { value: {} };
  const postgresResources = app.deploymentManifest.resources.filter(r => r.type === 'postgres');
  // One vault per app; created on first deployment and reused afterwards.
  const mysqlResources = app.deploymentManifest.resources.filter(r => r.type === 'mysql');
  const vault = postgresResources.length || mysqlResources.length ? ensureAppSecretsVault(app.registeredSlug, app.deploymentTarget, resourceNamePlan(app)?.secretsVaultName) : null;
  for (const r of postgresResources) {
    const configured = config.security.postgresAdminSecret;
    const names = secretNames(r.name);
    if (!configured) ensureSecretValue(vault.name, names.admin, generatePassword);
    const ref = configured
      ? { keyVault: { id: configured.vaultId }, secretName: configured.secretName, ...(configured.secretVersion ? { secretVersion: configured.secretVersion } : {}) }
      : { keyVault: { id: vault.id }, secretName: names.admin };
    params.parameters[`postgres_${r.name.replace(/[^A-Za-z0-9_]/g, '_')}_adminPassword`] = { reference: ref };
  }
  // MySQL administrator passwords always live in the per-app vault.
  for (const r of mysqlResources) {
    const names = mysqlSecretNames(r.name);
    ensureSecretValue(vault.name, names.admin, generatePassword);
    params.parameters[`mysql_${r.name.replace(/[^A-Za-z0-9_]/g, '_')}_adminPassword`] = { reference: { keyVault: { id: vault.id }, secretName: names.admin } };
  }
  await writeFile(paramsPath, JSON.stringify(params), { mode: 0o600 });
  az(['bicep', 'build', '--file', bicep, '--outfile', armPath]);
  assertArmPolicy(await jsonFile(armPath));
  return { armPath, paramsPath, params, vault };
}
// New dev app only: create each capacity-sensitive resource group in its own deployment, in
// STAGE_ORDER, so a region without capacity fails before the app owns anything there.
async function deployStages(app, config, temp) {
  const { resourceGroup } = app.deploymentTarget;
  const { armPath, paramsPath } = await buildTemplates(app, config, temp, [], `stage-${app.placement.location}-`);
  for (const stage of stageTemplates(await jsonFile(armPath))) {
    const file = path.join(temp, `stage-${app.placement.location}-${stage.name}.json`);
    assertArmPolicy(stage.template);
    await writeFile(file, JSON.stringify(stage.template), { mode: 0o600 });
    const name = `${`mcp-${app.registeredSlug}`.slice(0, 40)}-${stage.name}-${app.placement.location}`.slice(0, 64);
    console.log(`Creating ${stage.name} in ${app.placement.location} (${name}).`);
    az(['deployment', 'group', 'create', '--name', name, '--resource-group', resourceGroup, '--template-file', file,
      '--parameters', '@' + paramsPath, '--output', 'none']);
  }
}
// Creates the shared per-region dev environment. Its template passes the same ARM policy check.
async function deploySharedEnvironment(spec, resourceGroup, temp) {
  const bicep = path.join(temp, `shared-${spec.location}.bicep`), arm = path.join(temp, `shared-${spec.location}.json`);
  await writeFile(bicep, generateSharedEnvironmentBicep(spec), { mode: 0o600 });
  az(['bicep', 'build', '--file', bicep, '--outfile', arm]);
  assertArmPolicy(await jsonFile(arm));
  az(['deployment', 'group', 'create', '--name', `mcp-shared-${spec.location}`.slice(0, 64), '--resource-group', resourceGroup,
    '--template-file', arm, '--output', 'none']);
}
// True only when this VibeApps instance already stores a gateway secret for the app. An older VibeApps
// without gateway-secret support never reports it, so its apps are never left refusing proxied traffic.
async function vibeAppsHasGatewaySecret(applicationEngineUrl, config, slug) {
  try {
    const response = await fetch(`${applicationEngineUrl}/api/pipeline/apps/${encodeURIComponent(slug)}`, {
      headers: { 'x-pipeline-client-id': config.pipelineClientId }, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok) return false;
    return (await response.json())?.app?.gatewaySecretConfigured === true;
  } catch { return false; }
}
// First registration with a gateway secret: VibeApps now holds the value, so the container can start
// requiring it. Set the secret again here, since an unchanged container skipped the update in deploy().
async function wireGatewaySecretAfterRegistration({ applicationEngineUrl, config, app, resourceGroup, containerAppName, gatewaySecret }) {
  if (!(await vibeAppsHasGatewaySecret(applicationEngineUrl, config, app.registeredSlug))) {
    console.log('VibeApps did not confirm the gateway secret (older VibeApps); GATEWAY_SECRET is not set on the container yet.');
    return false;
  }
  azRetry(['containerapp', 'secret', 'set', '--resource-group', resourceGroup, '--name', containerAppName,
    '--secrets', `${GATEWAY_SECRET_CONTAINER_SECRET}=${gatewaySecret}`, '--output', 'none']);
  azRetry(['containerapp', 'update', '--resource-group', resourceGroup, '--name', containerAppName,
    '--set-env-vars', `GATEWAY_SECRET=secretref:${GATEWAY_SECRET_CONTAINER_SECRET}`, '--output', 'none']);
  console.log(`Gateway secret registered with VibeApps and wired into ${containerAppName} as GATEWAY_SECRET.`);
  return true;
}
async function deploy(root, app, config, output) {
  // Repeat validation after the human gate, then deploy the exact checked-out commit, never latest main.
  await verifyMain(config, app);
  const build = await jsonFile(path.join(output, 'build.json'));
  if (build.commit !== process.env.BUILD_SOURCEVERSION || build.slug !== app.slug || build.environment !== app.environment) throw new Error('build_artifact_identity_mismatch');
  await assertSafeTree(output);
  const { subscriptionId, resourceGroup } = app.deploymentTarget;
  az(['account', 'set', '--subscription', subscriptionId]);
  // The resource group must already exist; this workflow cannot create arbitrary groups.
  az(['group', 'show', '--name', resourceGroup, '--output', 'none']);
  const temp = path.join(process.env.AGENT_TEMPDIRECTORY || '/tmp', `mcp-approved-${process.env.BUILD_BUILDID}`);
  await mkdir(temp, { recursive: true, mode: 0o700 });
  console.log(`Deployment target: ${app.environment} / ${subscriptionId} / ${resourceGroup} / ${app.registeredSlug}${app.deploymentTarget.privateNetwork ? ' (private network)' : ''}`);
  // Dev only: pick the region (pinned once the app exists) and its shared environment.
  // Name protection first: names that already exist in Azure are kept exactly as they are.
  const plannedApp = structuredClone(app);
  const listResources = () => azJson(['resource', 'list', '--resource-group', resourceGroup, '--query', '[].{id:id,name:name,type:type,location:location}']);
  // Re-read before every use: fallback cleanup may have removed a resource in the meantime.
  const adoptNow = (log) => adoptExistingNames(plannedApp, listResources(), log);
  if (usesSharedDevEnvironment(app)) Object.assign(app, adoptNow().app);
  const guardNames = (candidate) => { if (usesSharedDevEnvironment(plannedApp)) assertNoDuplicateResources(plannedApp, candidate, listResources()); };
  const ownedNames = [
    ...buildBicepDeploymentContract({ slug: app.registeredSlug, manifest: app.deploymentManifest, deploymentTarget: app.deploymentTarget, namePlan: resourceNamePlan(app) })
      .resources.flatMap(r => [r.azureName, r.environmentName, r.registryName, r.nfsStorageName]),
    ...managedEnvironmentSpecs(app).map(s => s.name), ...Object.values(app.registries || {}), resourceNamePlan(app)?.vnetName,
    ...(usesSharedDevEnvironment(app) ? regionalNameVariants(plannedApp) : []),
  ];
  const placement = await resolveDevPlacement({ app, names: ownedNames, azJson, checkRegion: createRegionChecker({ app, azJson }),
    deployShared: spec => deploySharedEnvironment(spec, resourceGroup, temp),
    stageApp: candidate => {
      const fresh = adoptNow(() => {});
      const staged = withRegionalNames({ ...fresh.app, placement: candidate }, candidate.location, fresh.adopted);
      guardNames(staged);
      return deployStages(staged, config, temp);
    },
    remove: leftover => az(['resource', 'delete', '--ids', leftover.id, '--output', 'none']) });
  if (placement?.mode === 'shared') {
    const fresh = adoptNow();
    Object.assign(app, withRegionalNames(fresh.app, placement.location, fresh.adopted));
  }
  guardNames(app);
  if (placement) app.placement = placement;
  if (app.deploymentTarget.privateNetwork) {
    assertPrivateEnvironmentMembership(app, buildBicepDeploymentContract({ slug: app.registeredSlug, manifest: app.deploymentManifest, deploymentTarget: app.deploymentTarget, namePlan: resourceNamePlan(app) }));
  }
  const environmentSpecs = managedEnvironmentSpecs(app);
  const readiness = () => prepareManagedEnvironments({ specs: environmentSpecs, resourceGroup, azJson });
  const existingManagedEnvironments = await readiness();
  const { armPath, paramsPath, params, vault } = await buildTemplates(app, config, temp, existingManagedEnvironments);
  // Dev trades strict repeatability for speed: unchanged infrastructure, images and revisions are reused.
  // Prod always runs the full provision and build so an approved commit is deployed from scratch.
  const fastPath = app.environment === 'dev';
  // No separate validate pass: deployment create runs the same validation server-side.
  const infraHash = createHash('sha256').update(await readFile(armPath)).update('\0')
    .update(JSON.stringify(params)).update('\0').update(`${subscriptionId}/${resourceGroup}`).digest('hex');
  const deploymentName = (fastPath ? `mcp-${app.registeredSlug}-${infraHash.slice(0, 12)}` : `mcp-${app.registeredSlug}-${process.env.BUILD_BUILDID}`).slice(0, 64);
  let provisioned = null;
  if (fastPath) {
    try { provisioned = azJson(['deployment', 'group', 'show', '--resource-group', resourceGroup, '--name', deploymentName]).properties?.provisioningState; } catch { provisioned = null; }
  }
  if (provisioned === 'Succeeded') console.log(`Infrastructure unchanged (${deploymentName}); skipping provisioning.`);
  else await provisionWithReadiness({ readiness, provision: () => az(['deployment', 'group', 'create', '--name', deploymentName, '--resource-group', resourceGroup, '--template-file', armPath, '--parameters', '@' + paramsPath, '--output', 'none']) });
  const contract = buildBicepDeploymentContract({ slug: app.registeredSlug, manifest: app.deploymentManifest, deploymentTarget: app.deploymentTarget, namePlan: resourceNamePlan(app) });
  const databaseEnvironment = vault ? await wirePostgresResources({ app, config, contract, vault }) : new Map();
  const mysqlEnvironment = vault ? await wireMysqlResources({ app, contract, vault }) : new Map();
  // Each environment registers with its own VibeApps instance (dev.vibeapps / vibeapps).
  const applicationEngineUrl = normalizeApplicationEngineUrl(config.applicationEngineUrls?.[app.environment] || '');
  // AUTH-01: the registered web container gets a per-app gateway secret, kept in the app's vault and
  // sent to VibeApps at registration. GATEWAY_SECRET is set on the container only once VibeApps holds
  // the same value, so proxied requests never start failing during the rollout.
  const gatewayResource = app.deploymentManifest.resources.some(r => r.type === 'staticwebsite')
    ? null : app.deploymentManifest.resources.find(r => r.type === 'containerapp');
  let gatewaySecret = null, gatewayWired = false;
  if (gatewayResource) {
    const secretsVault = vault || ensureAppSecretsVault(app.registeredSlug, app.deploymentTarget, resourceNamePlan(app)?.secretsVaultName);
    const stored = ensureSecretValue(secretsVault.name, GATEWAY_SECRET_VAULT_NAME, generateGatewaySecret);
    gatewaySecret = stored.value;
    gatewayWired = !stored.created && await vibeAppsHasGatewaySecret(applicationEngineUrl, config, app.registeredSlug);
  }
  const resources = [];
  for (const r of app.deploymentManifest.resources) {
    const c = contract.resources.find(c => c.logicalName === r.name);
    const enriched = { ...r };
    if (['containerapp', 'worker'].includes(r.type)) {
      // The MCP emits the registry name with the commit; the template and the build must agree on it.
      const acr = app.registries?.[r.name];
      if (!acr) throw new Error(`container_registry_name_missing:${r.name}`);
      // The image is built for one environment, so the base path is a build argument as well.
      const buildArgs = basePathEnvironment(app);
      // Dev tags by build-context content, so an unchanged app reuses the image already in the registry.
      const version = fastPath ? (await directoryHash(path.join(root, r.repoPath), JSON.stringify(buildArgs))).slice(0, 12) : process.env.BUILD_BUILDID;
      const tag = `${app.registeredSlug}-${r.name}:${version}`;
      let cached = false;
      if (fastPath) {
        try { az(['acr', 'repository', 'show', '--name', acr, '--image', tag, '--output', 'none']); cached = true; } catch { cached = false; }
      }
      if (cached) console.log(`Image ${tag} already present in ${acr}; skipping container build.`);
      else az(['acr', 'build', '--registry', acr, '--image', tag,
        ...Object.entries(buildArgs).flatMap(([key, value]) => ['--build-arg', `${key}=${value}`]),
        path.join(root, r.repoPath), '--output', 'none']);
      // Registry credentials are declared by the generated template, so no separate registry set call is needed.
      const image = acr + '.azurecr.io/' + tag;
      const containerEnvironment = { ...buildArgs }, secretRefs = {};
      const environment = databaseEnvironment.get(r.name);
      if (environment) {
        Object.assign(containerEnvironment, { PGHOST: environment.PGHOST, PGPORT: environment.PGPORT,
          PGUSER: environment.PGUSER, PGDATABASE: environment.PGDATABASE, PGSSLMODE: 'require' });
        Object.assign(secretRefs, { DATABASE_URL: 'database-url', PGPASSWORD: 'pgpassword' });
        enriched.databaseWired = true;
      }
      const mysqlEnv = mysqlEnvironment.get(r.name);
      if (mysqlEnv) {
        Object.assign(containerEnvironment, { MYSQL_HOST: mysqlEnv.MYSQL_HOST, MYSQL_PORT: mysqlEnv.MYSQL_PORT,
          MYSQL_USER: mysqlEnv.MYSQL_USER, MYSQL_DATABASE: mysqlEnv.MYSQL_DATABASE, MYSQL_SSL_MODE: mysqlEnv.MYSQL_SSL_MODE });
        Object.assign(secretRefs, { DATABASE_URL: 'database-url', MYSQL_PASSWORD: 'mysql-password' });
        enriched.databaseWired = true;
      }
      const gatewayContainer = gatewayResource?.name === r.name;
      if (gatewayContainer && gatewayWired) secretRefs.GATEWAY_SECRET = GATEWAY_SECRET_CONTAINER_SECRET;
      let running = null;
      if (fastPath) {
        try { running = azJson(['containerapp', 'show', '--resource-group', resourceGroup, '--name', c.azureName, '--query', 'properties.template.containers[0]']); } catch { running = null; }
      }
      if (fastPath && containerUpToDate(running, image, containerEnvironment, secretRefs)) {
        console.log(`Container ${c.azureName} already runs ${tag} with the expected configuration; skipping update.`);
      } else {
        // Credentials are stored as container-app secrets and referenced by env vars, never as plaintext env values.
        const secrets = {
          ...(environment ? { 'database-url': environment.DATABASE_URL, 'pgpassword': environment.PGPASSWORD } : {}),
          ...(mysqlEnv ? { 'database-url': mysqlEnv.DATABASE_URL, 'mysql-password': mysqlEnv.MYSQL_PASSWORD } : {}),
          ...(gatewayContainer ? { [GATEWAY_SECRET_CONTAINER_SECRET]: gatewaySecret } : {}),
        };
        if (Object.keys(secrets).length) {
          azRetry(['containerapp', 'secret', 'set', '--resource-group', resourceGroup, '--name', c.azureName,
            '--secrets', ...Object.entries(secrets).map(([key, value]) => `${key}=${value}`), '--output', 'none']);
        }
        // Image and environment land in a single revision instead of two sequential updates.
        const update = ['containerapp', 'update', '--resource-group', resourceGroup, '--name', c.azureName, '--image', image,
          '--set-env-vars', ...Object.entries(containerEnvironment).map(([key, value]) => `${key}=${value}`),
          ...Object.entries(secretRefs).map(([key, value]) => `${key}=secretref:${value}`)];
        azRetry([...update, '--output', 'none']);
      }
      Object.assign(enriched, { containerAppName: c.azureName, containerRegistry: acr, containerImage: image });
    } else if (r.type === 'staticwebsite') {
      const key = azJson(['storage', 'account', 'keys', 'list', '--resource-group', resourceGroup, '--account-name', c.azureName])[0].value;
      az(['storage', 'blob', 'service-properties', 'update', '--account-name', c.azureName, '--account-key', key, '--static-website', '--index-document', r.indexPath, '--404-document', r.indexPath, '--output', 'none']);
      for (const container of ['static-apps', '$web']) az(['storage', 'blob', 'upload-batch', '--account-name', c.azureName, '--account-key', key, '--destination', container, '--source', path.join(output, r.name), '--overwrite', '--output', 'none']);
      Object.assign(enriched, { staticStorageAccount: c.azureName, staticContainer: 'static-apps', staticIndexPath: r.indexPath });
    } else if (r.type === 'queue') {
      const storage = contract.resources.find(c => c.type === 'storageaccount' && r.dependsOn.includes(c.logicalName));
      Object.assign(enriched, { storageAccountName: storage.azureName, queueName: r.queueName });
    } else {
      const field = { storageaccount: 'storageAccountName', keyvault: 'vaultName', postgres: 'serverName', mysql: 'serverName', redis: 'redisName' }[r.type];
      if (field) enriched[field] = c.azureName;
      if (r.type === 'keyvault') {
        console.log(keyVaultOwnerObjectId(app)
          ? `Key Vault ${c.azureName}: app owner ${app.ownerEmail} can set secrets (set only): az keyvault secret set --vault-name ${c.azureName} --name <secret-name> --value <secret-value>`
          : `Key Vault ${c.azureName}: no app owner recorded, nobody can set secrets yet; redeploy as the owner.`);
      }
      if (r.type === 'postgres' || r.type === 'mysql') Object.assign(enriched, { secretsVault: vault?.name, databaseName: r.databaseName });
    }
    resources.push(enriched);
  }
  const firstStatic = resources.find(r => r.type === 'staticwebsite'), firstWeb = resources.find(r => r.type === 'containerapp');
  if (!firstStatic && !firstWeb) throw new Error('registration_requires_staticwebsite_or_containerapp');
  const body = { deploymentMode: 'upsert', slug: app.registeredSlug, environment: app.environment, name: app.environment === 'dev' ? `${app.name} (dev)` : app.name, description: app.description || '',
    ownerEmail: app.ownerEmail, ownerName: app.ownerName, kind: firstStatic ? 'static' : 'container',
    deploymentManifest: { version: 1, resources }, resources,
    pipelineProject: process.env.SYSTEM_TEAMPROJECT, pipelineRepository: process.env.BUILD_REPOSITORY_NAME,
    pipelineDefinition: process.env.BUILD_DEFINITIONNAME, pipelineRunId: process.env.BUILD_BUILDID, commitSha: process.env.BUILD_SOURCEVERSION };
  if (firstStatic) Object.assign(body, { staticStorageAccount: firstStatic.staticStorageAccount, staticContainer: 'static-apps', staticIndexPath: firstStatic.staticIndexPath });
  else {
    const fqdn = az(['containerapp', 'show', '--resource-group', resourceGroup, '--name', firstWeb.containerAppName, '--query', 'properties.configuration.ingress.fqdn', '--output', 'tsv']);
    if (!/^[a-z0-9.-]+$/i.test(fqdn)) throw new Error('invalid_container_fqdn');
    body.containerUrl = `https://${fqdn}/`;
  }
  if (gatewaySecret && body.kind === 'container') body.gatewaySecret = gatewaySecret;
  const response = await fetch(applicationEngineUrl + '/api/pipeline/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pipeline-client-id': config.pipelineClientId },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`registration_failed:${response.status}`);
  if (gatewaySecret && body.kind === 'container' && !gatewayWired) {
    await wireGatewaySecretAfterRegistration({ applicationEngineUrl, config, app, resourceGroup,
      containerAppName: contract.resources.find(c => c.logicalName === gatewayResource.name).azureName, gatewaySecret });
  }
  console.log(`${app.environment === 'dev' ? 'Dev branch commit' : 'Approved merged commit'} deployed to ${resourceGroup} and registered as ${app.registeredSlug} in ${applicationEngineUrl} successfully.`);
}
export async function main() {
  const trusted = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const config = await jsonFile(path.join(trusted, 'pipelines/deployment-target.json'));
  if (config.security?.mode !== 'simple') throw new Error('deployment_runtime_mode_mismatch');
  // The pipeline file declares the environment; a prod-only commit can never be deployed by the
  // unapproved dev pipeline, and a dev commit can never reach the prod resource group.
  const environment = normalizeDeploymentEnvironment(process.env.APP_DEPLOYMENT_ENVIRONMENT);
  const t = config.environments?.[environment];
  if (!t) throw new Error(`deployment_environment_not_configured:${environment}`);
  if (t.environment !== environment) throw new Error('deployment_environment_mismatch');
  const suffix = environment === 'prod' ? '_PROD' : '_DEV';
  const validated = appDeploymentConfig({ environment, env: { APP_DEPLOYMENT_SUBSCRIPTION_ID: t.subscriptionId, APP_DEPLOYMENT_RESOURCE_GROUP: t.resourceGroup, APP_DEPLOYMENT_RESOURCE_GROUP_DEV: t.resourceGroup, APP_DEPLOYMENT_RESOURCE_GROUP_PROD: t.resourceGroup, APP_DEPLOYMENT_SERVICE_CONNECTION: t.serviceConnection, APP_DEPLOYMENT_AGENT_POOL: t.agentPool, APP_DEPLOYMENT_VM_IMAGE: t.vmImage,
    ...(t.privateNetwork ? { [`APP_DEPLOYMENT_PRIVATE_ENVIRONMENT_ID${suffix}`]: t.privateNetwork.environmentId,
      [`APP_DEPLOYMENT_PRIVATE_ENDPOINT_SUBNET_ID${suffix}`]: t.privateNetwork.privateEndpointSubnetId,
      [`APP_DEPLOYMENT_POSTGRES_PRIVATE_DNS_ZONE_ID${suffix}`]: t.privateNetwork.postgresPrivateDnsZoneId,
      ...(t.privateNetwork.mysqlPrivateDnsZoneId ? { [`APP_DEPLOYMENT_MYSQL_PRIVATE_DNS_ZONE_ID${suffix}`]: t.privateNetwork.mysqlPrivateDnsZoneId } : {}) } : {}) } });
  if (settingsHash(validated) !== settingsHash(t) || config.workflowVersion !== DEPLOYMENT_WORKFLOW_VERSION) throw new Error('deployment_runtime_config_invalid');
  if (!config.applicationEngineUrls?.[environment]) throw new Error(`application_engine_url_not_configured:${environment}`);
  normalizeApplicationEngineUrl(config.applicationEngineUrls[environment]);
  const root = path.resolve(process.env.APP_ROOT), app = await loadApprovedApp(root, config, environment);
  const phase = process.argv[2];
  if (phase === 'validate') await verifyMain(config, app);
  else if (phase === 'build-static') await buildStatic(root, app, process.env.STATIC_OUTPUT);
  else if (phase === 'deploy') await deploy(root, app, config, process.env.STATIC_OUTPUT);
  else throw new Error('unknown_runner_phase');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
