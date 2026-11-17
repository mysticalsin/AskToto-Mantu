// Non-destructive readiness checks shared by dev and prod. Never change region or RG to escape an error
// for resources that already exist. Only a brand-new dev app may pick another region, before any of
// its resources are created (see dev-region-placement.mjs).
import { setTimeout as delay } from 'node:timers/promises';

export async function prepareManagedEnvironments({ specs, resourceGroup, azJson,
  timeoutMs = 15 * 60 * 1000, pollMs = 15000, now = Date.now, sleep = delay, log = console.log }) {
  if (!specs.length) return [];
  const deadline = now() + timeoutMs;
  const pending = new Map(specs.map(s => [s.name.toLowerCase(), s]));
  const reusable = [];
  while (pending.size) {
    // List only in the selected RG. Auth/network failures must fail closed, not mean 'absent'.
    const environments = azJson(['containerapp', 'env', 'list', '--resource-group', resourceGroup]);
    if (!Array.isArray(environments)) throw new Error('managed_environment_list_invalid');
    for (const [key, spec] of pending) {
      const env = environments.find(e => e.name?.toLowerCase() === key);
      if (!env) { pending.delete(key); continue; } // New resource: the template creates it.
      const props = env.properties || {};
      const state = String(props.provisioningState || 'Unknown');
      if (state.toLowerCase() === 'succeeded') {
        const subnet = props.vnetConfiguration?.infrastructureSubnetId || '';
        if (String(env.location).toLowerCase().replace(/\s+/g, '') !== spec.location.toLowerCase().replace(/\s+/g, '') ||
            subnet.toLowerCase() !== spec.subnetId.toLowerCase() || props.vnetConfiguration?.internal === true) {
          throw new Error(`managed_environment_configuration_mismatch:${resourceGroup}/${spec.name}:explicit_migration_required`);
        }
        reusable.push(spec.name);
        pending.delete(key);
        log(`Reusing healthy managed environment ${resourceGroup}/${spec.name}; no environment PUT.`);
        continue;
      }
      const details = String(props.deploymentErrors || '').slice(0, 1500);
      // Azure can report capacity failure while provisioningState remains Updating indefinitely.
      if (/ManagedEnvironmentNoAvailableCapacityInRegion/i.test(details)) {
        throw new Error(`managed_environment_capacity_unavailable:${resourceGroup}/${spec.name}:state_${state}:${details}`);
      }
      // A completed timeout can be retried in-place by ARM, without deleting or renaming
      // the resource. Only this documented transient error is recoverable automatically.
      if (state.toLowerCase() === 'failed' && /ManagedEnvironmentOperationTimeout/i.test(details)) {
        if (String(env.location).toLowerCase().replace(/\s+/g, '') !== spec.location.toLowerCase().replace(/\s+/g, '') ||
            String(props.vnetConfiguration?.infrastructureSubnetId || '').toLowerCase() !== spec.subnetId.toLowerCase() ||
            props.vnetConfiguration?.internal === true) {
          throw new Error(`managed_environment_configuration_mismatch:${resourceGroup}/${spec.name}:explicit_migration_required`);
        }
        log(`Retrying timed-out environment ${resourceGroup}/${spec.name} in place; no deletion, RG or region change.`);
        pending.delete(key);
        continue;
      }
      // Canceled is terminal, but is NOT a healthy environment. Never proceed or recreate it.
      if (/^(failed|canceled|cancelled|deleting|deleted)$/i.test(state)) {
        throw new Error(`managed_environment_unhealthy:${resourceGroup}/${spec.name}:state_${state}:${details}`);
      }
      if (now() >= deadline) {
        throw new Error(`managed_environment_wait_timeout:${resourceGroup}/${spec.name}:state_${state}:${details}`);
      }
      log(`Waiting for managed environment ${resourceGroup}/${spec.name}: ${state}${details ? ` (${details})` : ''}`);
    }
    if (pending.size) await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
  }
  return reusable;
}

// Retry only transient operation conflicts, and inspect resource health between attempts.
// Repeated ARM PUTs cannot fix a capacity failure. Other failures propagate immediately.
export async function provisionWithReadiness({ provision, readiness, attempts = 3, sleep = delay, log = console.log }) {
  for (let attempt = 1; ; attempt++) {
    try { return await provision(); }
    catch (error) {
      if (!/ManagedEnvironmentOperationInProgress|ContainerAppOperationInProgress|DeploymentActive/.test(String(error.message))) throw error;
      await readiness(); // More actionable error (e.g. regional capacity) takes precedence.
      if (attempt >= attempts) throw error;
      const waitMs = Math.min(15000 * 2 ** (attempt - 1), 60000);
      log(`Transient Azure operation conflict; retry ${attempt}/${attempts - 1} after health check and ${waitMs / 1000}s backoff.`);
      await sleep(waitMs);
    }
  }
}
