import { DEPLOYMENT_WORKFLOW_VERSION } from './deployment-security.mjs';
import { deploymentEnvironment, environmentIntegrationBranch } from './deployment-environments.mjs';

// Hardcoded so neither the model nor per-app configuration can produce a pool-less pipeline.
export const DEPLOYMENT_AGENT_POOL = 'Azure Pipelines';
export const DEPLOYMENT_VM_IMAGE = 'ubuntu-latest';

// No protected-repository/check fingerprints are required in the simple workflow.
// The optional database secret reference is administrator configuration, never a secret value.
export function simpleDeploymentOptions(env = process.env) {
  let postgresAdminSecret;
  if (env.APP_DEPLOYMENT_POSTGRES_SECRET_JSON?.trim()) {
    try { postgresAdminSecret = JSON.parse(env.APP_DEPLOYMENT_POSTGRES_SECRET_JSON); }
    catch { throw new Error('invalid_postgres_admin_secret_reference'); }
    if (!/^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft.KeyVault\/vaults\/[A-Za-z0-9-]+$/i.test(postgresAdminSecret.vaultId || '') ||
        !/^[A-Za-z0-9-]{1,127}$/.test(postgresAdminSecret.secretName || '') ||
        (postgresAdminSecret.secretVersion && !/^[A-Za-z0-9-]+$/.test(postgresAdminSecret.secretVersion))) throw new Error('invalid_postgres_admin_secret_reference');
  }
  return { mode: 'simple', ...(postgresAdminSecret ? { postgresAdminSecret } : {}) };
}

export function generateSimpleDeploymentPipeline({ deploymentTarget, ownerEmail = '', environment = 'prod' }) {
  if (!deploymentTarget?.serviceConnection) throw new Error('deployment_service_connection_required');
  const spec = deploymentEnvironment(environment);
  // Every agent job uses the same hosted image; nothing here is caller-selectable.
  const pool = `vmImage: ${JSON.stringify(DEPLOYMENT_VM_IMAGE)}`;
  // The pipeline file declares which environment it may deploy; the runner refuses any other.
  const env = `        NODE_OPTIONS: ''\n        NODE_PATH: ''\n        BASH_ENV: /dev/null\n        PYTHONPATH: ''\n        APP_ROOT: $(Pipeline.Workspace)/s/app\n        APP_DEPLOYMENT_ENVIRONMENT: ${spec.id}\n`;
  const checkout = `    - checkout: self\n      path: s/app\n      clean: true\n      persistCredentials: false\n      fetchDepth: 1\n    - task: NodeTool@0\n      inputs:\n        versionSpec: '22.x'\n    - bash: npm ci --omit=dev --ignore-scripts\n      workingDirectory: $(Pipeline.Workspace)/s/app/.mcp\n      displayName: Install MCP-generated deployment runtime\n      env:\n        BASH_ENV: /dev/null\n        NODE_OPTIONS: ''\n        NODE_PATH: ''\n        NPM_CONFIG_USERCONFIG: /dev/null\n`;

  // Every environment deploys only from its own integration branch, reached through a pull
  // request: dev from refs/heads/dev, prod from refs/heads/main.
  const integrationBranch = environmentIntegrationBranch(spec.id);
  // batch: true keeps one run per branch at a time. Merges that arrive while a run is in flight
  // are collapsed into the next run instead of deploying the same resources concurrently.
  const trigger = `trigger:\n  batch: true\n  branches:\n    include:\n      - ${integrationBranch}\npr: none\n`;
  const mainOnly = `\n  condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/${integrationBranch}'))`;

  const validate = `- stage: Validate\n  condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/${integrationBranch}'), ne(variables['Build.Reason'], 'PullRequest'))\n  jobs:\n  - job: ValidateMergedCommit\n    pool:\n      ${pool}\n    steps:\n${checkout}    - bash: node "$(Pipeline.Workspace)/s/app/.mcp/scripts/app-deployment-runner.mjs" validate\n      displayName: Verify completed PR for this exact ${integrationBranch} commit, manifest and preflight\n      env:\n${env}        SYSTEM_ACCESSTOKEN: $(System.AccessToken)\n`;

  const build = `- stage: Build\n  dependsOn: Validate${mainOnly}\n  jobs:\n  - job: BuildStaticAssets\n    # App build scripts never run with Azure credentials or the pipeline OAuth token.\n    pool:\n      ${pool}\n    steps:\n${checkout}    - bash: node "$(Pipeline.Workspace)/s/app/.mcp/scripts/app-deployment-runner.mjs" build-static\n      env:\n${env}        STATIC_OUTPUT: $(Build.ArtifactStagingDirectory)/static-assets\n    - publish: $(Build.ArtifactStagingDirectory)/static-assets\n      artifact: static-assets\n`;

  // CI-02: with an administrator-configured Azure DevOps Environment, the prod gate is that
  // Environment's approval check (named approvers, outside this repository) instead of an editable
  // ManualValidation step. Without one, the generated ManualValidation gate is kept unchanged.
  const approvalEnvironment = spec.requiresApproval ? String(deploymentTarget.approvalEnvironment || '').trim() : '';
  if (approvalEnvironment && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(approvalEnvironment)) throw new Error('invalid_app_deployment_approval_environment');
  const approval = spec.requiresApproval && !approvalEnvironment
    ? `- stage: Approval\n  dependsOn: Build${mainOnly}\n  jobs:\n  - job: HumanDeploymentApproval\n    pool: server\n    timeoutInMinutes: 1440\n    steps:\n    - task: ManualValidation@1\n      timeoutInMinutes: 1380\n      inputs:\n        notifyUsers: ${JSON.stringify(ownerEmail)}\n        allowApproversToApproveTheirOwnRuns: false\n        instructions: 'Review the completed PR, merged commit, manifest and generated infrastructure. Resume to authorize deployment; reject to stop. No model follow-up is required.'\n        onTimeout: reject\n`
    : '';

  const deploySteps = `${checkout}    - download: current\n      artifact: static-assets\n    - task: AzureCLI@2\n      displayName: ${spec.requiresApproval ? 'Revalidate, provision MCP resource templates, publish and register once' : 'Provision MCP resource templates, publish and register the dev environment'}\n      inputs:\n        azureSubscription: ${JSON.stringify(deploymentTarget.serviceConnection)}\n        scriptType: bash\n        scriptLocation: inlineScript\n        inlineScript: |\n          set -euo pipefail\n          node "$(Pipeline.Workspace)/s/app/.mcp/scripts/app-deployment-runner.mjs" deploy\n      env:\n${env}        SYSTEM_ACCESSTOKEN: $(System.AccessToken)\n        STATIC_OUTPUT: $(Pipeline.Workspace)/static-assets\n`;
  const deployJob = approvalEnvironment
    ? `  - deployment: ProvisionAndRegister\n    pool:\n      ${pool}\n    environment: ${JSON.stringify(approvalEnvironment)}\n    strategy:\n      runOnce:\n        deploy:\n          steps:\n${deploySteps.replace(/^(?=.)/gm, '      ')}`
    : `  - job: ProvisionAndRegister\n    pool:\n      ${pool}\n    steps:\n${deploySteps}`;
  const deploy = `- stage: Deploy\n  dependsOn: ${spec.requiresApproval && !approvalEnvironment ? 'Approval' : 'Build'}${mainOnly}\n  jobs:\n${deployJob}`;

  const header = spec.requiresApproval
    ? `# ${DEPLOYMENT_WORKFLOW_VERSION} — ${spec.id}: reviewed ${integrationBranch} commit plus human approval${approvalEnvironment ? ` (Azure DevOps Environment ${JSON.stringify(approvalEnvironment)})` : ''}.\n`
    : `# ${DEPLOYMENT_WORKFLOW_VERSION} — ${spec.id}: merged ${integrationBranch} commit, MCP-merged pull request, no human approval by design.\n`;
  return `${header}# Generated by MCP. Controls live in this repository and must be preserved during human review.\n${trigger}stages:\n${validate}${build}${approval}${deploy}`;
}

export const CHANGE_TYPES = Object.freeze(['feature', 'bug']);

export function normalizeChangeType(value) {
  const type = String(value ?? 'feature').trim().toLowerCase();
  const alias = { feat: 'feature', features: 'feature', bugfix: 'bug', fix: 'bug', bugs: 'bug' }[type] || type;
  if (!CHANGE_TYPES.includes(alias)) throw new Error(`invalid_change_type:${CHANGE_TYPES.join('_or_')}`);
  return alias;
}

// Human-readable branch names: ai/feature-make-things-better, ai/bug-fix-login-redirect.
// No hashes, no workflow version, no slug noise.
export function changeDescriptionSlug(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  if (!/^[a-z0-9][a-z0-9-]{2,47}$/.test(slug)) throw new Error('invalid_change_description:3_to_48_characters_of_letters_digits_or_spaces');
  return slug;
}

export function changeBranchName({ changeType = 'feature', changeDescription } = {}) {
  return `ai/${normalizeChangeType(changeType)}-${changeDescriptionSlug(changeDescription)}`;
}

// Kept as the single name the deploy flow calls, so the branch shape lives in one place.
export function deploymentBranchName({ changeType, changeDescription } = {}) {
  return changeBranchName({ changeType, changeDescription });
}
