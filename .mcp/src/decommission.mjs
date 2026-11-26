import { createHash } from 'node:crypto';
import { validateNamePlan } from './resource-naming.mjs';
import { registeredAppSlug } from './deployment-environments.mjs';
import { regionalNameCandidates } from './dev-region-placement.mjs';

// Decommissioning removes an app's Azure resources. It is deliberately narrow:
//  - the delete list is derived from the app's saved resourceNaming plan, never from tags or guesses;
//  - only the resource types below can ever be deleted;
//  - every name must belong to the app being removed, and shared platform resources are skipped;
//  - data-bearing resources are only deleted when the requester explicitly asks for it.
// Nothing in this module talks to Azure: apply receives the az runners from its caller.
export const DECOMMISSION_WORKFLOW_VERSION = 'decommission-dev-approved-v1';

// Dev only for now. Prod is added later, behind stricter approval.
export const DECOMMISSION_ENVIRONMENTS = Object.freeze(['dev']);

export function assertDecommissionEnvironment(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (id === 'prod') throw new Error('decommission_environment_not_supported:prod:dev_only_for_now');
  if (!DECOMMISSION_ENVIRONMENTS.includes(id)) throw new Error(`invalid_decommission_environment:${DECOMMISSION_ENVIRONMENTS.join('_or_')}`);
  return id;
}

export const DECOMMISSION_ARM_TYPES = Object.freeze({
  containerApp: 'Microsoft.App/containerApps',
  managedEnvironment: 'Microsoft.App/managedEnvironments',
  identity: 'Microsoft.ManagedIdentity/userAssignedIdentities',
  postgres: 'Microsoft.DBforPostgreSQL/flexibleServers',
  redis: 'Microsoft.Cache/redis',
  storage: 'Microsoft.Storage/storageAccounts',
  registry: 'Microsoft.ContainerRegistry/registries',
  vault: 'Microsoft.KeyVault/vaults',
  vnet: 'Microsoft.Network/virtualNetworks',
});
const ALLOWED_TYPES = new Set(Object.values(DECOMMISSION_ARM_TYPES));

// Order matters: dependents are removed before what they depend on.
const ORDER = { app: 10, identity: 20, environment: 30, postgres: 40, redis: 41, storage: 50, registry: 60, vault: 70, vnet: 80 };

// Shared dev platform resources. The slug check below already rejects them; this is a second,
// explicit fence so a future naming change cannot silently widen the blast radius.
const PROTECTED_NAME_PATTERNS = [/^cae-shared-/i, /^vnet-shared-/i, /^acr-?shared/i, /^kv-?shared/i, /^id-?shared/i];

const SLUG = /^[a-z][a-z0-9-]{2,62}$/;
const compact = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
const flag = (value) => value === true || /^(1|true|yes)$/i.test(String(value ?? '').trim());

export function nameBelongsToApp(name, registeredSlug) {
  // Names are the slug, possibly truncated to the provider limit, plus a hash. The first ten
  // characters of the slug survive every truncation the naming rules apply.
  const stem = compact(registeredSlug).slice(0, 10);
  return stem.length >= 3 && compact(name).includes(stem);
}

export function isProtectedName(name, extraProtected = []) {
  const lower = String(name).toLowerCase();
  return PROTECTED_NAME_PATTERNS.some((pattern) => pattern.test(lower))
    || extraProtected.some((item) => String(item).trim().toLowerCase() === lower);
}

export function parseProtectedNames(value) {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

export function armId({ subscriptionId, resourceGroup, type, name }) {
  return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/${type}/${name}`;
}

// User-assigned identity that pulls the container app's images (INFRA-01). Mirrors
// acrPullIdentityName in custom-tools.mjs; the runner passes the real function in.
const defaultIdentityName = (containerAppName) => `id-${containerAppName}`.slice(0, 128).replace(/-+$/g, '');

/**
 * Build the delete plan for one app in one environment.
 * @param {object} input
 * @param {object} input.app        .appengine/app.json of the app repository
 * @param {string} input.environment only 'dev' is supported
 * @param {{subscriptionId:string,resourceGroup:string}} input.target pipeline-supplied target
 * @param {{deleteData?:boolean,purgeVaults?:boolean}} [input.flags]
 */
export function buildDecommissionPlan({ app, environment, target, flags = {}, identityNameFor = defaultIdentityName, protectedNames = [] }) {
  const env = assertDecommissionEnvironment(environment);
  if (!SLUG.test(app?.slug || '')) throw new Error('invalid_app_slug');
  const registeredSlug = registeredAppSlug(app.slug, env);
  if (!target?.subscriptionId || !target?.resourceGroup) throw new Error('decommission_target_missing');
  const naming = app.resourceNaming?.environments?.[env];
  if (app.resourceNaming && app.resourceNaming.version !== 2) throw new Error('decommission_resource_naming_unsupported');
  if (!naming) throw new Error(`decommission_resource_naming_missing:${env}:redeploy_the_app_once_so_its_resource_names_are_recorded`);
  // Subscription and resource group must match what the pipeline itself was generated with.
  validateNamePlan(naming, target);

  const wantData = flag(flags.deleteData);
  const wantPurge = flag(flags.purgeVaults);
  const items = new Map();
  const kept = [];

  function add(group, type, name, extra = {}) {
    if (!ALLOWED_TYPES.has(type)) throw new Error(`decommission_type_not_allowed:${type}`);
    if (!nameBelongsToApp(name, registeredSlug) || isProtectedName(name, protectedNames)) {
      // The shared Container Apps environment is expected in dev: it is skipped, not an error.
      if (group === 'environment') {
        kept.push({ group, type, name, reason: 'shared_environment_not_owned_by_this_app' });
        return;
      }
      throw new Error(`decommission_name_not_owned_by_app:${name}`);
    }
    const id = armId({ subscriptionId: target.subscriptionId, resourceGroup: target.resourceGroup, type, name });
    const key = id.toLowerCase();
    if (items.has(key)) return;
    const item = { group, order: ORDER[group], type, name, id, dataBearing: Boolean(extra.dataBearing),
      ...(extra.regional ? { candidates: regionalNameCandidates(name) } : {}),
      ...(extra.optional ? { optional: true } : {}), ...(extra.purge ? { purge: true } : {}),
      ...(group === 'environment' ? { onlyIfEmpty: true } : {}) };
    if (item.dataBearing && !wantData) {
      kept.push({ ...item, reason: 'data_resource_kept_unless_deleteData_is_requested' });
      return;
    }
    items.set(key, item);
  }

  for (const key of Object.keys(naming.resources).sort()) {
    const r = naming.resources[key];
    switch (r.type) {
      case 'containerapp':
      case 'worker':
        add('app', DECOMMISSION_ARM_TYPES.containerApp, r.azureName);
        add('identity', DECOMMISSION_ARM_TYPES.identity, identityNameFor(r.azureName), { optional: true });
        add('environment', DECOMMISSION_ARM_TYPES.managedEnvironment, r.environmentName);
        add('registry', DECOMMISSION_ARM_TYPES.registry, r.registryName);
        if (r.nfsStorageName) add('storage', DECOMMISSION_ARM_TYPES.storage, r.nfsStorageName, { dataBearing: true });
        break;
      case 'staticwebsite':
        // Static site content is rebuilt on every deploy, so it is not treated as app data.
        add('storage', DECOMMISSION_ARM_TYPES.storage, r.azureName);
        break;
      case 'storageaccount':
        add('storage', DECOMMISSION_ARM_TYPES.storage, r.azureName, { dataBearing: true });
        break;
      case 'postgres':
        add('postgres', DECOMMISSION_ARM_TYPES.postgres, r.azureName, { dataBearing: true, regional: true });
        break;
      case 'redis':
        add('redis', DECOMMISSION_ARM_TYPES.redis, r.azureName, { dataBearing: true, regional: true });
        break;
      case 'keyvault':
        add('vault', DECOMMISSION_ARM_TYPES.vault, r.azureName, { purge: wantPurge });
        break;
      case 'queue':
        break; // A storage queue lives inside its storage account; it is not an Azure resource of its own.
      default:
        throw new Error(`decommission_resource_type_unsupported:${r.type}`);
    }
  }
  if (naming.secretsVaultName) add('vault', DECOMMISSION_ARM_TYPES.vault, naming.secretsVaultName, { purge: wantPurge });
  if (naming.vnetName) add('vnet', DECOMMISSION_ARM_TYPES.vnet, naming.vnetName);

  const list = [...items.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const body = {
    version: 1, workflow: DECOMMISSION_WORKFLOW_VERSION, environment: env, slug: app.slug, registeredSlug,
    subscriptionId: target.subscriptionId, resourceGroup: target.resourceGroup,
    flags: { deleteData: wantData, purgeVaults: wantPurge },
    delete: list, kept,
  };
  return { ...body, hash: planHash(body) };
}

export function planHash(plan) {
  const { hash, ...body } = plan;
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

const GROUP_LABEL = {
  app: 'Container app', identity: 'Image-pull identity', environment: 'Container Apps environment', postgres: 'PostgreSQL server',
  redis: 'Redis cache', storage: 'Storage account', registry: 'Container registry', vault: 'Key Vault', vnet: 'Virtual network',
};

export function renderPlanMarkdown(plan, { deleteEnabled = false } = {}) {
  const lines = [
    `# Decommission ${plan.registeredSlug} (${plan.environment})`,
    '',
    `Resource group: \`${plan.resourceGroup}\`  `,
    `Subscription: \`${plan.subscriptionId}\`  `,
    `Plan hash: \`${plan.hash}\``,
    '',
    deleteEnabled
      ? '**Delete switch: ON.** Approving this run deletes the resources below.'
      : '**Delete switch: OFF.** This run only reports what it would delete; nothing is removed.',
    '',
    `Delete database/cache/storage data: **${plan.flags.deleteData ? 'YES (irreversible)' : 'no'}**  `,
    `Purge Key Vaults: **${plan.flags.purgeVaults ? 'YES (irreversible)' : 'no, soft-deleted for 90 days'}**`,
    '',
    '## Will be deleted, in this order',
    '',
    ...(plan.delete.length ? plan.delete.map((item, index) =>
      `${index + 1}. ${GROUP_LABEL[item.group]} \`${item.name}\`${item.dataBearing ? ' **(data)**' : ''}${item.onlyIfEmpty ? ' (only if no other app uses it)' : ''}${item.optional ? ' (if present)' : ''}${item.purge ? ' + purge' : ''}`)
      : ['Nothing.']),
    '',
    '## Kept',
    '',
    ...(plan.kept.length ? plan.kept.map((item) => `- ${GROUP_LABEL[item.group]} \`${item.name}\`: ${item.reason}`) : ['Nothing.']),
    '',
    'Existence of each resource is checked at delete time; resources already gone are reported as absent.',
    '',
  ];
  return lines.join('\n');
}

const NOT_FOUND = /ResourceNotFound|ResourceGroupNotFound|NotFound|could not be found|was not found|does not exist/i;

/**
 * Delete the planned resources. `az(args)` returns stdout and throws on failure; `azJson(args)`
 * returns parsed JSON. Both are injected so this is testable without Azure.
 */
export function applyDecommission({ plan, az, azJson, deleteEnabled = false, log = console.log }) {
  const results = [];
  const record = (item, status, detail = '') => { results.push({ name: item.name, type: item.type, status, ...(detail ? { detail } : {}) }); log(`${status.toUpperCase()}: ${item.type} ${item.name}${detail ? ` (${detail})` : ''}`); };
  const idExists = (id) => {
    try { az(['resource', 'show', '--ids', id, '--query', 'id', '--output', 'tsv']); return true; }
    catch (error) { if (NOT_FOUND.test(String(error?.message || ''))) return false; throw error; }
  };
  // Postgres/Redis may carry a region suffix in dev. Only the listed candidate names are probed;
  // two matches means the app has two servers and a human must decide which one goes.
  const resolve = (item) => {
    const names = item.candidates?.length ? item.candidates : [item.name];
    const found = names.map((name) => armId({ subscriptionId: plan.subscriptionId, resourceGroup: plan.resourceGroup, type: item.type, name })).filter(idExists);
    if (found.length > 1) throw new Error(`decommission_multiple_matches:${item.type}:${found.map((id) => id.split('/').pop()).join(',')}:resolve_manually`);
    return found[0] || null;
  };
  const environmentIsShared = (item) => {
    const apps = azJson(['containerapp', 'list', '--resource-group', plan.resourceGroup]);
    const id = item.id.toLowerCase();
    return (Array.isArray(apps) ? apps : []).some((app) => JSON.stringify(app).toLowerCase().includes(id));
  };
  let failed = null;
  for (const item of plan.delete) {
    try {
      const id = resolve(item);
      if (!id) { record(item, 'absent'); continue; }
      const actual = id.split('/').pop();
      if (item.onlyIfEmpty && environmentIsShared({ ...item, id })) { record(item, 'kept', 'other container apps still use this environment'); continue; }
      if (!deleteEnabled) { record({ ...item, name: actual }, 'dry_run', 'delete switch is off'); continue; }
      az(['resource', 'delete', '--ids', id]);
      if (item.type === DECOMMISSION_ARM_TYPES.vault && item.purge) {
        const location = az(['keyvault', 'show-deleted', '--name', item.name, '--query', 'properties.location', '--output', 'tsv']);
        az(['keyvault', 'purge', '--name', item.name, '--location', location]);
        record({ ...item, name: actual }, 'deleted', 'purged');
      } else {
        record({ ...item, name: actual }, 'deleted', item.type === DECOMMISSION_ARM_TYPES.vault ? 'soft-deleted, recoverable for 90 days' : '');
      }
    } catch (error) {
      record(item, 'failed', String(error?.message || error).split('\n')[0].slice(0, 300));
      failed = error;
      break; // Dependents come after their dependencies; stop rather than delete out of order. Re-running is safe.
    }
  }
  return { results, ok: !failed, deleteEnabled };
}
