import { createHash } from 'node:crypto';

export const DEPLOYMENT_WORKFLOW_VERSION = 'dual-env-dev-merged-prod-approved-v1';
export const TRUSTED_TEMPLATE_PATH = 'pipelines/app-deploy.yml';
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export function settingsHash(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
export function deploymentSecurityConfig(env = process.env) {
  let config;
  try { config = JSON.parse(env.APP_DEPLOYMENT_SECURITY_JSON || '{}'); } catch { throw new Error('invalid_app_deployment_security_json'); }
  if (!/^[A-Za-z0-9_. -]+\/[A-Za-z0-9_. -]+$/.test(config.templateRepository || '') ||
      !/^[0-9a-f-]{36}$/i.test(config.serviceConnectionId || '')) throw new Error('app_deployment_security_not_configured');
  for (const kind of ['approval', 'branchControl', 'requiredTemplate']) {
    const check = config.checks?.[kind];
    if (!Number.isInteger(check?.id) || check.id < 1 || !/^[0-9a-f]{64}$/.test(check.settingsSha256 || '')) {
      throw new Error(`deployment_check_baseline_required:${kind}`);
    }
  }
  if (new Set(Object.values(config.checks).map(c => c.id)).size !== 3) throw new Error('deployment_check_ids_must_be_distinct');
  const secret = config.postgresAdminSecret;
  if (secret && (!/^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]+\/providers\/Microsoft.KeyVault\/vaults\/[A-Za-z0-9-]+$/i.test(secret.vaultId || "") ||
      !/^[A-Za-z0-9-]{1,127}$/.test(secret.secretName || "") || (secret.secretVersion && !/^[A-Za-z0-9-]+$/.test(secret.secretVersion)))) throw new Error("invalid_postgres_admin_secret_reference");
  return { templateRepository: config.templateRepository, serviceConnectionId: config.serviceConnectionId, checks: config.checks,
    ...(secret ? { postgresAdminSecret: secret } : {}) };
}
export async function assertDeploymentChecks(client, project, security, expectedConnectionName) {
  const endpoint = await client.get({ project, path: `_apis/serviceendpoint/endpoints/${security.serviceConnectionId}` });
  if (endpoint.name !== expectedConnectionName) throw new Error('deployment_service_connection_mismatch');
  const response = await client.get({ project, path: '_apis/pipelines/checks/configurations', apiVersion: '7.1-preview.1',
    query: { resourceType: 'endpoint', resourceId: security.serviceConnectionId, '$expand': 'settings' } });
  for (const [kind, expected] of Object.entries(security.checks)) {
    const check = (response.value || []).find(c => c.id === expected.id);
    if (!check || check.isDisabled === true || check.isEnabled === false ||
        check.resource?.type !== 'endpoint' || String(check.resource?.id).toLowerCase() !== security.serviceConnectionId.toLowerCase() ||
        settingsHash(check.settings) !== expected.settingsSha256) throw new Error(`deployment_check_missing_or_changed:${kind}`);
    if (kind === 'approval' && (check.type?.name !== 'Approval' || !(check.settings?.approvers?.length > 0) || check.settings.requesterCannotBeApprover !== true)) {
      throw new Error('deployment_human_approval_required');
    }
  }
}
export function generateAppPipelineYaml(security) {
  return `# MCP-managed entry point. All privileged logic lives in the protected template repository.\ntrigger:\n  batch: false\n  branches:\n    include:\n      - main\npr: none\nresources:\n  repositories:\n    - repository: mcpTemplates\n      type: git\n      name: ${JSON.stringify(security.templateRepository)}\n      ref: refs/heads/main\nextends:\n  template: ${TRUSTED_TEMPLATE_PATH}@mcpTemplates\n`;
}
export function generateTrustedDeploymentTemplate({ deploymentTarget, security }) {
  // No caller-supplied steps, shell, Bicep, connection or deployment target parameters.
  const pool = deploymentTarget.vmImage ? `vmImage: ${JSON.stringify(deploymentTarget.vmImage)}` : `name: ${JSON.stringify(deploymentTarget.agentPool)}`;
  const checkout = `    - checkout: self\n      path: s/app\n      clean: true\n      persistCredentials: false\n      fetchDepth: 1\n    - checkout: ${JSON.stringify("git://" + security.templateRepository + "@refs/heads/main")}\n      path: s/mcp-trusted\n      clean: true\n      persistCredentials: false\n      fetchDepth: 1\n    - task: NodeTool@0\n      inputs:\n        versionSpec: '22.x'\n    - bash: npm ci --omit=dev --ignore-scripts\n      workingDirectory: $(Pipeline.Workspace)/s/mcp-trusted\n      displayName: Install trusted runner dependencies\n      env:\n        BASH_ENV: /dev/null\n        NODE_OPTIONS: ''\n        NODE_PATH: ''\n        NPM_CONFIG_USERCONFIG: /dev/null\n`;
  const env = `        NODE_OPTIONS: ''\n        NODE_PATH: ''\n        BASH_ENV: /dev/null\n        PYTHONPATH: ''\n        APP_ROOT: $(Pipeline.Workspace)/s/app\n        MCP_TRUSTED_ROOT: $(Pipeline.Workspace)/s/mcp-trusted\n`;
  return `# ${DEPLOYMENT_WORKFLOW_VERSION} — publish only in an administrator-controlled repository.\nstages:\n- stage: Validate\n  condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'), ne(variables['Build.Reason'], 'PullRequest'))\n  jobs:\n  - job: ValidateMergedCommit\n    pool:\n      ${pool}\n    steps:\n${checkout}    - bash: node "$(Pipeline.Workspace)/s/mcp-trusted/scripts/app-deployment-runner.mjs" validate\n      displayName: Verify completed PR, protected checks, manifest and preflight\n      env:\n${env}        SYSTEM_ACCESSTOKEN: $(System.AccessToken)\n- stage: Build\n  dependsOn: Validate\n  condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))\n  jobs:\n  - job: BuildStaticAssets\n    # Untrusted application build scripts run on a fresh hosted agent with NO Azure credentials.\n    pool:\n      vmImage: ubuntu-latest\n    steps:\n${checkout}    - bash: node "$(Pipeline.Workspace)/s/mcp-trusted/scripts/app-deployment-runner.mjs" build-static\n      env:\n${env}        STATIC_OUTPUT: $(Build.ArtifactStagingDirectory)/static-assets\n    - publish: $(Build.ArtifactStagingDirectory)/static-assets\n      artifact: static-assets\n- stage: Deploy\n  dependsOn: Build\n  condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))\n  # Service-connection approval + branch-control + required-template checks are outside YAML.\n  jobs:\n  - job: ProvisionAndRegister\n    pool:\n      ${pool}\n    steps:\n${checkout}    - download: current\n      artifact: static-assets\n    - task: AzureCLI@2\n      displayName: Revalidate, provision approved resource templates, publish and register once\n      inputs:\n        azureSubscription: ${JSON.stringify(deploymentTarget.serviceConnection)}\n        scriptType: bash\n        scriptLocation: inlineScript\n        inlineScript: |\n          set -euo pipefail\n          node "$(Pipeline.Workspace)/s/mcp-trusted/scripts/app-deployment-runner.mjs" deploy\n      env:\n${env}        SYSTEM_ACCESSTOKEN: $(System.AccessToken)\n        STATIC_OUTPUT: $(Pipeline.Workspace)/static-assets\n`;
}
export async function assertTrustedDeploymentAssets(client, security, config) {
  const [project, repository] = security.templateRepository.split('/');
  for (const [path, expected] of [
    [TRUSTED_TEMPLATE_PATH, generateTrustedDeploymentTemplate(config)],
    ['pipelines/deployment-target.json', JSON.stringify(config, null, 2) + '\n'],
  ]) {
    const actual = await client.get({ project, path: `_apis/git/repositories/${repository}/items`,
      query: { path: '/' + path, 'versionDescriptor.version': 'main', 'versionDescriptor.versionType': 'branch', includeContent: true } });
    const content = typeof actual === 'string' ? actual : actual.content;
    if (content !== expected) throw new Error(`trusted_deployment_asset_missing_or_outdated:${path}`);
  }
}
// Every environment deploys only from a commit that a completed pull request merged into that
// environment's integration branch: dev for dev, main for prod.
export async function assertMergedIntegrationCommit(client, project, repository, commit, branch, reason = '', integrationBranch = 'main') {
  const expectedRef = `refs/heads/${String(integrationBranch).replace(/^refs\/heads\//, '')}`;
  if (branch !== expectedRef || reason === 'PullRequest' || !/^[0-9a-f]{40}$/i.test(commit || '')) throw new Error(`deployment_requires_merged_${integrationBranch}_commit`);
  const result = await client.post({ project, path: `_apis/git/repositories/${repository}/pullrequestquery`,
    body: { queries: [{ type: 'lastMergeCommit', items: [commit] }] } });
  const prs = result.results?.[0]?.[commit] || [];
  if (!prs.some(pr => pr.status === 'completed' && pr.targetRefName === expectedRef &&
      pr.repository?.id?.toLowerCase() === repository.toLowerCase() && pr.lastMergeCommit?.commitId?.toLowerCase() === commit.toLowerCase())) {
    throw new Error(`deployment_commit_has_no_completed_pr_to_${integrationBranch}`);
  }
}

export async function assertMergedMainCommit(client, project, repository, commit, branch, reason = '') {
  return await assertMergedIntegrationCommit(client, project, repository, commit, branch, reason, 'main');
}
