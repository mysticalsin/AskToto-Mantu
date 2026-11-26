import { DECOMMISSION_WORKFLOW_VERSION, assertDecommissionEnvironment, parseProtectedNames } from './decommission.mjs';
import { DEPLOYMENT_VM_IMAGE } from './deployment-simple.mjs';
import { environmentIntegrationBranch } from './deployment-environments.mjs';

// Per-app decommission pipeline. It is generated next to the deploy pipelines and never has a
// trigger: it only runs when someone queues it, and its Delete stage waits behind an Azure DevOps
// Environment whose Approvals check names the decommission approvers. That check lives outside
// this repository, so editing the YAML cannot remove it.

export const DEFAULT_DECOMMISSION_APPROVAL_ENVIRONMENT = 'vibeapps-decommission';
export const DEFAULT_DECOMMISSION_APPROVER_GROUP = 'Vibe Apps Decomissioners';

export const decommissionPipelineName = (slug, environment = 'dev') => `decommission-${slug}-${environment}`;
export const decommissionPipelineFile = (environment = 'dev') => `azure-pipelines-decommission-${environment}.yml`;

const SERVICE_CONNECTION_UNSAFE = /[\x00-\x1f\x7f$`]/;
const ENVIRONMENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/;

// Server-side settings. The service connection has no fallback on purpose: deleting must never
// borrow the credentials the deploy pipelines use.
export function decommissionConfigFromEnv(env = process.env) {
  const serviceConnection = String(env.APP_DECOMMISSION_SERVICE_CONNECTION || '').trim();
  if (!serviceConnection) throw new Error('decommission_service_connection_not_configured:APP_DECOMMISSION_SERVICE_CONNECTION_required');
  if (serviceConnection.length > 256 || SERVICE_CONNECTION_UNSAFE.test(serviceConnection)) throw new Error('invalid_decommission_service_connection');
  const approvalEnvironment = String(env.APP_DECOMMISSION_APPROVAL_ENVIRONMENT || DEFAULT_DECOMMISSION_APPROVAL_ENVIRONMENT).trim();
  if (!ENVIRONMENT_NAME.test(approvalEnvironment)) throw new Error('invalid_decommission_approval_environment');
  const approverGroup = String(env.APP_DECOMMISSION_APPROVER_GROUP || DEFAULT_DECOMMISSION_APPROVER_GROUP).trim();
  if (!approverGroup || approverGroup.length > 128 || /[\x00-\x1f\x7f]/.test(approverGroup)) throw new Error('invalid_decommission_approver_group');
  return {
    serviceConnection, approvalEnvironment, approverGroup,
    // Off until an administrator turns it on. While off the pipeline previews and waits for
    // approval exactly as usual, but the apply step only reports what it would delete.
    deleteEnabled: /^(1|true|yes)$/i.test(String(env.APP_DECOMMISSION_DELETE_ENABLED || '').trim()),
    protectedNames: parseProtectedNames(env.APP_DECOMMISSION_PROTECTED_NAMES),
  };
}

const q = (value) => JSON.stringify(String(value));

export function generateDecommissionPipeline({ slug, environment = 'dev', subscriptionId, resourceGroup, serviceConnection, approvalEnvironment, deleteEnabled = false, protectedNames = [] }) {
  const env = assertDecommissionEnvironment(environment);
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(slug || '')) throw new Error('invalid_app_slug');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(subscriptionId || '')) throw new Error('invalid_app_deployment_subscription_id');
  if (!/^[a-zA-Z0-9_().-]{1,90}$/.test(resourceGroup || '') || resourceGroup.endsWith('.')) throw new Error('invalid_app_deployment_resource_group');
  if (!serviceConnection) throw new Error('decommission_service_connection_not_configured:APP_DECOMMISSION_SERVICE_CONNECTION_required');
  if (serviceConnection.length > 256 || SERVICE_CONNECTION_UNSAFE.test(serviceConnection)) throw new Error('invalid_decommission_service_connection');
  if (!ENVIRONMENT_NAME.test(approvalEnvironment || '')) throw new Error('invalid_decommission_approval_environment');

  const branch = environmentIntegrationBranch(env);
  const runnerPath = '$(Pipeline.Workspace)/s/app/.mcp/scripts/app-decommission-runner.mjs';
  const branchOnly = `eq(variables['Build.SourceBranch'], 'refs/heads/${branch}'), eq(variables['Build.Reason'], 'Manual')`;
  const environmentLines = (planDir) => [
    `NODE_OPTIONS: ''`, `NODE_PATH: ''`, `BASH_ENV: /dev/null`, `PYTHONPATH: ''`,
    `APP_ROOT: $(Pipeline.Workspace)/s/app`,
    `APP_DECOMMISSION_ENVIRONMENT: ${env}`,
    `APP_DECOMMISSION_APP_SLUG: ${q(slug)}`,
    `APP_DECOMMISSION_CONFIRM_SLUG: \${{ parameters.confirmSlug }}`,
    `APP_DECOMMISSION_DELETE_DATA: \${{ parameters.deleteData }}`,
    `APP_DECOMMISSION_PURGE_VAULTS: \${{ parameters.purgeVaults }}`,
    `APP_DECOMMISSION_SUBSCRIPTION_ID: ${q(subscriptionId)}`,
    `APP_DECOMMISSION_RESOURCE_GROUP: ${q(resourceGroup)}`,
    `APP_DECOMMISSION_DELETE_ENABLED: ${q(deleteEnabled ? 'true' : 'false')}`,
    `APP_DECOMMISSION_PROTECTED_NAMES: ${q(protectedNames.join(','))}`,
    `APP_DECOMMISSION_PLAN_DIR: ${planDir}`,
  ];
  const indent = (lines, n) => lines.map((line) => `${' '.repeat(n)}${line}`);
  const checkout = [
    '- checkout: self', '  path: s/app', '  clean: true', '  persistCredentials: false', '  fetchDepth: 1',
    '- task: NodeTool@0', '  inputs:', "    versionSpec: '22.x'",
  ];
  const pool = `vmImage: ${q(DEPLOYMENT_VM_IMAGE)}`;

  const lines = [
    `# ${DECOMMISSION_WORKFLOW_VERSION} — ${env}: runs only when queued by hand, plan preview first, then`,
    `# the Delete stage waits for the named approvers of Azure DevOps Environment ${q(approvalEnvironment)}.`,
    `# Generated by MCP. Never add a trigger: this pipeline must only run on explicit request.`,
    deleteEnabled
      ? `# Delete switch: ON at generation time.`
      : `# Delete switch: OFF at generation time; the apply step only reports what it would delete.`,
    'trigger: none',
    'pr: none',
    'parameters:',
    '- name: confirmSlug',
    `  displayName: ${q(`Type the app slug to confirm (${slug})`)}`,
    '  type: string',
    `  default: ''`,
    '- name: deleteData',
    `  displayName: 'Also delete databases, caches and storage accounts (IRREVERSIBLE)'`,
    '  type: boolean',
    '  default: false',
    '- name: purgeVaults',
    `  displayName: 'Purge soft-deleted Key Vaults (IRREVERSIBLE, frees the names)'`,
    '  type: boolean',
    '  default: false',
    'stages:',
    '- stage: Preview',
    `  condition: and(succeeded(), ${branchOnly})`,
    '  jobs:',
    '  - job: Plan',
    '    # The preview reads only this repository. It has no Azure credentials and no pipeline token.',
    '    pool:',
    `      ${pool}`,
    '    steps:',
    ...indent(checkout, 4),
    `    - bash: node "${runnerPath}" preview`,
    `      displayName: Build the decommission plan for ${slug}`,
    '      env:',
    ...indent(environmentLines('$(Build.ArtifactStagingDirectory)/decommission-plan'), 8),
    '    - publish: $(Build.ArtifactStagingDirectory)/decommission-plan',
    '      artifact: decommission-plan',
    '- stage: Delete',
    '  dependsOn: Preview',
    `  condition: and(succeeded(), ${branchOnly})`,
    '  jobs:',
    '  - deployment: Decommission',
    '    pool:',
    `      ${pool}`,
    `    environment: ${q(approvalEnvironment)}`,
    '    strategy:',
    '      runOnce:',
    '        deploy:',
    '          steps:',
    ...indent(checkout, 10),
    '          - download: current',
    '            artifact: decommission-plan',
    '          - task: AzureCLI@2',
    `            displayName: ${deleteEnabled ? 'Delete the approved resources' : 'Dry run (delete switch off): report what would be deleted'}`,
    '            inputs:',
    `              azureSubscription: ${q(serviceConnection)}`,
    '              scriptType: bash',
    '              scriptLocation: inlineScript',
    '              inlineScript: |',
    '                set -euo pipefail',
    `                node "${runnerPath}" apply`,
    '            env:',
    ...indent(environmentLines('$(Pipeline.Workspace)/decommission-plan'), 14),
  ];
  return `${lines.join('\n')}\n`;
}

const statusOf = (error) => String(error?.message || error).match(/ado_rest_failed:(\d+)/)?.[1] || 'error';

/**
 * Fail closed unless the Azure DevOps Environment exists and carries an Approvals check whose
 * approvers are the decommission group. ADO creates a missing Environment on first use, with no
 * checks at all, so without this a first run could delete resources unapproved.
 * Request shapes follow the Azure DevOps REST reference for environments and pipeline checks;
 * they are exercised in tests with a stub client, not against a live organization.
 */
export async function assertApprovalGateReady(client, project, { approvalEnvironment, approverGroup }) {
  let environments;
  try {
    environments = await client.get({ project, path: '_apis/distributedtask/environments', query: { name: approvalEnvironment }, apiVersion: '7.1-preview.1' });
  } catch (error) {
    throw new Error(`decommission_approval_gate_unverifiable:${statusOf(error)}:environments`);
  }
  const environment = (environments?.value || []).find((item) => String(item.name).toLowerCase() === approvalEnvironment.toLowerCase());
  if (!environment) throw new Error(`decommission_approval_environment_missing:${approvalEnvironment}:create_it_and_add_an_approvals_check_first`);
  let checks;
  try {
    checks = await client.get({ project, path: '_apis/pipelines/checks/configurations', query: { resourceType: 'environment', resourceId: environment.id, $expand: 'settings' }, apiVersion: '7.1-preview.1' });
  } catch (error) {
    throw new Error(`decommission_approval_gate_unverifiable:${statusOf(error)}:checks`);
  }
  const approvals = (checks?.value || []).filter((check) => check.type?.name === 'Approval');
  if (!approvals.length) throw new Error(`decommission_approval_check_missing:${approvalEnvironment}`);
  const wanted = approverGroup.toLowerCase();
  const named = approvals.some((check) => {
    const approvers = check.settings?.approvers || [];
    return approvers.length > 0 && approvers.every((approver) => String(approver.displayName || '').toLowerCase().includes(wanted));
  });
  if (!named) throw new Error(`decommission_approval_check_not_for_group:${approvalEnvironment}:expected_${approverGroup}`);
  if (approvals.some((check) => check.settings?.requesterCannotBeApprover === false)) {
    throw new Error(`decommission_approval_check_allows_self_approval:${approvalEnvironment}`);
  }
  return { environmentId: environment.id, approvers: approverGroup };
}
