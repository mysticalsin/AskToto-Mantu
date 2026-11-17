// Deployment environments are MCP-owned. Neither the model nor an app repository can invent
// a new environment, change the resource group of one, or relax the prod human-approval gate.
export const DEPLOYMENT_ENVIRONMENT_IDS = ['dev', 'prod'];

export const DEPLOYMENT_ENVIRONMENTS = {
  dev: {
    id: 'dev',
    // Dev apps register under their own slug so dev and prod can coexist in VibeApps.
    slugSuffix: '-dev',
    resourceGroupEnv: 'APP_DEPLOYMENT_RESOURCE_GROUP_DEV',
    // Each environment registers with its own VibeApps instance.
    applicationEngineUrlEnv: 'APPLICATION_ENGINE_URL_DEV',
    defaultApplicationEngineUrl: 'https://dev.vibeapps.mantu.com',
    // Dev deploys only from the dev integration branch, reached through a pull request the MCP
    // is allowed to merge itself. No human review and no manual approval are required.
    integrationBranch: 'dev',
    requiresPullRequest: true,
    requiresApproval: false,
    autoCompletePullRequest: true,
    pipelineNameSuffix: '-dev',
    pipelineFile: 'azure-pipelines-dev.yml',
  },
  prod: {
    id: 'prod',
    slugSuffix: '',
    resourceGroupEnv: 'APP_DEPLOYMENT_RESOURCE_GROUP_PROD',
    applicationEngineUrlEnv: 'APPLICATION_ENGINE_URL_PROD',
    defaultApplicationEngineUrl: 'https://vibeapps.mantu.com',
    integrationBranch: 'main',
    // Prod keeps the reviewed-merge plus ManualValidation gate.
    requiresPullRequest: true,
    requiresApproval: true,
    // Only a human may merge into main.
    autoCompletePullRequest: false,
    pipelineNameSuffix: '',
    pipelineFile: 'azure-pipelines-provision.yml',
  },
};

export function normalizeDeploymentEnvironment(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!DEPLOYMENT_ENVIRONMENT_IDS.includes(id)) {
    throw new Error(`invalid_deployment_environment:${DEPLOYMENT_ENVIRONMENT_IDS.join('_or_')}`);
  }
  return id;
}

export function deploymentEnvironment(value) {
  return DEPLOYMENT_ENVIRONMENTS[normalizeDeploymentEnvironment(value)];
}

// The VibeApps slug the environment registers under, and therefore also the base of every
// Azure resource name, the /run/<slug>/ base path and the app secrets vault.
export function registeredAppSlug(slug, environment) {
  return `${slug}${deploymentEnvironment(environment).slugSuffix}`;
}

export function appBasePath(slug, environment) {
  return `/run/${registeredAppSlug(slug, environment)}/`;
}

export function environmentResourceGroup(environment, env = process.env) {
  const spec = deploymentEnvironment(environment);
  // The legacy single-group variable keeps configuring the dev group.
  const fallback = spec.id === 'dev' ? String(env.APP_DEPLOYMENT_RESOURCE_GROUP || '').trim() : '';
  return String(env[spec.resourceGroupEnv] || '').trim() || fallback;
}

// The VibeApps instance an environment registers its apps with. Administrator-configured only.
export function normalizeApplicationEngineUrl(value) {
  const url = String(value ?? '').trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('invalid_application_engine_url'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('invalid_application_engine_url:https_required');
  }
  return url;
}

export function environmentApplicationEngineUrl(environment, env = process.env) {
  const spec = deploymentEnvironment(environment);
  return normalizeApplicationEngineUrl(String(env[spec.applicationEngineUrlEnv] || '').trim() || spec.defaultApplicationEngineUrl);
}

export function environmentApplicationEngineUrls(env = process.env) {
  return Object.fromEntries(DEPLOYMENT_ENVIRONMENT_IDS.map((id) => [id, environmentApplicationEngineUrl(id, env)]));
}

// The branch each environment's pipeline deploys from, and the only pull request target the
// MCP may merge into for that environment.
export function environmentIntegrationBranch(environment) {
  return deploymentEnvironment(environment).integrationBranch;
}

// The single branch the MCP is permitted to complete a pull request into, derived from the
// environments that explicitly opt into auto-merge. Today that is dev only.
export const AUTO_MERGE_BRANCHES = Object.freeze(
  DEPLOYMENT_ENVIRONMENT_IDS
    .filter((id) => DEPLOYMENT_ENVIRONMENTS[id].autoCompletePullRequest)
    .map((id) => DEPLOYMENT_ENVIRONMENTS[id].integrationBranch),
);

export function assertAutoMergeTargetBranch(branch) {
  const normalized = String(branch ?? '').trim().replace(/^refs\/heads\//, '');
  if (!AUTO_MERGE_BRANCHES.includes(normalized)) {
    throw new Error(`pull_request_merge_target_not_allowed:${normalized || 'missing'}:allowed_${AUTO_MERGE_BRANCHES.join('_or_')}`);
  }
  return normalized;
}

export function pipelineNameForEnvironment(slug, environment) {
  return `provision-${slug}${deploymentEnvironment(environment).pipelineNameSuffix}`;
}
