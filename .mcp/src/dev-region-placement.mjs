// Dev only. Dev apps share one MCP-created Container Apps environment per region, and a first
// deployment walks an ordered list of EU regions when Azure reports that a region cannot host
// the app. Prod and the administrator-managed private layout keep their single fixed region.
// Once any resource of an app exists, its region is pinned: resources are never moved or
// deleted to escape an error.
import { prepareManagedEnvironments, provisionWithReadiness } from './deployment-readiness.mjs';

export const DEFAULT_DEPLOYMENT_REGION = 'swedencentral';
// EU member states only, in the order a new dev app tries them.
export const DEV_REGION_FALLBACK = Object.freeze([
  'swedencentral', 'northeurope', 'westeurope', 'francecentral', 'germanywestcentral', 'italynorth',
  'polandcentral', 'spaincentral', 'austriaeast', 'belgiumcentral', 'denmarkeast',
]);

// A failed Postgres/MySQL/Redis create keeps its name tied to the failed region in Azure for a while,
// even though the resource is not listed. Outside the default region those names get the region
// as suffix (e.g. pg-app-dev-1a2b3c4d-northeurope) so a fallback never reuses a held name.
const REGIONAL_NAME_TYPES = new Set(['postgres', 'mysql', 'redis']);
export function regionalResourceName(base, region) {
  if (!region || region === DEFAULT_DEPLOYMENT_REGION) return base;
  const suffix = String(region).replace(/[^a-z0-9]/g, '');
  return `${base.slice(0, 63 - suffix.length - 1).replace(/-+$/, '')}-${suffix}`;
}
// `keep` holds plan keys whose name already exists in Azure; those are never renamed.
export function withRegionalNames(app, region, keep = new Set()) {
  if (!app.resourceNaming?.environments?.[app.environment]?.resources) return app;
  const copy = structuredClone(app);
  for (const [key, r] of Object.entries(copy.resourceNaming.environments[app.environment].resources)) {
    if (REGIONAL_NAME_TYPES.has(r.type) && !keep.has(key)) r.azureName = regionalResourceName(r.azureName, region);
  }
  return copy;
}
// Every name a regional resource of this app may have, for detecting where it already exists.
export function regionalNameVariants(app, regions = DEV_REGION_FALLBACK) {
  const resources = Object.values(app.resourceNaming?.environments?.[app.environment]?.resources || {});
  return resources.filter((r) => REGIONAL_NAME_TYPES.has(r.type)).flatMap((r) => regions.map((region) => regionalResourceName(r.azureName, region)));
}

// Name protection. Every planned name field and the Azure type it creates. A resource that
// already exists under the planned name, or the planned name plus any "-suffix", is adopted with
// its exact name; the app never gets a second resource for the same purpose.
const NAME_FIELDS = {
  postgres: { azureName: 'Microsoft.DBforPostgreSQL/flexibleServers' },
  mysql: { azureName: 'Microsoft.DBforMySQL/flexibleServers' },
  redis: { azureName: 'Microsoft.Cache/redis' },
  keyvault: { azureName: 'Microsoft.KeyVault/vaults' },
  storageaccount: { azureName: 'Microsoft.Storage/storageAccounts' },
  staticwebsite: { azureName: 'Microsoft.Storage/storageAccounts' },
  containerapp: { azureName: 'Microsoft.App/containerApps', registryName: 'Microsoft.ContainerRegistry/registries', nfsStorageName: 'Microsoft.Storage/storageAccounts' },
  worker: { azureName: 'Microsoft.App/containerApps', registryName: 'Microsoft.ContainerRegistry/registries', nfsStorageName: 'Microsoft.Storage/storageAccounts' },
};
// Only Postgres/MySQL/Redis can carry a region suffix: the full region name, or the short codes an
// earlier runtime used. Everything else must match exactly, so e.g. ca-app-web never claims
// ca-app-web-api.
const REGION_SUFFIXES = new Set([...DEV_REGION_FALLBACK, 'neu', 'weu', 'frc', 'gwc', 'itn', 'plc', 'spc', 'ate', 'bec', 'dke']);
const SUFFIXED_TYPES = new Set(['microsoft.dbforpostgresql/flexibleservers', 'microsoft.dbformysql/flexibleservers', 'microsoft.cache/redis']);
// Every name a Postgres/MySQL/Redis server may carry in Azure for a planned base name: the base itself,
// or the base plus any region suffix a fallback or an earlier runtime used. Decommissioning looks
// for exactly these, never for a pattern, so it cannot reach a resource that is not this app's.
export function regionalNameCandidates(base) {
  return [...new Set([base, ...[...REGION_SUFFIXES].filter((region) => region !== DEFAULT_DEPLOYMENT_REGION).map((region) => regionalResourceName(base, region))])];
}
const sameFamily = (type, base, name) => {
  const b = String(base).toLowerCase(), n = String(name).toLowerCase();
  if (n === b) return true;
  if (!SUFFIXED_TYPES.has(type.toLowerCase())) return false;
  const stem = b.slice(0, 50);
  const dash = n.lastIndexOf('-');
  return dash > 0 && REGION_SUFFIXES.has(n.slice(dash + 1)) && n.slice(0, dash).startsWith(stem) && b.startsWith(n.slice(0, dash));
};
function familyMatches(resourceList, type, base) {
  return resourceList.filter((r) => String(r.type).toLowerCase() === type.toLowerCase() && sameFamily(type, base, r.name));
}

// Returns { app, adopted } where adopted holds the plan keys now pinned to an existing name.
export function adoptExistingNames(app, resourceList, log = console.log) {
  const resources = app.resourceNaming?.environments?.[app.environment]?.resources;
  if (!resources) return { app, adopted: new Set() };
  const copy = structuredClone(app);
  const adopted = new Set();
  for (const [key, r] of Object.entries(copy.resourceNaming.environments[app.environment].resources)) {
    for (const [field, type] of Object.entries(NAME_FIELDS[r.type] || {})) {
      if (!r[field]) continue;
      const matches = familyMatches(resourceList, type, r[field]);
      if (matches.length > 1) {
        throw new Error(`name_protection_multiple_existing:${type}:${matches.map((m) => `${m.name}@${normalizeRegion(m.location)}`).join(',')}:resolve_manually`);
      }
      if (matches.length === 1) {
        if (matches[0].name !== r[field]) log(`Keeping existing ${type} name ${matches[0].name} (planned ${r[field]}).`);
        r[field] = matches[0].name;
        adopted.add(key);
      }
    }
  }
  return { app: copy, adopted };
}

// Last check before any deployment: the app must not create a resource next to an existing one
// of the same purpose. `planned` is the app before any renaming, `final` the one about to deploy.
export function assertNoDuplicateResources(planned, final, resourceList) {
  const before = planned.resourceNaming?.environments?.[planned.environment]?.resources;
  const after = final.resourceNaming?.environments?.[final.environment]?.resources;
  if (!before || !after) return;
  for (const [key, r] of Object.entries(before)) {
    for (const [field, type] of Object.entries(NAME_FIELDS[r.type] || {})) {
      if (!r[field] || !after[key]?.[field]) continue;
      const matches = familyMatches(resourceList, type, r[field]);
      if (matches.length && !matches.some((m) => m.name.toLowerCase() === String(after[key][field]).toLowerCase())) {
        throw new Error(`name_protection_would_duplicate:${type}:existing=${matches.map((m) => m.name).join(',')}:planned=${after[key][field]}`);
      }
    }
  }
}

export const sharedEnvironmentName = (region) => `cae-shared-${region}`;
export const sharedVnetName = (region) => `vnet-shared-${region}`;
const SHARED_ENVIRONMENT_ID = /\/managedEnvironments\/cae-shared-[a-z0-9]+$/i;
export const normalizeRegion = (value) => String(value || '').toLowerCase().replace(/\s+/g, '');

// Azure errors meaning "this region cannot host it right now". Anything else fails the run.
const REGION_UNAVAILABLE = /ManagedEnvironmentNoAvailableCapacityInRegion|managed_environment_capacity_unavailable|NoAvailableCapacity|InsufficientCapacity|LocationNotAvailableForResourceType|LocationIsOfferRestricted|RegionIsOfferRestricted|SkuNotAvailable|ZonalAllocationFailed|AllocationFailed|region_unavailable/i;
export function isRegionUnavailableError(error) {
  return REGION_UNAVAILABLE.test(String(error?.message ?? error));
}

export function usesSharedDevEnvironment(app) {
  return app?.environment === 'dev' && !app?.deploymentTarget?.privateNetwork;
}

// Provider resource types each manifest type needs in the chosen region.
const REQUIRED_TYPES = {
  containerapp: [['Microsoft.App', 'managedEnvironments'], ['Microsoft.App', 'containerApps'], ['Microsoft.ContainerRegistry', 'registries']],
  worker: [['Microsoft.App', 'managedEnvironments'], ['Microsoft.App', 'containerApps'], ['Microsoft.ContainerRegistry', 'registries']],
  staticwebsite: [['Microsoft.Storage', 'storageAccounts']],
  storageaccount: [['Microsoft.Storage', 'storageAccounts']],
  queue: [['Microsoft.Storage', 'storageAccounts']],
  keyvault: [['Microsoft.KeyVault', 'vaults']],
  postgres: [['Microsoft.DBforPostgreSQL', 'flexibleServers']],
  mysql: [['Microsoft.DBforMySQL', 'flexibleServers']],
  redis: [['Microsoft.Cache', 'redis']],
};

// Non-destructive check that runs before anything app-specific is created in a region.
export function createRegionChecker({ app, azJson }) {
  const providers = new Map();
  const locationsOf = (namespace, type) => {
    if (!providers.has(namespace)) providers.set(namespace, azJson(['provider', 'show', '--namespace', namespace]));
    const entry = (providers.get(namespace)?.resourceTypes || []).find((t) => String(t.resourceType).toLowerCase() === type.toLowerCase());
    return new Set((entry?.locations || []).map(normalizeRegion));
  };
  const resources = app.deploymentManifest?.resources || [];
  const required = new Map();
  // The shared environment is always created with a virtual network.
  required.set('Microsoft.App/managedEnvironments', ['Microsoft.App', 'managedEnvironments']);
  required.set('Microsoft.Network/virtualNetworks', ['Microsoft.Network', 'virtualNetworks']);
  for (const r of resources) for (const [ns, type] of REQUIRED_TYPES[r.type] || []) required.set(`${ns}/${type}`, [ns, type]);
  return (region) => {
    for (const [id, [ns, type]] of required) {
      if (!locationsOf(ns, type).has(region)) throw new Error(`region_unavailable:${region}:${id}_not_offered`);
    }
    // Both flexible-server engines expose the same list-skus command under their own az group.
    for (const r of resources.filter((x) => x.type === 'postgres' || x.type === 'mysql')) {
      const engine = r.type;
      const sku = r.sku || 'Standard_B1ms';
      let skus;
      try { skus = JSON.stringify(azJson([engine, 'flexible-server', 'list-skus', '--location', region])); }
      catch (error) { throw new Error(`region_unavailable:${region}:${engine}_skus_unreadable:${String(error.message).slice(0, 200)}`); }
      if (!skus.toLowerCase().includes(`"${sku.toLowerCase()}"`)) throw new Error(`region_unavailable:${region}:${engine}_sku_${sku}_not_offered`);
      if (/"restricted"\s*:\s*"enabled"/i.test(skus)) throw new Error(`region_unavailable:${region}:${engine}_restricted_for_subscription`);
    }
  };
}

// `names` lists every Azure resource name the app owns in this environment. It excludes the
// shared environment and the per-app secrets vault, which follows the resource group's region.
export function existingAppResources({ resourceGroup, names, azJson }) {
  const list = azJson(['resource', 'list', '--resource-group', resourceGroup, '--query', '[].{id:id,name:name,type:type,location:location,provisioningState:provisioningState}']);
  if (!Array.isArray(list)) throw new Error('resource_list_invalid');
  const wanted = new Set(names.filter(Boolean).map((n) => String(n).toLowerCase()));
  return list.filter((r) => wanted.has(String(r.name).toLowerCase()));
}

export function pinnedRegion(existing) {
  const regions = [...new Set(existing.map((r) => normalizeRegion(r.location)).filter((l) => l && l !== 'global'))];
  if (regions.length > 1) throw new Error(`app_resources_span_regions:${regions.join('_')}:explicit_migration_required`);
  return regions[0] || null;
}

export function sharedEnvironmentSpec({ subscriptionId, resourceGroup }, region) {
  const vnetName = sharedVnetName(region);
  return {
    name: sharedEnvironmentName(region),
    vnetName,
    location: region,
    subnetId: `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Network/virtualNetworks/${vnetName}/subnets/infra`,
  };
}

// A leftover is safe to delete when it cannot hold anything of value: it never finished being
// created, this run created it moments ago, or it is an empty registry / app-less environment.
// Key Vaults are never deleted (soft-delete keeps the name reserved); shared environments are
// not app resources and never reach this function.
export function createLeftoverClassifier({ resourceGroup, azJson, before }) {
  const createdBefore = new Set(before.map((r) => String(r.id).toLowerCase()));
  return (r) => {
    const type = String(r.type).toLowerCase();
    if (type === 'microsoft.keyvault/vaults') return false;
    if (/^failed$/i.test(String(r.provisioningState || ''))) return true;
    if (!createdBefore.has(String(r.id).toLowerCase())) return true;
    try {
      if (type === 'microsoft.containerregistry/registries') {
        const repositories = azJson(['acr', 'repository', 'list', '--name', r.name]);
        return Array.isArray(repositories) && repositories.length === 0;
      }
      if (type === 'microsoft.app/managedenvironments') {
        if (SHARED_ENVIRONMENT_ID.test(`/managedEnvironments/${r.name}`)) return false;
        const apps = azJson(['containerapp', 'list', '--resource-group', resourceGroup, '--query', '[].properties.managedEnvironmentId']);
        return Array.isArray(apps) && !apps.some((id) => String(id).toLowerCase() === String(r.id).toLowerCase());
      }
    } catch { return false; }
    return false;
  };
}

// Environments go before their virtual network, everything else in between.
const DELETE_ORDER = ['microsoft.app/containerapps', 'microsoft.app/managedenvironments'];
const deleteRank = (r) => {
  const type = String(r.type).toLowerCase();
  if (type === 'microsoft.network/virtualnetworks') return 99;
  const index = DELETE_ORDER.indexOf(type);
  return index < 0 ? 50 : index;
};

// Resolves where a dev deployment goes. Returns null when the shared layout does not apply.
export async function resolveDevPlacement({ app, names, azJson, deployShared, checkRegion, stageApp = async () => {},
  remove = () => { throw new Error('resource_delete_not_configured'); },
  regions = DEV_REGION_FALLBACK, prepare = prepareManagedEnvironments, provision = provisionWithReadiness, log = console.log }) {
  if (!usesSharedDevEnvironment(app)) return null;
  const { subscriptionId, resourceGroup } = app.deploymentTarget;
  const existing = existingAppResources({ resourceGroup, names, azJson });
  const containerApps = existing.filter((r) => String(r.type).toLowerCase() === 'microsoft.app/containerapps');
  const cleanable = createLeftoverClassifier({ resourceGroup, azJson, before: existing });
  // An app that never got a container app and only left empty/failed resources is still new.
  const onlyLeftovers = existing.length > 0 && containerApps.length === 0 && existing.every(cleanable);
  const pinned = onlyLeftovers ? null : pinnedRegion(existing);
  // Apps created before the shared layout keep their own environment where they already run.
  for (const ca of containerApps) {
    const show = azJson(['containerapp', 'show', '--ids', ca.id]);
    if (!SHARED_ENVIRONMENT_ID.test(String(show?.properties?.managedEnvironmentId || ''))) {
      log(`Dev app already runs in its own environment in ${pinned}; keeping that layout.`);
      return { mode: 'dedicated', location: pinned };
    }
  }
  let candidates = pinned ? [pinned] : [...regions];
  if (pinned) log(`Dev app resources already exist in ${pinned}; region is pinned, no fallback.`);
  if (onlyLeftovers) {
    // Retry first where the leftovers are, so they are reused instead of clashing by name.
    const start = normalizeRegion(existing[0].location);
    candidates = [start, ...candidates.filter((r) => r !== start)];
    log(`Only empty or failed leftovers exist (${existing.map((r) => r.name).join(', ')}); treating the app as new, starting in ${start}.`);
  }
  const failures = [];
  for (const region of candidates) {
    const spec = sharedEnvironmentSpec({ subscriptionId, resourceGroup }, region);
    try {
      if (!pinned) checkRegion(region);
      const readiness = () => prepare({ specs: [spec], resourceGroup, azJson, log });
      if (!(await readiness()).includes(spec.name)) {
        log(`Creating shared dev environment ${spec.name} in ${region}.`);
        await provision({ readiness, provision: () => deployShared(spec), log });
        if (!(await readiness()).includes(spec.name)) throw new Error(`shared_environment_not_ready:${spec.name}`);
      }
      const placement = { mode: 'shared', location: region, environmentName: spec.name, vnetName: spec.vnetName };
      // New app: create its capacity-sensitive resources one by one before anything else.
      if (!pinned) await stageApp(placement);
      log(`Dev placement: ${region} / shared environment ${spec.name}.`);
      return placement;
    } catch (error) {
      if (pinned || !isRegionUnavailableError(error)) throw error;
      const message = String(error.message);
      const reason = (message.startsWith('region_unavailable:') ? message.split('\n')[0] : message.match(REGION_UNAVAILABLE)[0]).slice(0, 300);
      // Clean up what this app left in the region, then move on. Anything that may hold data stops the run.
      const leftovers = existingAppResources({ resourceGroup, names, azJson });
      const kept = leftovers.filter((r) => !cleanable(r));
      if (kept.length) {
        throw new Error(`region_unavailable_with_existing_resources:${region}:${kept.map((r) => `${r.type}/${r.name}@${normalizeRegion(r.location)}`).join(',')}`
          + `:may_hold_data_so_not_deleted_automatically\n${message.slice(0, 2000)}`);
      }
      for (const r of [...leftovers].sort((a, b) => deleteRank(a) - deleteRank(b))) {
        log(`Deleting leftover ${r.type}/${r.name} in ${normalizeRegion(r.location)} before trying the next region.`);
        await remove(r);
      }
      failures.push(`${region}=${reason}`);
      log(`Region ${region} unavailable (${reason}); trying the next region.`);
    }
  }
  throw new Error(`no_dev_region_available:${failures.join(';')}`);
}

// Shared per-region dev environment: workload-profile (Consumption) environment on a delegated
// subnet, so NFS-backed apps can join it as well.
export function generateSharedEnvironmentBicep(spec) {
  const q = (v) => `'${String(v).replace(/'/g, "\\'")}'`;
  return [
    "targetScope = 'resourceGroup'",
    '',
    `param location string = ${q(spec.location)}`,
    '',
    "resource vnet 'Microsoft.Network/virtualNetworks@2023-11-01' = {",
    `  name: ${q(spec.vnetName)}`,
    '  location: location',
    '  properties: {',
    "    addressSpace: { addressPrefixes: [ '10.40.0.0/16' ] }",
    '    subnets: [',
    '      {',
    "        name: 'infra'",
    '        properties: {',
    "          addressPrefix: '10.40.0.0/23'",
    "          delegations: [ { name: 'aca', properties: { serviceName: 'Microsoft.App/environments' } } ]",
    "          serviceEndpoints: [ { service: 'Microsoft.Storage' } ]",
    '        }',
    '      }',
    '    ]',
    '  }',
    '}',
    '',
    "resource infraSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-11-01' existing = {",
    '  parent: vnet',
    "  name: 'infra'",
    '}',
    '',
    "resource sharedEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {",
    `  name: ${q(spec.name)}`,
    '  location: location',
    '  properties: {',
    '    vnetConfiguration: { infrastructureSubnetId: infraSubnet.id, internal: false }',
    "    workloadProfiles: [ { name: 'Consumption', workloadProfileType: 'Consumption' } ]",
    '  }',
    '}',
    '',
  ].join('\n');
}

// Order in which a new dev app's resources are created, one deployment each, before the full
// template. The most capacity-sensitive come first so a full region fails before anything exists.
export const STAGE_ORDER = Object.freeze([
  { name: 'postgres', match: (type) => type.startsWith('Microsoft.DBforPostgreSQL/flexibleServers') },
  { name: 'mysql', match: (type) => type.startsWith('Microsoft.DBforMySQL/flexibleServers') },
  { name: 'redis', match: (type) => type === 'Microsoft.Cache/redis' },
  { name: 'storage', match: (type) => type.startsWith('Microsoft.Storage/storageAccounts') },
  { name: 'registry', match: (type) => type === 'Microsoft.ContainerRegistry/registries' },
  { name: 'keyvault', match: (type) => type === 'Microsoft.KeyVault/vaults' },
]);

// Splits a compiled ARM template (classic resource array) into one template per stage. Each
// stage keeps only its own resources and dependencies; earlier stages already exist by then.
export function stageTemplates(template) {
  if (!Array.isArray(template?.resources)) throw new Error('stage_templates_require_resource_array');
  const typeOf = (dependency) => String(dependency).match(/resourceId\('([^']+)'/)?.[1] || '';
  const stages = [];
  for (const stage of STAGE_ORDER) {
    const resources = template.resources.filter((r) => !r.existing && stage.match(r.type)).map((r) => {
      const copy = structuredClone(r);
      if (copy.dependsOn) {
        copy.dependsOn = copy.dependsOn.filter((d) => stage.match(typeOf(d)));
        if (!copy.dependsOn.length) delete copy.dependsOn;
      }
      return copy;
    });
    if (!resources.length) continue;
    const { outputs, ...rest } = template;
    stages.push({ name: stage.name, template: { ...rest, resources } });
  }
  return stages;
}
