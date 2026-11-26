import { createHash } from 'node:crypto';

// Names are a persisted contract, not a function of whichever naming policy ships next.
// Global DNS resources need a suffix; compact providers cannot accept hyphens.
const RULES = Object.freeze({
  ca: [32, false, false], cae: [60, false, false], vnet: [60, false, false],
  st: [24, true, true], acr: [50, true, true], kv: [24, false, true],
  pg: [63, false, true], mysql: [63, false, true], redis: [63, false, true], stq: [63, false, false],
});
const PREFIX = {containerapp:'ca', worker:'ca', staticwebsite:'st', storageaccount:'st', keyvault:'kv', postgres:'pg', mysql:'mysql', redis:'redis', queue:'stq'};
const keyOf = r => `${r.type}:${r.name}`;
const clean = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 8);
const symbol = s => s.replace(/[^A-Za-z0-9_]/g, '_');

function nameFor(prefix, slug, seed, used) {
  const [limit, compact, global] = RULES[prefix];
  const stem = compact ? prefix + clean(slug).replaceAll('-', '') : `${prefix}-${clean(slug)}`;
  const suffixNeeded = global || stem.length > limit || used.has(`${prefix}:${stem}`);
  const suffix = suffixNeeded ? (compact ? '' : '-') + hash(seed) : '';
  const name = stem.slice(0, limit - suffix.length).replace(/-+$/g, '') + suffix;
  if (used.has(`${prefix}:${name}`)) throw new Error(`resource_name_collision:${prefix}:${name}`);
  used.add(`${prefix}:${name}`);
  return name;
}

// Read names, never execute Bicep or code from the application repository.
function literalName(bicep, resourceSymbol) {
  if (!bicep) return null;
  const match = bicep.match(new RegExp(`resource\\s+${resourceSymbol}\\s+'[^']+'(?:\\s+existing)?\\s*=\\s*\\{\\s*name:\\s*'([a-zA-Z0-9-]+)'`));
  if (!match) throw new Error(`existing_bicep_name_unresolved:${resourceSymbol}`);
  return match[1];
}

export function validateNamePlan(plan, target) {
  if (!plan || plan.version !== 2 || !plan.resources || typeof plan.resources !== 'object') throw new Error('resource_name_plan_invalid');
  if (target?.subscriptionId && (plan.subscriptionId?.toLowerCase() !== target.subscriptionId.toLowerCase() || plan.resourceGroup?.toLowerCase() !== target.resourceGroup?.toLowerCase())) throw new Error('resource_name_plan_target_mismatch');
  const validate = (value, prefix) => {
    const [limit, compact] = RULES[prefix];
    if (typeof value !== 'string' || value.length < 3 || value.length > limit || !(compact ? /^[a-z0-9]+$/ : /^[a-z][a-z0-9-]*[a-z0-9]$/).test(value) || value.includes('--')) throw new Error(`resource_name_invalid:${prefix}`);
  };
  const used = new Set();
  const unique = (value, prefix) => {
    validate(value, prefix);
    const id = `${prefix}:${value}`;
    if (used.has(id)) throw new Error(`resource_name_collision:${id}`);
    used.add(id);
  };
  for (const [key, r] of Object.entries(plan.resources)) {
    if (!PREFIX[r.type] || !key.startsWith(`${r.type}:`)) throw new Error('resource_name_plan_type_invalid');
    unique(r.azureName, PREFIX[r.type]);
    if (['containerapp', 'worker'].includes(r.type)) {
      unique(r.environmentName, 'cae'); unique(r.registryName, 'acr');
      if (r.nfsStorageName) unique(r.nfsStorageName, 'st');
    }
  }
  if (plan.secretsVaultName) unique(plan.secretsVaultName, 'kv');
  if (plan.vnetName) unique(plan.vnetName, 'vnet');
  return plan;
}

export function createResourceNaming({ metadata, previous = null, previousBicep = '', previousConfig = {}, legacy }) {
  if (previous && previous.slug !== metadata.slug) throw new Error('resource_naming_app_identity_mismatch');
  const saved = previous?.resourceNaming || metadata.resourceNaming;
  if (saved && saved.version !== 2) throw new Error('resource_naming_version_unsupported');
  const result = saved ? structuredClone(saved) : { version: 2, environments: {} };
  const oldResources = previous?.deploymentManifest?.resources || [];
  for (const [environment, target] of Object.entries(metadata.deploymentTargets || {})) {
    const slug = environment === 'dev' ? `${metadata.slug}-dev` : metadata.slug;
    const seed = `${target.subscriptionId}:${target.resourceGroup}:${slug}`;
    let plan = result.environments[environment];
    if (plan) validateNamePlan(plan, target);
    else {
      plan = result.environments[environment] = { version: 2, subscriptionId: target.subscriptionId, resourceGroup: target.resourceGroup, resources: {} };
      // Older applications did not persist names. Preserve their established convention,
      // preferring literal names in their checked-out Bicep and emitted registry map.
      for (const resource of oldResources) {
        const entry = { type: resource.type, ...legacy(resource, slug, target) };
        const reviewEnvironment = previous.environment || 'prod';
        if (previousBicep && environment === reviewEnvironment && resource.type !== 'queue') {
          entry.azureName = literalName(previousBicep, symbol(`${resource.type}_${resource.name}`));
          if (['containerapp', 'worker'].includes(resource.type)) {
            entry.environmentName = literalName(previousBicep, symbol(`cae_${resource.name}`));
            entry.registryName = literalName(previousBicep, symbol(`acr_${resource.name}`));
            if (resource.persistence?.type === 'nfs') entry.nfsStorageName = literalName(previousBicep, symbol(`nfs_${resource.name}`));
          }
        }
        const registry = previousConfig.registries?.[environment]?.[resource.name];
        if (registry) {
          if (previousBicep && environment === reviewEnvironment && registry !== entry.registryName) throw new Error(`existing_registry_name_mismatch:${resource.name}`);
          entry.registryName = registry;
        }
        plan.resources[keyOf(resource)] = entry;
      }
      if (oldResources.some(r => r.type === 'postgres')) plan.secretsVaultName = legacy(null, slug, target).secretsVaultName;
      if (oldResources.some(r => r.persistence?.type === 'nfs')) plan.vnetName = previousBicep && environment === (previous.environment || 'prod') ? literalName(previousBicep, 'vnet') : legacy(null, slug, target).vnetName;
    }
    const used = new Set();
    for (const r of Object.values(plan.resources)) {
      used.add(`${PREFIX[r.type]}:${r.azureName}`);
      if (r.environmentName) used.add(`cae:${r.environmentName}`);
      if (r.registryName) used.add(`acr:${r.registryName}`);
      if (r.nfsStorageName) used.add(`st:${r.nfsStorageName}`);
    }
    if (plan.secretsVaultName) used.add(`kv:${plan.secretsVaultName}`);
    if (plan.vnetName) used.add(`vnet:${plan.vnetName}`);
    for (const r of metadata.deploymentManifest.resources) {
      const key = keyOf(r);
      if (!PREFIX[r.type]) throw new Error(`unsupported_naming_resource_type:${r.type}`);
      let entry = plan.resources[key];
      if (!entry) {
        entry = plan.resources[key] = { type: r.type, azureName: nameFor(PREFIX[r.type], slug, `${seed}:${key}`, used) };
        if (['containerapp', 'worker'].includes(r.type)) {
          entry.environmentName = nameFor('cae', slug, `${seed}:${key}:environment`, used);
          entry.registryName = nameFor('acr', slug, `${seed}:${key}:registry`, used);
        }
      }
      if (r.persistence?.type === 'nfs' && !entry.nfsStorageName) entry.nfsStorageName = nameFor('st', slug, `${seed}:${key}:nfs`, used);
    }
    if (metadata.deploymentManifest.resources.some(r => ['postgres', 'mysql'].includes(r.type)) && !plan.secretsVaultName) plan.secretsVaultName = nameFor('kv', slug, `${seed}:database-secrets`, used);
    if (metadata.deploymentManifest.resources.some(r => r.persistence?.type === 'nfs') && !plan.vnetName) plan.vnetName = nameFor('vnet', slug, `${seed}:network`, used);
    // Removed entries deliberately remain reserved; removing/re-adding a manifest entry must
    // not rename a database or make a newly added resource take over an older one's name.
    validateNamePlan(plan, target);
  }
  return result;
}
