import { createResourceNaming, validateNamePlan } from './resource-naming.mjs';
import { appSecretsVaultName } from './postgres-wiring.mjs';
import { DEPLOYMENT_WORKFLOW_VERSION } from "./deployment-security.mjs";
import { simpleDeploymentOptions, generateSimpleDeploymentPipeline, deploymentBranchName, normalizeChangeType, CHANGE_TYPES, DEPLOYMENT_AGENT_POOL } from "./deployment-simple.mjs";
import { DEPLOYMENT_ENVIRONMENT_IDS, DEPLOYMENT_ENVIRONMENTS, normalizeDeploymentEnvironment, deploymentEnvironment, registeredAppSlug, environmentResourceGroup, pipelineNameForEnvironment, environmentIntegrationBranch, assertAutoMergeTargetBranch, AUTO_MERGE_BRANCHES, environmentApplicationEngineUrls } from "./deployment-environments.mjs";
import { enforceBranchToolArgs } from "./policy.mjs";
import { createHash } from "node:crypto";
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { AdoRestClient } from "./ado-rest.mjs";
import { APPENGINE_GUIDE_VERSION, appengineAuthoringGuide, runAppenginePreflight } from "./appengine-guide.mjs";
import { assertSafeBranch } from "./git-policy.mjs";
import { azureReposUrl, gitClone, gitSetBotIdentity, runGit, withGitWorkspace } from "./git-tools.mjs";
import { cleanupExpiredPackages, createDownloadPackage, createUploadSession, getPackageZipPath, markPackageUsed, packageStoreConfigFromEnv } from "./package-store.mjs";
import { extractSafeZip } from "./zip-extract.mjs";
import { assertDecommissionEnvironment, buildDecommissionPlan, renderPlanMarkdown } from "./decommission.mjs";
import { assertApprovalGateReady, decommissionConfigFromEnv, decommissionPipelineFile, decommissionPipelineName, generateDecommissionPipeline } from "./decommission-pipeline.mjs";

const PACKAGE_CONFIG = packageStoreConfigFromEnv();

// Hard-lock target project for custom wiki creation, set in the deployment env.
const WIKI_TARGET_PROJECT = (process.env.WIKI_TARGET_PROJECT || "").trim();
const WIKI_TARGET_PROJECT_ID = (process.env.WIKI_TARGET_PROJECT_ID || "").trim();

function enforceWikiTargetProject(args) {
  if (!WIKI_TARGET_PROJECT && !WIKI_TARGET_PROJECT_ID) {
    throw new Error("wiki_target_project_not_configured");
  }
  const requestedProject = String((args && args.project) || "").trim();
  const requestedProjectId = String((args && args.projectId) || "").trim();
  if (requestedProject && WIKI_TARGET_PROJECT && requestedProject.toLowerCase() !== WIKI_TARGET_PROJECT.toLowerCase()) {
    throw new Error(`wiki_project_locked:${WIKI_TARGET_PROJECT}`);
  }
  if (requestedProjectId && WIKI_TARGET_PROJECT_ID && requestedProjectId.toLowerCase() !== WIKI_TARGET_PROJECT_ID.toLowerCase()) {
    throw new Error(`wiki_project_locked:${WIKI_TARGET_PROJECT}`);
  }
  return { project: WIKI_TARGET_PROJECT, projectId: WIKI_TARGET_PROJECT_ID };
}

function textResult(data) {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function requiredString(args, name) {
  const value = args?.[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name}_required`);
  return value.trim();
}

function optionalString(args, name, fallback = "") {
  const value = args?.[name];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function optionalBoolean(args, name, fallback = false) {
  return typeof args?.[name] === "boolean" ? args[name] : fallback;
}

function normalizeSlug(value) {
  const slug = String(value || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) {
    throw new Error("invalid_slug: use 3-64 lowercase letters, numbers, and hyphens, starting and ending with a letter or number");
  }
  return slug;
}

function normalizeOperation(value) {
  const operation = String(value || "").trim().toLowerCase();
  if (!["create", "update"].includes(operation)) throw new Error("invalid_operation:create_or_update_required");
  return operation;
}

function normalizeApplicationType(value) {
  const applicationType = String(value || "").trim().toLowerCase();
  if (applicationType !== "staticwebsite") throw new Error(`unsupported_applicationType:${applicationType}`);
  return applicationType;
}

function normalizeResourceName(value) {
  const name = String(value || "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(name)) {
    throw new Error("invalid_resource_name: use 2-32 lowercase letters, numbers, and hyphens, starting with a letter and ending with a letter or number");
  }
  return name;
}

function normalizePackageRelativePath(value, fallback = ".") {
  const raw = String(value ?? fallback).trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!raw || raw === ".") return ".";
  const parts = raw.split("/").filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === "..") throw new Error(`invalid_resource_path:${value}`);
  }
  return parts.join("/");
}

const SUPPORTED_DEPLOYMENT_RESOURCE_TYPES = ["staticwebsite", "containerapp", "worker", "postgres", "mysql", "redis", "storageaccount", "keyvault", "queue"];
const PACKAGE_RESOURCE_TYPES = new Set(["staticwebsite", "containerapp", "worker"]);
const CONTAINER_RESOURCE_TYPES = new Set(["containerapp", "worker"]);
const CONTAINERAPP_MAX_REPLICAS_LIMIT = 5;

const CONTAINERAPP_HTTP_RULE = "rules: [ { name: 'http-concurrency', http: { metadata: { concurrentRequests: '50' } } } ]";

// dev: forced single instance that scales to zero when idle (cost), whatever the manifest says.
// prod: the developer's choice - 1 (single, always on) or 2-5 (always on, scales on HTTP load).
// No answer (also existing apps and pipeline re-runs) defaults to 1 instance.
function containerAppScaleBicep({ environment, maxReplicas }) {
  if (environment === "dev") return `      scale: { minReplicas: 0, maxReplicas: 1, ${CONTAINERAPP_HTTP_RULE} }`;
  if (maxReplicas === undefined || maxReplicas === null) return "      scale: { minReplicas: 1, maxReplicas: 1 }";
  if (!Number.isInteger(maxReplicas) || maxReplicas < 1 || maxReplicas > CONTAINERAPP_MAX_REPLICAS_LIMIT) throw new Error(`invalid_containerapp_maxReplicas:${maxReplicas}`);
  if (maxReplicas === 1) return "      scale: { minReplicas: 1, maxReplicas: 1 }";
  return `      scale: { minReplicas: 1, maxReplicas: ${maxReplicas}, ${CONTAINERAPP_HTTP_RULE} }`;
}


function normalizeOptionalStringField(resource, field, fallback) {
  const value = resource[field] === undefined || resource[field] === null ? fallback : resource[field];
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).trim();
  return normalized || undefined;
}

function normalizeDeploymentManifest(args) {
  const input = args?.deploymentManifest;
  if (input === undefined || input === null) {
    const applicationType = normalizeApplicationType(optionalString(args, "applicationType", "staticwebsite"));
    return {
      version: 1,
      resources: [{ type: applicationType, name: "web", path: ".", indexPath: "index.html" }],
      compatibilityApplicationType: applicationType,
    };
  }
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_deploymentManifest:object_required");
  if (Number(input.version) !== 1) throw new Error("unsupported_deploymentManifest_version:1_required");
  if (!Array.isArray(input.resources) || input.resources.length < 1) throw new Error("deploymentManifest_resources_required");
  if (input.resources.length > 16) throw new Error("deployment_resource_limit:16");
  const names = new Set();
  const resources = input.resources.map((resource) => {
    if (!resource || typeof resource !== "object" || Array.isArray(resource)) throw new Error("invalid_manifest_resource:object_required");
    const type = String(resource.type || "").trim().toLowerCase();
    if (!SUPPORTED_DEPLOYMENT_RESOURCE_TYPES.includes(type)) throw new Error(`unsupported_resource_type:${type}`);
    const name = normalizeResourceName(resource.name);
    if (names.has(name)) throw new Error(`duplicate_resource_name:${name}`);
    names.add(name);
    const commonFields = ["type", "name", "dependsOn"];
    const allowedFields = [...commonFields,
      ...(PACKAGE_RESOURCE_TYPES.has(type) ? ["path"] : []),
      ...(type === "staticwebsite" ? ["indexPath"] : []),
      ...(CONTAINER_RESOURCE_TYPES.has(type) ? ["port", "persistence"] : []),
      ...(type === "containerapp" ? ["maxReplicas"] : []),
      ...(["postgres", "mysql"].includes(type) ? ["version", "databaseName", "sku"] : []),
      ...(["redis", "storageaccount"].includes(type) ? ["sku"] : []),
      ...(type === "queue" ? ["queueName"] : []),
    ];
    for (const field of Object.keys(resource)) if (!allowedFields.includes(field)) throw new Error(`unsupported_resource_field:${type}:${field}`);
    const normalized = { type, name };
    if (PACKAGE_RESOURCE_TYPES.has(type)) {
      normalized.path = normalizePackageRelativePath(resource.path, ".");
    }
    if (type === "staticwebsite") {
      normalized.indexPath = normalizePackageRelativePath(resource.indexPath, "index.html");
    }
    if (CONTAINER_RESOURCE_TYPES.has(type)) {
      const port = Number(resource.port || 8080);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid_container_port:${resource.port}`);
      normalized.port = port;
      if (resource.persistence !== undefined && resource.persistence !== null) {
        const p = resource.persistence;
        if (typeof p !== "object" || Array.isArray(p)) throw new Error(`invalid_persistence:${name}`);
        for (const key of Object.keys(p)) if (!["type", "mountPath", "sizeGiB"].includes(key)) throw new Error(`unsupported_persistence_field:${key}`);
        const ptype = String(p.type || "").trim().toLowerCase();
        if (ptype !== "nfs") throw new Error(`unsupported_persistence_type:${ptype || "(empty)"}`);
        const mountPath = normalizeOptionalStringField(p, "mountPath", "/mnt/persistent") || "/mnt/persistent";
        if (!/^\/[A-Za-z0-9_/-]+$/.test(mountPath) || mountPath.includes("..") || ["/", "/app", "/etc", "/proc", "/sys", "/dev"].some(root => mountPath === root || (root !== "/" && mountPath.startsWith(root + "/")))) throw new Error(`invalid_persistence_mountPath:${mountPath}`);
        const sizeGiB = Number(p.sizeGiB || 100);
        if (!Number.isInteger(sizeGiB) || sizeGiB < 100 || sizeGiB > 1000) throw new Error(`invalid_persistence_sizeGiB:${p.sizeGiB}`);
        normalized.persistence = { type: "nfs", mountPath, sizeGiB };
      }
    }
    if (type === "containerapp" && resource.maxReplicas !== undefined && resource.maxReplicas !== null && resource.maxReplicas !== "") {
      // Prod instance count: the developer's choice (defaults to 1 when not given).
      // Dev always runs one instance that sleeps when idle.
      const maxReplicas = Number(resource.maxReplicas);
      if (!Number.isInteger(maxReplicas) || maxReplicas < 1 || maxReplicas > CONTAINERAPP_MAX_REPLICAS_LIMIT) {
        throw new Error(`invalid_containerapp_maxReplicas:${resource.maxReplicas}:1-${CONTAINERAPP_MAX_REPLICAS_LIMIT}`);
      }
      normalized.maxReplicas = maxReplicas;
    }
    if (type === "postgres") {
      const version = normalizeOptionalStringField(resource, "version", "16");
      if (!/^(13|14|15|16)$/.test(version)) throw new Error(`invalid_postgres_version:${resource.version}`);
      normalized.version = version;
      normalized.databaseName = normalizeOptionalStringField(resource, "databaseName", "app") || "app";
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(normalized.databaseName)) throw new Error("invalid_postgres_databaseName");
    }
    if (type === "mysql") {
      // Only versions the pinned GA API (2024-12-30) lists are accepted; the template maps 8.0 to the provider's 8.0.21.
      const version = normalizeOptionalStringField(resource, "version", "8.0");
      if (version !== "8.0") throw new Error(`invalid_mysql_version:${resource.version}`);
      normalized.version = version;
      normalized.databaseName = normalizeOptionalStringField(resource, "databaseName", "app") || "app";
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(normalized.databaseName)) throw new Error("invalid_mysql_databaseName");
    }
    if (["postgres", "mysql", "redis", "storageaccount"].includes(type)) {
      const approvedSku = { postgres: "Standard_B1ms", mysql: "Standard_B1ms", redis: "Basic", storageaccount: "Standard_LRS" }[type];
      normalized.sku = normalizeOptionalStringField(resource, "sku", approvedSku);
      if (normalized.sku !== approvedSku) throw new Error(`unapproved_resource_sku:${type}:${normalized.sku}`);
    }
    if (type === "queue") {
      normalized.queueName = normalizeResourceName(resource.queueName || name);
      if (!/^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/.test(normalized.queueName) || normalized.queueName.includes("--")) throw new Error("invalid_queue_name");
    }
    if (type === "keyvault") {
      const forbiddenSecretFields = ["secrets", "secretValues", "seedSecrets", "placeholderSecrets", "initialSecrets"];
      for (const field of forbiddenSecretFields) {
        if (resource[field] !== undefined) throw new Error(`keyvault_secret_values_not_supported:${field}`);
      }
    }
    if (resource.dependsOn !== undefined) {
      if (!Array.isArray(resource.dependsOn)) throw new Error(`invalid_dependsOn:${name}`);
      normalized.dependsOn = resource.dependsOn.map(normalizeResourceName);
    }
    return normalized;
  });
  for (const resource of resources) {
    for (const dependency of resource.dependsOn || []) {
      if (!names.has(dependency)) throw new Error(`unknown_resource_dependency:${resource.name}:${dependency}`);
      if (dependency === resource.name) throw new Error(`resource_depends_on_self:${resource.name}`);
    }
  }
  for (const type of ["storageaccount", "keyvault", "postgres", "mysql", "redis"]) {
    if (resources.filter(r => r.type === type).length > 1) throw new Error(`resource_type_limit_one:${type}`);
  }
  // Both engines hand their connection to the container as DATABASE_URL, so an app picks one.
  if (resources.some(r => r.type === "postgres") && resources.some(r => r.type === "mysql")) throw new Error("database_engine_limit_one:postgres_or_mysql");
  if (resources.filter(r => r.persistence).length > 1) throw new Error("nfs_environment_limit_one");
  const byName = new Map(resources.map(r => [r.name, r]));
  for (const r of resources) {
    if (r.type === "queue" && (r.dependsOn || []).filter(n => byName.get(n)?.type === "storageaccount").length !== 1) throw new Error("queue_requires_storageaccount_dependency");
  }
  const ordered = [], visiting = new Set(), visited = new Set();
  function visit(r) {
    if (visiting.has(r.name)) throw new Error(`resource_dependency_cycle:${r.name}`);
    if (visited.has(r.name)) return;
    visiting.add(r.name);
    for (const name of r.dependsOn || []) visit(byName.get(name));
    visiting.delete(r.name); visited.add(r.name); ordered.push(r);
  }
  resources.forEach(visit);
  return { version: 1, resources: ordered };
}

function safePipelineName(slug) {
  return `deploy-${slug}`;
}

function safePublishBranch(slug) {
  return `ai/publish-${slug}-${Date.now()}`;
}


const BICEP_RESOURCE_CONTRACT = Object.freeze({
  storageaccount: { providerType: "Microsoft.Storage/storageAccounts", apiVersion: "2023-05-01", namePrefix: "st", maxNameLength: 24, module: "storageAccount" },
  keyvault: { providerType: "Microsoft.KeyVault/vaults", apiVersion: "2023-07-01", namePrefix: "kv", maxNameLength: 24, module: "keyVault" },
  containerapp: { providerType: "Microsoft.App/containerApps", apiVersion: "2024-03-01", namePrefix: "ca", maxNameLength: 32, module: "containerApp" },
  worker: { providerType: "Microsoft.App/containerApps", apiVersion: "2024-03-01", namePrefix: "ca", maxNameLength: 32, module: "containerApp" },
  staticwebsite: { providerType: "Microsoft.Storage/storageAccounts", apiVersion: "2023-05-01", namePrefix: "st", maxNameLength: 24, module: "staticWebsite" },
  postgres: { providerType: "Microsoft.DBforPostgreSQL/flexibleServers", apiVersion: "2026-10-01", namePrefix: "pg", maxNameLength: 63, module: "postgres" },
  mysql: { providerType: "Microsoft.DBforMySQL/flexibleServers", apiVersion: "2024-12-30", namePrefix: "mysql", maxNameLength: 63, module: "mysql" },
  redis: { providerType: "Microsoft.Cache/redis", apiVersion: "2023-08-01", namePrefix: "redis", maxNameLength: 63, module: "redis" },
  queue: { providerType: "Microsoft.Storage/storageAccounts/queueServices/queues", apiVersion: "2023-05-01", namePrefix: "stq", maxNameLength: 24, module: "queue" },
});

function compactAzureName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "") || "app";
}

function dashedAzureName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "app";
}

// Storage accounts, Postgres and MySQL servers, Redis caches and Key Vaults have globally unique names, so
// the dev and the prod deployment of one app must never compute the same name. The registered
// slug already carries the -dev suffix, but truncating a long name to the provider limit can cut
// it off and make both environments collide. Reserve room for the environment token instead, and
// keep prod names byte-for-byte what they are today so no existing prod resource is orphaned.
// Every environment carries its own token, so dev and prod resources are named differently and
// neither can be blocked by a name an earlier, environment-less naming scheme already claimed.
const ENVIRONMENT_NAME_TOKEN = Object.freeze({ dev: "dev", prod: "prod" });

function appBasedAzureResourceName({ slug, type, resourceName = "", dashed = false }) {
  const contract = BICEP_RESOURCE_CONTRACT[type];
  if (!contract) throw new Error(`unsupported_bicep_resource_type:${type}`);
  // registeredSlug is <slug> for prod and <slug>-dev for dev; split the environment token off so
  // truncation can never drop it.
  const isDev = /-dev$/.test(String(slug || ""));
  const baseSlug = isDev ? String(slug).replace(/-dev$/, "") : slug;
  const appToken = dashed ? dashedAzureName(baseSlug) : compactAzureName(baseSlug);
  const resourceToken = resourceName ? (dashed ? dashedAzureName(resourceName) : compactAzureName(resourceName)) : "";
  const separator = dashed && resourceToken ? "-" : "";
  const envToken = `${dashed ? "-" : ""}${isDev ? ENVIRONMENT_NAME_TOKEN.dev : ENVIRONMENT_NAME_TOKEN.prod}`;
  const budget = contract.maxNameLength - envToken.length;
  const stem = `${contract.namePrefix}${appToken}${separator}${resourceToken}`.slice(0, budget).replace(/-+$/g, "");
  return `${stem}${envToken}`;
}

// Configured by the MCP deployment, never by per-call tool arguments.
// Generic Bicep rendering may omit the target; publishing and pipeline generation may not.
// Self-contained on purpose: the Bicep generators below are extracted and evaluated in isolation
// by the template tests, so this function must not reference imported identifiers. The mapping
// mirrors DEPLOYMENT_ENVIRONMENTS in deployment-environments.mjs and is asserted to match.
function appDeploymentConfig({ required = true, env = process.env, environment = "dev" } = {}) {
  const environmentId = String(environment ?? "").trim().toLowerCase();
  if (environmentId !== "dev" && environmentId !== "prod") throw new Error("invalid_deployment_environment:dev_or_prod");
  const subscriptionId = String(env.APP_DEPLOYMENT_SUBSCRIPTION_ID || "").trim();
  // The legacy single-group variable keeps configuring the dev group.
  const resourceGroup = String(env[environmentId === "prod" ? "APP_DEPLOYMENT_RESOURCE_GROUP_PROD" : "APP_DEPLOYMENT_RESOURCE_GROUP_DEV"]
    || (environmentId === "dev" ? env.APP_DEPLOYMENT_RESOURCE_GROUP : "") || "").trim();
  const suffix = environmentId === "prod" ? "_PROD" : "_DEV";
  // CI-01: a service connection per environment, each scoped to its own resource group, so the dev
  // pipeline never holds prod credentials. The shared variable stays as the fallback for existing setups.
  const serviceConnection = String(env[`APP_DEPLOYMENT_SERVICE_CONNECTION${suffix}`] || env.APP_DEPLOYMENT_SERVICE_CONNECTION || "").trim();
  const agentPool = String(env.APP_DEPLOYMENT_AGENT_POOL || "").trim();
  const vmImage = String(env.APP_DEPLOYMENT_VM_IMAGE || "").trim();
  if (required && (!subscriptionId || !resourceGroup || !serviceConnection || !agentPool)) {
    throw new Error("app_deployment_target_not_configured:APP_DEPLOYMENT_SUBSCRIPTION_ID_APP_DEPLOYMENT_RESOURCE_GROUP_APP_DEPLOYMENT_SERVICE_CONNECTION_and_APP_DEPLOYMENT_AGENT_POOL_required");
  }
  if (subscriptionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(subscriptionId)) {
    throw new Error("invalid_app_deployment_subscription_id");
  }
  if (resourceGroup && (!/^[a-zA-Z0-9_().-]{1,90}$/.test(resourceGroup) || resourceGroup.endsWith("."))) {
    throw new Error("invalid_app_deployment_resource_group");
  }
  if (serviceConnection && (serviceConnection.length > 256 || /[\x00-\x1f\x7f$`]/.test(serviceConnection))) {
    throw new Error("invalid_app_deployment_service_connection");
  }
  if (agentPool && (agentPool.length > 256 || /[\x00-\x1f\x7f$`]/.test(agentPool))) {
    throw new Error("invalid_app_deployment_agent_pool");
  }
  const hosted = agentPool.toLowerCase() === "azure pipelines";
  if (hosted && !vmImage) {
    throw new Error("app_deployment_vm_image_required_for_hosted_pool");
  }
  if (vmImage && !hosted) {
    throw new Error("app_deployment_vm_image_requires_azure_pipelines_pool");
  }
  if (vmImage && !/^ubuntu-(latest|\d{2}\.\d{2})$/.test(vmImage)) {
    throw new Error("invalid_app_deployment_vm_image:ubuntu_linux_image_required");
  }
  // Optional, per environment: deploy apps into an administrator-managed private (internal)
  // Container Apps environment and reach Postgres only through a private endpoint. All three
  // values are required together; when none is set the environment keeps the public layout.
  const privateEnvironmentId = String(env[`APP_DEPLOYMENT_PRIVATE_ENVIRONMENT_ID${suffix}`] || "").trim();
  const privateEndpointSubnetId = String(env[`APP_DEPLOYMENT_PRIVATE_ENDPOINT_SUBNET_ID${suffix}`] || "").trim();
  const postgresPrivateDnsZoneId = String(env[`APP_DEPLOYMENT_POSTGRES_PRIVATE_DNS_ZONE_ID${suffix}`] || "").trim();
  let privateNetwork = null;
  if (privateEnvironmentId || privateEndpointSubnetId || postgresPrivateDnsZoneId) {
    if (!privateEnvironmentId || !privateEndpointSubnetId || !postgresPrivateDnsZoneId) {
      throw new Error(`app_deployment_private_network_incomplete:${environmentId}`);
    }
    const sub = "\\/subscriptions\\/[0-9a-f-]{36}\\/resourceGroups\\/[A-Za-z0-9_.()-]{1,90}\\/providers";
    const envMatch = new RegExp(`^${sub}\\/Microsoft\\.App\\/managedEnvironments\\/[A-Za-z0-9-]{2,60}$`, "i").test(privateEnvironmentId);
    if (!envMatch) throw new Error("invalid_app_deployment_private_environment_id");
    // Bicep references the shared environment as 'existing' in the deployment group.
    const [, , envSubscription, , envGroup] = privateEnvironmentId.split("/");
    if (envSubscription.toLowerCase() !== subscriptionId.toLowerCase() || envGroup.toLowerCase() !== resourceGroup.toLowerCase()) {
      throw new Error("app_deployment_private_environment_must_be_in_deployment_resource_group");
    }
    if (!new RegExp(`^${sub}\\/Microsoft\\.Network\\/virtualNetworks\\/[A-Za-z0-9_.-]{2,64}\\/subnets\\/[A-Za-z0-9_.-]{1,80}$`, "i").test(privateEndpointSubnetId)) {
      throw new Error("invalid_app_deployment_private_endpoint_subnet_id");
    }
    if (!new RegExp(`^${sub}\\/Microsoft\\.Network\\/privateDnsZones\\/privatelink\\.postgres\\.database\\.azure\\.com$`, "i").test(postgresPrivateDnsZoneId)) {
      throw new Error("invalid_app_deployment_postgres_private_dns_zone_id");
    }
    privateNetwork = { environmentId: privateEnvironmentId, privateEndpointSubnetId, postgresPrivateDnsZoneId };
  }
  // Optional addition to the private layout: the zone MySQL private endpoints register in. Apps
  // that declare a mysql resource cannot be deployed privately until it is configured.
  const mysqlPrivateDnsZoneId = String(env[`APP_DEPLOYMENT_MYSQL_PRIVATE_DNS_ZONE_ID${suffix}`] || "").trim();
  if (mysqlPrivateDnsZoneId) {
    if (!privateNetwork) throw new Error(`app_deployment_mysql_private_dns_zone_requires_private_network:${environmentId}`);
    if (!/^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.Network\/privateDnsZones\/privatelink\.mysql\.database\.azure\.com$/i.test(mysqlPrivateDnsZoneId)) {
      throw new Error("invalid_app_deployment_mysql_private_dns_zone_id");
    }
    privateNetwork.mysqlPrivateDnsZoneId = mysqlPrivateDnsZoneId;
  }
  // INFRA-01 (opt-in): refuse the public Postgres layout (AllowAzureServices 0.0.0.0 rule) for this environment.
  const flag = (name) => /^(1|true|yes)$/i.test(String(env[`${name}${suffix}`] || "").trim());
  const requirePrivateNetwork = flag("APP_DEPLOYMENT_REQUIRE_PRIVATE_NETWORK");
  if (required && requirePrivateNetwork && !privateNetwork) throw new Error(`app_deployment_private_network_required:${environmentId}`);
  // INFRA-01 (opt-in): registry admin user disabled; images pulled by a user-assigned identity with AcrPull.
  // Needs Microsoft.Authorization/roleAssignments/write for the deployment service connection.
  const acrManagedIdentity = flag("APP_DEPLOYMENT_ACR_MANAGED_IDENTITY");
  // AUTH-01 (opt-in): container app ingress only accepts these source ranges (VibeApps outbound IPs).
  const ingressAllowedIps = String(env[`APP_DEPLOYMENT_INGRESS_ALLOWED_IPS${suffix}`] || "").split(",").map((value) => value.trim()).filter(Boolean);
  for (const range of ingressAllowedIps) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(range);
    if (!match || match.slice(1, 5).some((octet) => Number(octet) > 255) || (match[5] !== undefined && Number(match[5]) > 32)) {
      throw new Error(`invalid_app_deployment_ingress_allowed_ip:${range}`);
    }
  }
  if (ingressAllowedIps.length > 20) throw new Error("app_deployment_ingress_allowed_ips_limit:20");
  // CI-02 (prod, opt-in): Azure DevOps Environment whose approval check (named approvers) gates the deploy job.
  const approvalEnvironment = environmentId === "prod" ? String(env.APP_DEPLOYMENT_APPROVAL_ENVIRONMENT_PROD || "").trim() : "";
  if (approvalEnvironment && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(approvalEnvironment)) throw new Error("invalid_app_deployment_approval_environment");
  return { subscriptionId, resourceGroup, serviceConnection, agentPool, vmImage, environment: environmentId, ...(privateNetwork ? { privateNetwork } : {}),
    ...(requirePrivateNetwork ? { requirePrivateNetwork } : {}), ...(acrManagedIdentity ? { acrManagedIdentity } : {}),
    ...(ingressAllowedIps.length ? { ingressAllowedIps } : {}), ...(approvalEnvironment ? { approvalEnvironment } : {}) };
}

// Every configured environment is written into the app repository so one reviewed commit can be
// deployed to dev and later to prod without a new package; the pipeline decides which one applies.
function appDeploymentTargets({ env = process.env } = {}) {
  const targets = {};
  for (const id of DEPLOYMENT_ENVIRONMENT_IDS) {
    if (!environmentResourceGroup(id, env)) continue;
    targets[id] = appDeploymentConfig({ env, environment: id });
  }
  if (!Object.keys(targets).length) {
    throw new Error(`app_deployment_target_not_configured:APP_DEPLOYMENT_SUBSCRIPTION_ID_APP_DEPLOYMENT_RESOURCE_GROUP_DEV_or_APP_DEPLOYMENT_RESOURCE_GROUP_PROD_required`);
  }
  return targets;
}

function requiredDeploymentTarget({ environment, env = process.env } = {}) {
  const id = normalizeDeploymentEnvironment(environment);
  if (!environmentResourceGroup(id, env)) {
    throw new Error(`app_deployment_environment_not_configured:${id}:${DEPLOYMENT_ENVIRONMENTS[id].resourceGroupEnv}_required`);
  }
  return appDeploymentConfig({ env, environment: id });
}

function resourceNamePlan(metadata) {
  if (!metadata.resourceNaming) return undefined; // Legacy snapshots retain legacy names.
  const environment = metadata.environment || (metadata.registeredSlug?.endsWith('-dev') ? 'dev' : (metadata.resourceNaming.environments?.prod ? 'prod' : 'dev'));
  return validateNamePlan(metadata.resourceNaming.environments?.[environment], metadata.deploymentTarget);
}

function legacyResourceNames(resource, slug, target) {
  if (!resource) return { secretsVaultName: appSecretsVaultName(slug, target.subscriptionId, target.resourceGroup),
    vnetName: `vnet-${dashedAzureName(slug)}`.slice(0, 60).replace(/-+$/g, '') };
  const container = ['containerapp', 'worker'].includes(resource.type);
  const azureName = appBasedAzureResourceName({ slug, type: resource.type,
    resourceName: [...['containerapp', 'worker'], 'staticwebsite'].includes(resource.type) ? resource.name : '',
    dashed: ['containerapp', 'worker', 'postgres', 'mysql', 'redis'].includes(resource.type) });
  return { azureName, ...(container ? {
    environmentName: appBasedAzureResourceName({slug, type: resource.type, resourceName: resource.name, dashed: true}).replace(/^ca/, 'cae').slice(0, 32).replace(/-+$/g, ''),
    registryName: appBasedAzureResourceName({slug, type: resource.type, resourceName: resource.name, dashed: false}).replace(/^ca/, 'acr').slice(0, 50),
    ...(resource.persistence?.type === 'nfs' ? {nfsStorageName: `stn${compactAzureName(slug)}${compactAzureName(resource.name)}`.slice(0, 24)} : {}),
  } : {}) };
}

function buildBicepDeploymentContract({ slug, manifest, location = "swedencentral", deploymentTarget = appDeploymentConfig({ required: false }), namePlan }) {
  const resources = manifest?.resources || [];
  const hasPostgres = resources.some((resource) => resource.type === "postgres");
  const byName = new Map(resources.map((resource) => [resource.name, resource]));
  return {
    version: 1,
    location,
    subscriptionId: deploymentTarget.subscriptionId || null,
    resourceGroup: deploymentTarget.resourceGroup || null,
    serviceConnection: deploymentTarget.serviceConnection || null,
    agentPool: deploymentTarget.agentPool || null,
    vmImage: deploymentTarget.vmImage || null,
    naming: "app-based-deterministic",
    resources: resources.map((resource) => {
      const contract = BICEP_RESOURCE_CONTRACT[resource.type];
      if (!contract) throw new Error(`unsupported_bicep_resource_type:${resource.type}`);
      const dashed = ["containerapp", "worker", "postgres", "mysql", "redis"].includes(resource.type);
      const logicalName = resource.name;
      const pinned = namePlan?.resources?.[`${resource.type}:${logicalName}`];
      if (namePlan && !pinned) throw new Error(`resource_name_not_pinned:${resource.type}:${logicalName}`);
      const azureName = pinned?.azureName || appBasedAzureResourceName({
        slug,
        type: resource.type,
        resourceName: ["containerapp", "worker", "staticwebsite"].includes(resource.type) ? logicalName : "",
        dashed,
      });
      const dependsOn = resource.dependsOn || [];
      const storageDependency = dependsOn.find((name) => byName.get(name)?.type === "storageaccount");
      return {
        logicalName,
        type: resource.type,
        module: contract.module,
        providerType: contract.providerType,
        apiVersion: contract.apiVersion,
        azureName,
        ...(pinned ? { environmentName: pinned.environmentName, registryName: pinned.registryName, nfsStorageName: pinned.nfsStorageName } : {}),
        dependsOn,
        path: resource.path,
        port: resource.port,
        maxReplicas: resource.maxReplicas,
        indexPath: resource.indexPath,
        sku: resource.sku,
        version: resource.version,
        queueName: resource.queueName,
        databaseName: resource.databaseName,
        // Persistence is explicit NFS only; never auto-configure SQLite on SMB.
        persistence: resource.persistence,
      };
    }),
  };
}

// Human-readable VibeApps links for tool descriptions; never throws at module load.
function vibeAppsLinks(env = process.env) {
  try { return appEngineConfig({ env }).urls; }
  catch { return { dev: "https://dev.vibeapps.mantu.com", prod: "https://vibeapps.mantu.com" }; }
}

// One VibeApps instance per deployment environment; never overridable by tool arguments.
function appEngineConfig({ env = process.env } = {}) {
  return {
    urls: environmentApplicationEngineUrls(env),
    pipelineClientId: String(env.APPLICATION_ENGINE_PIPELINE_CLIENT_ID || env.PIPELINE_CLIENT_ID || "ado-app-deploy-pipeline").trim(),
  };
}

async function appEngineGetApp({ url, pipelineClientId, slug }) {
  if (!url || !pipelineClientId) return { exists: false, status: 0, skipped: true };
  const response = await fetch(`${url}/api/pipeline/apps/${encodeURIComponent(slug)}`, {
    headers: { "x-pipeline-client-id": pipelineClientId, accept: "application/json" },
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : undefined; } catch { data = text; }
  if (response.status === 404) return { exists: false, status: response.status, data };
  if (response.status === 200) return { exists: true, status: response.status, data };
  return { exists: false, status: response.status, data, error: true };
}

// Each environment has its own VibeApps instance, so the app counts as existing when either
// instance knows it under that environment's registered slug.
async function appEngineGetAppInEnvironments({ urls, pipelineClientId, slug }) {
  const entries = await Promise.all(DEPLOYMENT_ENVIRONMENT_IDS.map(async (id) =>
    [id, await appEngineGetApp({ url: urls[id], pipelineClientId, slug: registeredAppSlug(slug, id) })]));
  const environments = Object.fromEntries(entries);
  const found = entries.find(([, lookup]) => lookup.exists);
  return found ? { ...found[1], environment: found[0], environments } : { exists: false, environments };
}

async function getRepositoryIfExists(client, project, repository) {
  const response = await client.request({
    method: "GET",
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}`,
    expected: [200, 404],
    returnResponse: true,
  });
  return response.status === 200 ? response.data : null;
}

async function getReadmeSummary(client, project, repository) {
  try {
    const response = await client.request({
      method: "GET",
      project,
      path: `_apis/git/repositories/${encodeURIComponent(repository)}/items`,
      query: { path: "/README.md", includeContent: true, versionDescriptor: JSON.stringify({ versionType: "branch", version: "main" }) },
      expected: [200, 404],
      returnResponse: true,
    });
    if (response.status !== 200) return "";
    const content = typeof response.data === "string" ? response.data : String(response.data?.content || "");
    return content.slice(0, 1200);
  } catch {
    return "";
  }
}

async function listProjectRepositories(client, project) {
  const result = await client.get({ project, path: "_apis/git/repositories", expected: [200] });
  return Array.isArray(result?.value) ? result.value : [];
}

async function getAppMetadataIfExists(client, project, repository) {
  try {
    const response = await client.request({
      method: "GET",
      project,
      path: `_apis/git/repositories/${encodeURIComponent(repository)}/items`,
      query: { path: "/.appengine/app.json", includeContent: true, versionDescriptor: JSON.stringify({ versionType: "branch", version: "main" }) },
      expected: [200, 404],
      returnResponse: true,
    });
    if (response.status !== 200) return null;
    const content = typeof response.data === "string" ? response.data : String(response.data?.content || "");
    if (!content.trim()) return null;
    return JSON.parse(content);
  } catch {
    return null;
  }
}

async function repositoryItemExistsOnMain(client, project, repository, path) {
  const response = await client.request({
    method: "GET",
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}/items`,
    query: { path, versionDescriptor: JSON.stringify({ versionType: "branch", version: "main" }) },
    expected: [200, 404],
    returnResponse: true,
  });
  return response.status === 200;
}

// Fields the publishing environment owns are deliberately not committed: the deploying pipeline
// recomputes every one of them from APP_DEPLOYMENT_ENVIRONMENT.
const ENVIRONMENT_OWNED_METADATA_FIELDS = Object.freeze([
  "environment", "registeredSlug", "basePath", "deploymentTarget", "storageAccountName",
  "provisionPipelineName", "registerPipelineName", "containerUrl",
]);

function environmentNeutralMetadata(metadata) {
  const neutral = { ...metadata };
  for (const field of ENVIRONMENT_OWNED_METADATA_FIELDS) delete neutral[field];
  return neutral;
}

function mainContainsRequestedApp(metadata, requested) {
  return Boolean(
    metadata
    && metadata.slug === requested.slug
    && metadata.contentHash === requested.contentHash
    && metadata.manifestHash === requested.manifestHash
    && (!requested.runtimeHash || metadata.runtimeHash === requested.runtimeHash)
    && (!requested.appId || metadata.appId === requested.appId)
    // Only the environment-independent target map is compared. The committed metadata no longer
    // records which environment published it, because the deploying pipeline decides that.
    && (!requested.deploymentTargets || stableJsonHash(metadata.deploymentTargets || {}) === stableJsonHash(requested.deploymentTargets))
  );
}

function stableJsonHash(value) {
  const normalize = (input) => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object") {
      return Object.fromEntries(Object.keys(input).sort().map((key) => [key, normalize(input[key])]));
    }
    return input;
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(normalize(value))).digest("hex")}`;
}

async function packageContentHash(packageId, owner) {
  const zipPath = await getPackageZipPath(packageId, owner, PACKAGE_CONFIG);
  const bytes = await readFile(zipPath);
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function generatedAppId(slug) {
  return `app_${slug.replaceAll("-", "_")}_${createHash("sha256").update(slug).digest("hex").slice(0, 12)}`;
}

function normalizeIdentityText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function tokenSet(value) {
  return new Set(normalizeIdentityText(value).split(/\s+/).filter(Boolean));
}

function tokenSimilarity(left, right) {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size || !b.size) return 0;
  const intersection = [...a].filter((token) => b.has(token)).length;
  return (2 * intersection) / (a.size + b.size);
}

function resourceTypes(manifest) {
  return new Set((manifest?.resources || []).map((resource) => String(resource.type || "").toLowerCase()).filter(Boolean));
}

function sameResourceTypes(left, right) {
  const a = resourceTypes(left);
  const b = resourceTypes(right);
  if (!a.size || !b.size || a.size !== b.size) return false;
  return [...a].every((type) => b.has(type));
}

function appSimilarityScore(candidate, requested) {
  const metadata = candidate.metadata || {};
  if (requested.appId && metadata.appId === requested.appId) return 100;
  let score = 0;
  if (metadata.contentHash && metadata.contentHash === requested.contentHash) score += 40;
  if (metadata.manifestHash && metadata.manifestHash === requested.manifestHash) score += 20;
  if (metadata.ownerEmail && metadata.ownerEmail.toLowerCase() === requested.ownerEmail.toLowerCase()) score += 20;
  if (sameResourceTypes(metadata.deploymentManifest, requested.deploymentManifest)) score += 20;
  const slugSimilarity = tokenSimilarity(metadata.slug || candidate.name, requested.slug);
  const nameSimilarity = tokenSimilarity(metadata.name || candidate.name, requested.name);
  score += slugSimilarity >= 0.6 ? 30 : slugSimilarity >= 0.4 ? 15 : 0;
  score += nameSimilarity >= 0.6 ? 30 : nameSimilarity >= 0.4 ? 15 : 0;
  return score;
}

async function findSimilarAppRepos(client, project, requested) {
  const repositories = await listProjectRepositories(client, project);
  const candidates = [];
  for (const repository of repositories) {
    const metadata = await getAppMetadataIfExists(client, project, repository.name);
    if (!metadata) continue;
    const score = appSimilarityScore({ name: repository.name, repository, metadata }, requested);
    if (score >= 70 || (requested.appId && metadata.appId === requested.appId)) {
      candidates.push({ score, repository, metadata });
    }
  }
  return candidates.sort((a, b) => b.score - a.score);
}

function sanitizeLogError(error) {
  return String(error?.message || error || "unknown_error")
    .replace(/bearer\s+[^\s"']+/gi, "bearer <redacted>")
    .replace(/upt_[A-Za-z0-9._-]+/g, "upt_<redacted>")
    .replace(/pkg_[A-Za-z0-9._-]+/g, "pkg_<redacted>");
}

function gitWorkflowLog(level, event, fields = {}) {
  const safeFields = { ...fields };
  delete safeFields.token;
  console.log(JSON.stringify({
    level,
    component: "custom-git-workflow",
    event,
    timestamp: new Date().toISOString(),
    ...safeFields,
  }));
}

function customToolCallLog(level, event, fields = {}) {
  const safeFields = { ...fields };
  delete safeFields.token;
  console.log(JSON.stringify({
    level,
    component: "custom-tool-call",
    event,
    timestamp: new Date().toISOString(),
    ...safeFields,
  }));
}

async function timedGitStage(context, stage, fn) {
  const startedAt = Date.now();
  gitWorkflowLog("info", "stage_start", { ...context, stage });
  try {
    const result = await fn();
    gitWorkflowLog("info", "stage_end", { ...context, stage, durationMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    gitWorkflowLog("error", "stage_error", {
      ...context,
      stage,
      durationMs: Date.now() - startedAt,
      error: sanitizeLogError(error),
    });
    throw error;
  }
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function normalizeTargetPath(value) {
  const original = String(value ?? "").trim();
  const raw = original.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!raw || raw === ".") return ".";
  const parts = raw.split("/").filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === "..") throw new Error(`invalid_targetPath:${value}`);
  }
  const normalized = nodePath.posix.normalize(parts.join("/"));
  if (normalized === "." || normalized.startsWith("../") || normalized === "..") throw new Error(`invalid_targetPath:${value}`);
  if (normalized.split("/").some((part) => part.toLowerCase() === ".git")) throw new Error("targetPath_must_not_contain_git");
  return normalized;
}

async function copyExtractedPackageIntoRepo({ repoPath, extractedDir, targetPath }) {
  const safeTargetPath = normalizeTargetPath(targetPath);
  const resolvedRepo = nodePath.resolve(repoPath);

  if (safeTargetPath === ".") {
    const entries = await readdir(extractedDir, { withFileTypes: true });
    if (entries.length === 0) throw new Error("package_extract_empty");
    const copied = [];
    for (const entry of entries) {
      const source = nodePath.join(extractedDir, entry.name);
      const destination = nodePath.resolve(repoPath, entry.name);
      if (!destination.startsWith(resolvedRepo + nodePath.sep)) {
        throw new Error(`package_entry_outside_repo:${entry.name}`);
      }
      await cp(source, destination, { recursive: true, force: true, errorOnExist: false });
      copied.push(entry.name);
    }
    return safeTargetPath;
  }

  const destination = nodePath.resolve(repoPath, safeTargetPath);
  if (!destination.startsWith(resolvedRepo + nodePath.sep)) {
    throw new Error(`target_path_outside_repo:${targetPath}`);
  }
  await mkdir(nodePath.dirname(destination), { recursive: true });
  await cp(extractedDir, destination, { recursive: true, force: true, errorOnExist: false });
  return safeTargetPath;
}

async function gitCreateBranchFromZipPackage({ token, organization, project, repository, branch, sourceBranch = "main", packageId, targetPath, owner, comment, createOnly = false }) {
  const safeBranch = assertSafeBranch(branch);
  const safeSourceBranch = String(sourceBranch || "main").replace(/^refs\/heads\//, "");
  const repoUrl = azureReposUrl({ organization, project, repository });
  const logContext = { workflow: "create_branch_from_zip", project, repository, branch: safeBranch, sourceBranch: safeSourceBranch, packageId };
  gitWorkflowLog("info", "workflow_start", logContext);
  const workflowStartedAt = Date.now();

  try {
    const zipPath = await timedGitStage(logContext, "package_lookup", () => getPackageZipPath(packageId, owner, PACKAGE_CONFIG));

    const result = await withGitWorkspace(async (workspace) => {
      const repoPath = await timedGitStage(logContext, "git_clone", () => gitClone({ token, repoUrl, workspace }));
      const extractedDir = nodePath.join(workspace, "package");
      await timedGitStage(logContext, "git_set_identity", () => gitSetBotIdentity({ repoPath, owner }));
      await timedGitStage(logContext, "assert_target_branch_absent", () => assertRemoteBranchDoesNotExist({ token, repoPath, branch: safeBranch }));
      // Empty repos have no refs; initialize only the requested ai/ branch from the ZIP.
      const emptyRepository = createOnly && !(await timedGitStage(logContext, "check_empty_repository", () => runGit({ cwd: repoPath, token, args: ["ls-remote", "--refs", "origin"] }))).stdout.trim();
      if (emptyRepository) {
        await timedGitStage(logContext, "git_checkout_orphan", () => runGit({ cwd: repoPath, args: ["checkout", "--orphan", safeBranch] }));
      } else {
        await timedGitStage(logContext, "assert_source_branch_exists", () => assertRemoteBranchExists({ token, repoPath, branch: safeSourceBranch }));
        await timedGitStage(logContext, "git_fetch_source", () => runGit({ cwd: repoPath, token, args: ["fetch", "origin", safeSourceBranch] }));
        await timedGitStage(logContext, "git_checkout_new_branch", () => runGit({ cwd: repoPath, args: ["checkout", "-b", safeBranch, `origin/${safeSourceBranch}`] }));
      }

      const extraction = await timedGitStage(logContext, "zip_extract", () => extractSafeZip(zipPath, extractedDir));
      const safeTargetPath = await timedGitStage(logContext, "copy_package_to_target", () => copyExtractedPackageIntoRepo({ repoPath, extractedDir, targetPath }));
      await timedGitStage(logContext, "git_add", () => runGit({ cwd: repoPath, args: ["add", "--", safeTargetPath] }));
      await timedGitStage(logContext, "git_commit", () => runGit({ cwd: repoPath, args: ["commit", "-m", comment || `Add package to ${safeBranch}`] }));
      // An empty expected OID requires the remote branch to remain absent at push time.
      const push = await timedGitStage(logContext, "git_push", () => runGit({ cwd: repoPath, token, args: ["push", ...(createOnly ? [`--force-with-lease=refs/heads/${safeBranch}:`] : []), "origin", `HEAD:refs/heads/${safeBranch}`] }));
      await timedGitStage(logContext, "mark_package_used", () => markPackageUsed(packageId, owner, PACKAGE_CONFIG));

      return { branch: safeBranch, targetPath: safeTargetPath, packageId, extraction, push };
    });

    gitWorkflowLog("info", "workflow_end", { ...logContext, durationMs: Date.now() - workflowStartedAt });
    return result;
  } catch (error) {
    gitWorkflowLog("error", "workflow_error", { ...logContext, durationMs: Date.now() - workflowStartedAt, error: sanitizeLogError(error) });
    throw error;
  }
}

async function gitCommitZipPackageToBranch({ token, organization, project, repository, branch, packageId, targetPath, owner, comment }) {
  const safeBranch = assertSafeBranch(branch);
  const repoUrl = azureReposUrl({ organization, project, repository });
  const logContext = { workflow: "commit_zip_to_branch", project, repository, branch: safeBranch, packageId };
  gitWorkflowLog("info", "workflow_start", logContext);
  const workflowStartedAt = Date.now();

  try {
    const zipPath = await timedGitStage(logContext, "package_lookup", () => getPackageZipPath(packageId, owner, PACKAGE_CONFIG));

    const result = await withGitWorkspace(async (workspace) => {
      const repoPath = await timedGitStage(logContext, "git_clone", () => gitClone({ token, repoUrl, workspace }));
      const extractedDir = nodePath.join(workspace, "package");
      await timedGitStage(logContext, "git_set_identity", () => gitSetBotIdentity({ repoPath, owner }));
      await timedGitStage(logContext, "assert_branch_exists", () => assertRemoteBranchExists({ token, repoPath, branch: safeBranch }));
      await timedGitStage(logContext, "git_fetch_branch", () => runGit({ cwd: repoPath, token, args: ["fetch", "origin", safeBranch] }));
      await timedGitStage(logContext, "git_checkout_branch", () => runGit({ cwd: repoPath, args: ["checkout", "-B", safeBranch, `origin/${safeBranch}`] }));

      const extraction = await timedGitStage(logContext, "zip_extract", () => extractSafeZip(zipPath, extractedDir));
      const safeTargetPath = await timedGitStage(logContext, "copy_package_to_target", () => copyExtractedPackageIntoRepo({ repoPath, extractedDir, targetPath }));
      await timedGitStage(logContext, "git_add", () => runGit({ cwd: repoPath, args: ["add", "--", safeTargetPath] }));
      await timedGitStage(logContext, "git_commit", () => runGit({ cwd: repoPath, args: ["commit", "-m", comment || `Add package to ${safeBranch}`] }));
      const push = await timedGitStage(logContext, "git_push", () => runGit({ cwd: repoPath, token, args: ["push", "origin", `HEAD:refs/heads/${safeBranch}`] }));
      await timedGitStage(logContext, "mark_package_used", () => markPackageUsed(packageId, owner, PACKAGE_CONFIG));

      return { branch: safeBranch, targetPath: safeTargetPath, packageId, extraction, push };
    });

    gitWorkflowLog("info", "workflow_end", { ...logContext, durationMs: Date.now() - workflowStartedAt });
    return result;
  } catch (error) {
    gitWorkflowLog("error", "workflow_error", { ...logContext, durationMs: Date.now() - workflowStartedAt, error: sanitizeLogError(error) });
    throw error;
  }
}

async function copyExtractedPackageIntoRepoRoot({ repoPath, extractedDir }) {
  const resolvedRepo = nodePath.resolve(repoPath);
  const entries = await readdir(extractedDir, { withFileTypes: true });
  if (entries.length === 0) throw new Error("package_extract_empty");

  const copied = [];
  for (const entry of entries) {
    const source = nodePath.join(extractedDir, entry.name);
    const destination = nodePath.resolve(repoPath, entry.name);
    if (!destination.startsWith(resolvedRepo + nodePath.sep)) {
      throw new Error(`package_entry_outside_repo:${entry.name}`);
    }
    if (await pathExists(destination)) {
      throw new Error(`repo_root_path_already_exists:${entry.name}`);
    }
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
    copied.push(entry.name);
  }

  return copied;
}

async function remoteBranchExists({ token, repoPath, branch }) {
  const safeBranch = String(branch || "").replace(/^refs\/heads\//, "");
  if (!safeBranch) throw new Error("branch_required");
  const result = await runGit({ cwd: repoPath, token, args: ["ls-remote", "--heads", "origin", safeBranch] });
  return result.stdout.trim().length > 0;
}

async function assertRemoteBranchExists({ token, repoPath, branch }) {
  if (!(await remoteBranchExists({ token, repoPath, branch }))) {
    throw new Error(`branch_not_found:${branch}`);
  }
}

async function assertRemoteBranchDoesNotExist({ token, repoPath, branch }) {
  if (await remoteBranchExists({ token, repoPath, branch })) {
    throw new Error(`branch_already_exists:${branch}`);
  }
}

async function gitBootstrapMainBranch({ token, organization, project, repository, repoName, owner = null }) {
  const branch = "main";
  const repoUrl = azureReposUrl({ organization, project, repository });
  const logContext = { workflow: "bootstrap_main_branch", project, repository, branch };
  gitWorkflowLog("info", "workflow_start", logContext);
  const workflowStartedAt = Date.now();

  try {
    const result = await withGitWorkspace(async (workspace) => {
      const repoPath = await timedGitStage(logContext, "git_clone", () => gitClone({ token, repoUrl, workspace }));
      await timedGitStage(logContext, "git_set_identity", () => gitSetBotIdentity({ repoPath, owner }));
      await timedGitStage(logContext, "assert_main_branch_absent", () => assertRemoteBranchDoesNotExist({ token, repoPath, branch }));
      await timedGitStage(logContext, "git_checkout_orphan", () => runGit({ cwd: repoPath, args: ["checkout", "--orphan", branch] }));
      await timedGitStage(logContext, "write_bootstrap_readme", () => writeFile(nodePath.join(repoPath, "README.md"), `# ${repoName || repository}

Bootstrap branch for pull request reviews.
`, { mode: 0o600 }));
      await timedGitStage(logContext, "git_add", () => runGit({ cwd: repoPath, args: ["add", "--all", "--", "."] }));
      await timedGitStage(logContext, "git_commit", () => runGit({ cwd: repoPath, args: ["commit", "-m", "Bootstrap main branch"] }));
      const push = await timedGitStage(logContext, "git_push", () => runGit({ cwd: repoPath, token, args: ["push", "origin", `HEAD:refs/heads/${branch}`] }));
      return { branch, push };
    });

    gitWorkflowLog("info", "workflow_end", { ...logContext, durationMs: Date.now() - workflowStartedAt });
    return result;
  } catch (error) {
    gitWorkflowLog("error", "workflow_error", { ...logContext, durationMs: Date.now() - workflowStartedAt, error: sanitizeLogError(error) });
    throw error;
  }
}

async function gitPushZipPackageToNewRepo({ token, organization, project, repository, branch = "ai/initial-upload", packageId, owner, comment }) {
  const safeBranch = assertSafeBranch(branch);
  const repoUrl = azureReposUrl({ organization, project, repository });
  const logContext = { workflow: "push_zip_to_new_repo", project, repository, branch: safeBranch, packageId };
  gitWorkflowLog("info", "workflow_start", logContext);
  const workflowStartedAt = Date.now();

  try {
    const zipPath = await timedGitStage(logContext, "package_lookup", () => getPackageZipPath(packageId, owner, PACKAGE_CONFIG));

    const result = await withGitWorkspace(async (workspace) => {
      const repoPath = await timedGitStage(logContext, "git_clone", () => gitClone({ token, repoUrl, workspace }));
      const extractedDir = nodePath.join(workspace, "package");
      await timedGitStage(logContext, "git_set_identity", () => gitSetBotIdentity({ repoPath, owner }));
      await timedGitStage(logContext, "assert_target_branch_absent", () => assertRemoteBranchDoesNotExist({ token, repoPath, branch: safeBranch }));
      await timedGitStage(logContext, "git_checkout_orphan", () => runGit({ cwd: repoPath, args: ["checkout", "--orphan", safeBranch] }));
      const extraction = await timedGitStage(logContext, "zip_extract", () => extractSafeZip(zipPath, extractedDir));
      const copied = await timedGitStage(logContext, "copy_package_to_root", () => copyExtractedPackageIntoRepoRoot({ repoPath, extractedDir }));
      await timedGitStage(logContext, "git_add", () => runGit({ cwd: repoPath, args: ["add", "--all", "--", "."] }));
      await timedGitStage(logContext, "git_commit", () => runGit({ cwd: repoPath, args: ["commit", "-m", comment || "Initial package upload"] }));
      const push = await timedGitStage(logContext, "git_push", () => runGit({ cwd: repoPath, token, args: ["push", "origin", `HEAD:refs/heads/${safeBranch}`] }));
      await timedGitStage(logContext, "mark_package_used", () => markPackageUsed(packageId, owner, PACKAGE_CONFIG));

      return { branch: safeBranch, copied, packageId, extraction, push };
    });

    gitWorkflowLog("info", "workflow_end", { ...logContext, durationMs: Date.now() - workflowStartedAt });
    return result;
  } catch (error) {
    gitWorkflowLog("error", "workflow_error", { ...logContext, durationMs: Date.now() - workflowStartedAt, error: sanitizeLogError(error) });
    throw error;
  }
}

function provisionPipelineName(slug, environment = "prod") {
  return pipelineNameForEnvironment(slug, environment);
}

function registerPipelineName(slug) {
  return `register-${slug}`;
}

function generateDeploymentProvisionPipelineYaml({ deploymentTarget = appDeploymentConfig({ environment: "prod" }), ownerEmail = "", environment = deploymentTarget?.environment || "prod" } = {}) {
  return generateSimpleDeploymentPipeline({ deploymentTarget, ownerEmail, environment });
}
function generateDeploymentRegisterPipelineYaml() {
  // Compatibility file disables the retired second pipeline on the next app PR merge.
  return "trigger: none\npr: none\njobs:\n- job: RegistrationMovedToDeploymentPipeline\n  condition: false\n  pool: server\n  steps: []\n";
}

function bicepString(value) {
  return `'${String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'").replaceAll("${", "\\${").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}'`;
}

// A single naming contract for the runtime readiness check and Bicep generation.
function managedEnvironmentSpecs(metadata) {
  const slug = metadata.registeredSlug || metadata.slug;
  const target = metadata.deploymentTarget;
  // The shared private environment is administrator-managed; apps never create or reconfigure it.
  if (target?.privateNetwork) return [];
  // Dev shared layout: the runner prepares the shared per-region environment itself.
  if (metadata.placement?.mode === "shared") return [];
  const names = resourceNamePlan(metadata);
  const vnetName = names?.vnetName || `vnet-${dashedAzureName(slug)}`.slice(0, 60).replace(/-+$/g, "");
  return metadata.deploymentManifest.resources.filter(r => ['containerapp', 'worker'].includes(r.type)).map(r => ({
    name: names?.resources?.[`${r.type}:${r.name}`]?.environmentName || appBasedAzureResourceName({ slug, type: r.type, resourceName: r.name, dashed: true }).replace(/^ca/, 'cae').slice(0, 32).replace(/-+$/g, ''),
    location: metadata.placement?.location || 'swedencentral',
    subnetId: r.persistence?.type === 'nfs'
      ? `/subscriptions/${target.subscriptionId}/resourceGroups/${target.resourceGroup}/providers/Microsoft.Network/virtualNetworks/${vnetName}/subnets/infra`
      : '',
  }));
}

// User-assigned identity that pulls a container app's images (INFRA-01, APP_DEPLOYMENT_ACR_MANAGED_IDENTITY).
// Shared with the runner, whose private database-init job pulls with the same identity.
function acrPullIdentityName(containerAppName) {
  return `id-${containerAppName}`.slice(0, 128).replace(/-+$/g, "");
}

const OBJECT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keyVaultOwnerObjectId(metadata) {
  const value = String(metadata?.ownerObjectId || "").trim();
  return OBJECT_ID_PATTERN.test(value) ? value.toLowerCase() : "";
}

// The owner recorded on first deployment keeps Key Vault secret 'set' access across updates.
// A caller is only recorded as owner when the token identity matches the declared ownerEmail,
// so the model cannot route vault write access to an arbitrary person.
function resolveAppOwnerObjectId({ existingMetadata, ownerEmail, user }) {
  const recorded = keyVaultOwnerObjectId(existingMetadata);
  if (recorded) return { ownerObjectId: recorded, source: "existing_metadata" };
  const callerEmail = String(user?.email || "").trim().toLowerCase();
  const callerObjectId = keyVaultOwnerObjectId({ ownerObjectId: user?.objectId });
  if (callerObjectId && callerEmail && callerEmail === String(ownerEmail || "").trim().toLowerCase()) {
    return { ownerObjectId: callerObjectId, source: "authenticated_caller" };
  }
  return { ownerObjectId: "", source: callerObjectId ? "owner_email_does_not_match_caller" : "caller_object_id_missing" };
}

function keyVaultOwnerAccessSummary({ manifest, metadata, resourceGroup }) {
  const vaults = (manifest?.resources || []).filter((r) => r.type === "keyvault");
  if (!vaults.length) return null;
  const granted = Boolean(keyVaultOwnerObjectId(metadata));
  return {
    granted,
    owner: metadata?.ownerEmail || "",
    permissions: granted ? ["secrets/set"] : [],
    vaults: vaults.map((v) => v.name),
    resourceGroup,
    setSecretCommand: "az keyvault secret set --vault-name <vault-name> --name <secret-name> --value <secret-value>",
    message: granted
      ? "After deployment only the app owner can set secret values in these vaults (set only: no read, list or delete). The deployment log prints each vault name. Tell the owner which secret names the app expects; never ask for values in chat."
      : "No owner identity could be recorded, so nobody was granted secret set access. Redeploy as the app owner (ownerEmail must match the signed-in user).",
  };
}

function generateBicepMain({ metadata, existingManagedEnvironments = [] }) {
  // Azure resource names follow the registered slug, so dev and prod never collide on globally unique names.
  const contract = buildBicepDeploymentContract({ slug: metadata.registeredSlug || metadata.slug, manifest: metadata.deploymentManifest, deploymentTarget: metadata.deploymentTarget, namePlan: resourceNamePlan(metadata) });
  const lines = [
    "targetScope = 'resourceGroup'",
    "",
    `param location string = ${bicepString(metadata.placement?.location || "swedencentral")}`,
    "param containerImages object = {}",
    "",
  ];
  const storageSymbols = new Map();
  const keyVaultSymbols = new Map();
  const envSymbols = new Map();
  for (const resource of contract.resources) {
    if (resource.type === "keyvault") keyVaultSymbols.set(resource.logicalName, `${resource.type}_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_"));
  }
  // Private layout: apps join the shared internal environment and Postgres is reachable only
  // through a private endpoint. Configured per environment by the MCP administrator.
  const privateNetwork = metadata.deploymentTarget?.privateNetwork || null;
  const privateEnvName = privateNetwork ? String(privateNetwork.environmentId).split("/").pop() : "";
  if (privateNetwork) {
    lines.push(`resource privateEnv 'Microsoft.App/managedEnvironments@2024-03-01' existing = {`);
    lines.push(`  name: ${bicepString(privateEnvName)}`);
    lines.push("}", "");
  }
  // Dev shared layout: apps join the MCP-created environment of the region the runner selected.
  const shared = !privateNetwork && metadata.placement?.mode === "shared" ? metadata.placement : null;
  if (shared) {
    lines.push(`resource sharedEnv 'Microsoft.App/managedEnvironments@2024-03-01' existing = {`);
    lines.push(`  name: ${bicepString(shared.environmentName)}`);
    lines.push("}", "");
    if (contract.resources.some((r) => r.persistence && r.persistence.type === "nfs")) {
      lines.push(`resource sharedVnet 'Microsoft.Network/virtualNetworks@2023-11-01' existing = {`);
      lines.push(`  name: ${bicepString(shared.vnetName)}`);
      lines.push("}", "");
      lines.push(`resource infraSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-11-01' existing = {`);
      lines.push("  parent: sharedVnet");
      lines.push("  name: 'infra'");
      lines.push("}", "");
    }
  }
  const needsVnet = !privateNetwork && !shared && contract.resources.some((r) => r.persistence && r.persistence.type === "nfs");
  if (needsVnet) {
    const vnetName = resourceNamePlan(metadata)?.vnetName || `vnet-${dashedAzureName(metadata.registeredSlug || metadata.slug)}`.slice(0, 60).replace(/-+$/g, "");
    lines.push(`resource vnet 'Microsoft.Network/virtualNetworks@2023-11-01' = {`);
    lines.push(`  name: ${bicepString(vnetName)}`);
    lines.push("  location: location");
    lines.push("  properties: {");
    lines.push("    addressSpace: { addressPrefixes: [ '10.40.0.0/16' ] }");
    lines.push("    subnets: [");
    lines.push("      {");
    lines.push("        name: 'infra'");
    lines.push("        properties: {");
    lines.push("          addressPrefix: '10.40.0.0/23'");
    lines.push("          delegations: [ { name: 'aca', properties: { serviceName: 'Microsoft.App/environments' } } ]");
    lines.push("          serviceEndpoints: [ { service: 'Microsoft.Storage' } ]");
    lines.push("        }");
    lines.push("      }");
    lines.push("    ]");
    lines.push("  }");
    lines.push("}", "");
    lines.push(`resource infraSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-11-01' existing = {`);
    lines.push("  parent: vnet");
    lines.push("  name: 'infra'");
    lines.push("}", "");
  }
  for (const resource of contract.resources) {
    const symbol = `${resource.type}_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
    const dependencies = (resource.dependsOn || []).map(name => {
      const dependency = contract.resources.find(r => r.logicalName === name);
      return `${dependency.type}_${dependency.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
    });
    const pushDependencies = () => { if (dependencies.length) lines.push(`  dependsOn: [ ${dependencies.join(", ")} ]`); };
    if (resource.type === "storageaccount" || resource.type === "staticwebsite") {
      storageSymbols.set(resource.logicalName, symbol);
      lines.push(`resource ${symbol} 'Microsoft.Storage/storageAccounts@2023-05-01' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      pushDependencies();
      lines.push("  location: location");
      lines.push("  sku: { name: 'Standard_LRS' }");
      lines.push("  kind: 'StorageV2'");
      lines.push("  properties: {");
      lines.push("    accessTier: 'Hot'");
      lines.push("    allowBlobPublicAccess: false");
      lines.push("    minimumTlsVersion: 'TLS1_2'");
      lines.push("    supportsHttpsTrafficOnly: true");
      lines.push("  }");
      lines.push("}", "");
      if (resource.type === "staticwebsite") {
        lines.push(`resource ${symbol}_blob 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {`);
        lines.push("  parent: " + symbol);
        lines.push("  name: 'default'");
        lines.push("  properties: { deleteRetentionPolicy: { enabled: true, days: 7 } }");
        lines.push("}", "");
        lines.push(`resource ${symbol}_container 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {`);
        lines.push(`  parent: ${symbol}_blob`);
        lines.push("  name: 'static-apps'");
        lines.push("  properties: { publicAccess: 'None' }");
        lines.push("}", "");
      }
    }
    if (resource.type === "queue") {
      const storage = contract.resources.find(r => r.type === "storageaccount" && (resource.dependsOn || []).includes(r.logicalName));
      const storageSymbol = storageSymbols.get(storage.logicalName);
      const serviceSymbol = `${symbol}_service`;
      lines.push(`resource ${serviceSymbol} 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' existing = {`);
      lines.push(`  parent: ${storageSymbol}`, "  name: 'default'", "}", "");
      lines.push(`resource ${symbol} 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {`);
      lines.push(`  parent: ${serviceSymbol}`, `  name: ${bicepString(resource.queueName || resource.logicalName)}`);
      pushDependencies(); lines.push("  properties: {}", "}", "");
    }
    if (resource.type === "keyvault") {
      keyVaultSymbols.set(resource.logicalName, symbol);
      lines.push(`resource ${symbol} 'Microsoft.KeyVault/vaults@2023-07-01' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      pushDependencies();
      lines.push("  location: location");
      lines.push("  properties: {");
      lines.push("    tenantId: subscription().tenantId");
      lines.push("    sku: { family: 'A', name: 'standard' }");
      lines.push("    enableRbacAuthorization: false");
      // The app owner may only write secret values: no get/list/delete, no other object types.
      // Container identities get their own get/list policies through accessPolicies 'add' below.
      const ownerObjectId = keyVaultOwnerObjectId(metadata);
      if (ownerObjectId) {
        lines.push("    accessPolicies: [");
        lines.push("      {");
        lines.push("        tenantId: subscription().tenantId");
        lines.push(`        objectId: ${bicepString(ownerObjectId)}`);
        lines.push("        permissions: { secrets: [ 'set' ] }");
        lines.push("      }");
        lines.push("    ]");
      } else {
        lines.push("    accessPolicies: []");
      }
      lines.push("    enabledForTemplateDeployment: true");
      lines.push("  }");
      lines.push("}", "");
    }
    if (resource.type === "redis") {
      lines.push(`resource ${symbol} 'Microsoft.Cache/redis@2023-08-01' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      pushDependencies();
      lines.push("  location: location");
      lines.push("  properties: { sku: { name: 'Basic', family: 'C', capacity: 0 } }");
      lines.push("}", "");
    }
    if (resource.type === "postgres") {
      lines.push(`@secure()`);
      lines.push(`param ${symbol}_adminPassword string`);
      lines.push(`resource ${symbol} 'Microsoft.DBforPostgreSQL/flexibleServers@2026-10-01' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      pushDependencies();
      lines.push("  location: location");
      lines.push("  sku: { name: 'Standard_B1ms', tier: 'Burstable' }");
      lines.push("  properties: {");
      lines.push(`    version: ${bicepString(resource.version || "16")}`);
      lines.push("    administratorLogin: 'appadmin'");
      lines.push(`    administratorLoginPassword: ${symbol}_adminPassword`);
      lines.push("    storage: { storageSizeGB: 32 }");
      if (privateNetwork) lines.push("    network: { publicNetworkAccess: 'Disabled' }");
      lines.push("  }");
      lines.push("}", "");
      lines.push(`resource ${symbol}_db 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2026-10-01' = {`);
      lines.push(`  parent: ${symbol}`);
      lines.push(`  name: ${bicepString(resource.databaseName || "app")}`);
      lines.push("}", "");
      if (privateNetwork) {
        // Only the private network reaches the server: private endpoint plus private DNS record.
        lines.push(`resource ${symbol}_pe 'Microsoft.Network/privateEndpoints@2023-11-01' = {`);
        lines.push(`  name: ${bicepString(`pe-${resource.azureName}`.slice(0, 80))}`);
        lines.push("  location: location");
        lines.push("  properties: {");
        lines.push(`    subnet: { id: ${bicepString(privateNetwork.privateEndpointSubnetId)} }`);
        lines.push(`    privateLinkServiceConnections: [ { name: 'postgres', properties: { privateLinkServiceId: ${symbol}.id, groupIds: [ 'postgresqlServer' ] } } ]`);
        lines.push("  }");
        lines.push("}", "");
        lines.push(`resource ${symbol}_pe_dns 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-11-01' = {`);
        lines.push(`  parent: ${symbol}_pe`);
        lines.push("  name: 'default'");
        lines.push(`  properties: { privateDnsZoneConfigs: [ { name: 'postgres', properties: { privateDnsZoneId: ${bicepString(privateNetwork.postgresPrivateDnsZoneId)} } } ] }`);
        lines.push("}", "");
      } else {
        // INFRA-01: environments that opted in never get the public layout.
        if (metadata.deploymentTarget?.requirePrivateNetwork) throw new Error("postgres_private_network_required");
        // Container Apps reach the server over its public endpoint; 0.0.0.0 means Azure services only.
        lines.push(`resource ${symbol}_azure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2026-10-01' = {`);
        lines.push(`  parent: ${symbol}`);
        lines.push("  name: 'AllowAzureServices'");
        lines.push("  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }");
        lines.push("}", "");
      }
    }
    if (resource.type === "mysql") {
      lines.push(`@secure()`);
      lines.push(`param ${symbol}_adminPassword string`);
      lines.push(`resource ${symbol} 'Microsoft.DBforMySQL/flexibleServers@2024-12-30' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      pushDependencies();
      lines.push("  location: location");
      lines.push("  sku: { name: 'Standard_B1ms', tier: 'Burstable' }");
      lines.push("  properties: {");
      // The manifest carries the major version; the provider names 8.0 as 8.0.21.
      if ((resource.version || "8.0") !== "8.0") throw new Error(`invalid_mysql_version:${resource.version}`);
      lines.push("    version: '8.0.21'");
      lines.push("    administratorLogin: 'appadmin'");
      lines.push(`    administratorLoginPassword: ${symbol}_adminPassword`);
      lines.push("    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }");
      if (privateNetwork) lines.push("    network: { publicNetworkAccess: 'Disabled' }");
      lines.push("  }");
      lines.push("}", "");
      lines.push(`resource ${symbol}_db 'Microsoft.DBforMySQL/flexibleServers/databases@2024-12-30' = {`);
      lines.push(`  parent: ${symbol}`);
      lines.push(`  name: ${bicepString(resource.databaseName || "app")}`);
      lines.push("  properties: { charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }");
      lines.push("}", "");
      if (privateNetwork) {
        // Only the private network reaches the server: private endpoint plus private DNS record.
        if (!privateNetwork.mysqlPrivateDnsZoneId) throw new Error("mysql_private_dns_zone_not_configured");
        lines.push(`resource ${symbol}_pe 'Microsoft.Network/privateEndpoints@2023-11-01' = {`);
        lines.push(`  name: ${bicepString(`pe-${resource.azureName}`.slice(0, 80))}`);
        lines.push("  location: location");
        lines.push("  properties: {");
        lines.push(`    subnet: { id: ${bicepString(privateNetwork.privateEndpointSubnetId)} }`);
        lines.push(`    privateLinkServiceConnections: [ { name: 'mysql', properties: { privateLinkServiceId: ${symbol}.id, groupIds: [ 'mysqlServer' ] } } ]`);
        lines.push("  }");
        lines.push("}", "");
        lines.push(`resource ${symbol}_pe_dns 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-11-01' = {`);
        lines.push(`  parent: ${symbol}_pe`);
        lines.push("  name: 'default'");
        lines.push(`  properties: { privateDnsZoneConfigs: [ { name: 'mysql', properties: { privateDnsZoneId: ${bicepString(privateNetwork.mysqlPrivateDnsZoneId)} } } ] }`);
        lines.push("}", "");
      } else {
        // INFRA-01: environments that opted in never get the public layout.
        if (metadata.deploymentTarget?.requirePrivateNetwork) throw new Error("mysql_private_network_required");
        // Container Apps reach the server over its public endpoint; 0.0.0.0 means Azure services only.
        lines.push(`resource ${symbol}_azure 'Microsoft.DBforMySQL/flexibleServers/firewallRules@2024-12-30' = {`);
        lines.push(`  parent: ${symbol}`);
        lines.push("  name: 'AllowAzureServices'");
        lines.push("  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }");
        lines.push("}", "");
      }
    }
    if (resource.type === "containerapp" || resource.type === "worker") {
      const envSymbol = privateNetwork ? "privateEnv" : shared ? "sharedEnv" : `cae_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
      // The shared environment hosts many apps, so its NFS storage entry must be app-specific.
      const nfsEnvStorageName = privateNetwork || shared
        ? `nfs-${dashedAzureName(metadata.registeredSlug || metadata.slug)}-${dashedAzureName(resource.logicalName)}`.slice(0, 32).replace(/-+$/g, "")
        : "appnfs";
      const acrSymbol = `acr_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
      const envName = resource.environmentName || appBasedAzureResourceName({ slug: metadata.registeredSlug || metadata.slug, type: resource.type, resourceName: resource.logicalName, dashed: true }).replace(/^ca/, "cae").slice(0, 32).replace(/-+$/g, "");
      // Registry and environment names must follow the registered slug: ACR names are globally unique,
      // so dev and prod would otherwise claim the same name.
      const acrName = resource.registryName || appBasedAzureResourceName({ slug: metadata.registeredSlug || metadata.slug, type: resource.type, resourceName: resource.logicalName, dashed: false }).replace(/^ca/, "acr").slice(0, 50);
      envSymbols.set(resource.logicalName, envSymbol);
      lines.push(`resource ${acrSymbol} 'Microsoft.ContainerRegistry/registries@2023-11-01-preview' = {`);
      lines.push(`  name: ${bicepString(acrName)}`);
      lines.push("  location: location");
      lines.push("  sku: { name: 'Basic' }");
      // INFRA-01 (opt-in): no admin user; the app pulls with a user-assigned identity holding AcrPull.
      const acrIdentity = Boolean(metadata.deploymentTarget?.acrManagedIdentity);
      const pullIdentitySymbol = `id_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
      const acrPullSymbol = `acrpull_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
      lines.push(`  properties: { adminUserEnabled: ${acrIdentity ? "false" : "true"} }`);
      lines.push("}", "");
      if (acrIdentity) {
        lines.push(`resource ${pullIdentitySymbol} 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {`);
        lines.push(`  name: ${bicepString(acrPullIdentityName(resource.azureName))}`);
        lines.push("  location: location");
        lines.push("}", "");
        lines.push(`resource ${acrPullSymbol} 'Microsoft.Authorization/roleAssignments@2022-04-01' = {`);
        lines.push(`  scope: ${acrSymbol}`);
        lines.push(`  name: guid(${acrSymbol}.id, ${pullIdentitySymbol}.id, 'acrpull')`);
        lines.push("  properties: {");
        lines.push("    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')");
        lines.push(`    principalId: ${pullIdentitySymbol}.properties.principalId`);
        lines.push("    principalType: 'ServicePrincipal'");
        lines.push("  }");
        lines.push("}", "");
      }
      const nfs = resource.persistence && resource.persistence.type === "nfs" ? resource.persistence : null;
      let nfsStorageSymbol = "";
      if (nfs) {
        nfsStorageSymbol = `nfs_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
        const nfsAccountName = resource.nfsStorageName || `stn${compactAzureName(metadata.registeredSlug || metadata.slug)}${compactAzureName(resource.logicalName)}`.slice(0, 24);
        lines.push(`resource ${nfsStorageSymbol} 'Microsoft.Storage/storageAccounts@2023-05-01' = {`);
        lines.push(`  name: ${bicepString(nfsAccountName)}`);
        lines.push("  location: location");
        lines.push("  sku: { name: 'Premium_LRS' }");
        lines.push("  kind: 'FileStorage'");
        lines.push("  properties: {");
        lines.push("    supportsHttpsTrafficOnly: false");
        lines.push("    minimumTlsVersion: 'TLS1_2'");
        lines.push("    allowBlobPublicAccess: false");
        lines.push("    publicNetworkAccess: 'Enabled'");
        lines.push(`    networkAcls: { defaultAction: 'Deny', bypass: 'AzureServices', virtualNetworkRules: [ { id: ${privateNetwork ? "privateEnv.properties.vnetConfiguration.infrastructureSubnetId" : "infraSubnet.id"}, action: 'Allow' } ] }`);
        lines.push("  }");
        lines.push("}", "");
        lines.push(`resource ${nfsStorageSymbol}_file 'Microsoft.Storage/storageAccounts/fileServices@2023-05-01' = {`);
        lines.push(`  parent: ${nfsStorageSymbol}`);
        lines.push("  name: 'default'");
        lines.push("}", "");
        lines.push(`resource ${nfsStorageSymbol}_share 'Microsoft.Storage/storageAccounts/fileServices/shares@2023-05-01' = {`);
        lines.push(`  parent: ${nfsStorageSymbol}_file`);
        lines.push("  name: 'appdata'");
        lines.push(`  properties: { enabledProtocols: 'NFS', rootSquash: 'NoRootSquash', shareQuota: ${nfs.sizeGiB} }`);
        lines.push("}", "");
      }
      // Reuse only environments verified healthy and configuration-compatible by the runner.
      // 'existing' is scoped to this deployment RG: never borrow an environment from prod/dev.
      if (privateNetwork || shared) {
        // Declared once above as 'privateEnv' / 'sharedEnv'.
      } else if (existingManagedEnvironments.includes(envName)) {
        lines.push(`resource ${envSymbol} 'Microsoft.App/managedEnvironments@2024-03-01' existing = {`);
        lines.push(`  name: ${bicepString(envName)}`);
        lines.push("}", "");
      } else {
        lines.push(`resource ${envSymbol} 'Microsoft.App/managedEnvironments@2024-03-01' = {`);
        lines.push(`  name: ${bicepString(envName)}`);
        lines.push("  location: location");
        if (nfs) {
          lines.push("  properties: { vnetConfiguration: { infrastructureSubnetId: infraSubnet.id, internal: false } }");
        } else {
          lines.push("  properties: {}");
        }
        lines.push("}", "");
      }
      if (nfs) {
        lines.push(`resource ${privateNetwork || shared ? `${envSymbol}_nfs_${resource.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_") : `${envSymbol}_nfs`} 'Microsoft.App/managedEnvironments/storages@2024-10-02-preview' = {`);
        lines.push(`  parent: ${envSymbol}`);
        lines.push(`  name: ${bicepString(nfsEnvStorageName)}`);
        lines.push("  properties: {");
        lines.push("    nfsAzureFile: {");
        lines.push("      server: '${" + nfsStorageSymbol + ".name}.file.${environment().suffixes.storage}'");
        lines.push("      shareName: '/${" + nfsStorageSymbol + ".name}/appdata'");
        lines.push("      accessMode: 'ReadWrite'");
        lines.push("    }");
        lines.push("  }");
        lines.push("}", "");
      }
      const linkedKeyVaults = contract.resources.filter((candidate) => candidate.type === "keyvault" && (resource.dependsOn || []).includes(candidate.logicalName));
      lines.push(`resource ${symbol} 'Microsoft.App/containerApps@2024-03-01' = {`);
      lines.push(`  name: ${bicepString(resource.azureName)}`);
      // The pull identity must hold AcrPull before the first revision pulls from the registry.
      const containerDependencies = acrIdentity ? [...dependencies, acrPullSymbol] : dependencies;
      if (containerDependencies.length) lines.push(`  dependsOn: [ ${containerDependencies.join(", ")} ]`);
      lines.push("  location: location");
      if (acrIdentity) {
        lines.push(`  identity: { type: '${linkedKeyVaults.length ? "SystemAssigned,UserAssigned" : "UserAssigned"}', userAssignedIdentities: { '\${${pullIdentitySymbol}.id}': {} } }`);
      } else if (linkedKeyVaults.length) lines.push("  identity: { type: 'SystemAssigned' }");
      lines.push("  properties: {");
      lines.push(`    managedEnvironmentId: ${envSymbol}.id`);
      if (shared) lines.push("    workloadProfileName: 'Consumption'");
      lines.push("    configuration: {");
      if (acrIdentity) {
        lines.push(`      registries: [ { server: ${acrSymbol}.properties.loginServer, identity: ${pullIdentitySymbol}.id } ]`);
      } else {
        lines.push(`      secrets: [ { name: 'acr-password', value: ${acrSymbol}.listCredentials().passwords[0].value } ]`);
        lines.push(`      registries: [ { server: ${acrSymbol}.properties.loginServer, username: ${acrSymbol}.listCredentials().username, passwordSecretRef: 'acr-password' } ]`);
      }
      if (resource.type === "containerapp") {
        // AUTH-01 (opt-in): only the configured source ranges (VibeApps outbound IPs) reach the ingress.
        const allowed = metadata.deploymentTarget?.ingressAllowedIps || [];
        const restrictions = allowed.map((range, index) => `{ name: ${bicepString(`vibeapps-${index + 1}`)}, ipAddressRange: ${bicepString(range.includes("/") ? range : `${range}/32`)}, action: 'Allow' }`);
        lines.push("      ingress: { external: true, targetPort: " + (resource.port || 8080) + (restrictions.length ? `, ipSecurityRestrictions: [ ${restrictions.join(", ")} ]` : "") + " }");
      }
      lines.push("    }");
      lines.push("    template: {");
      // Scale is environment-driven (see containerAppScaleBicep). Every app must be
      // multi-instance safe regardless (authoring guide section 3a, enforced by preflight).
      if (resource.type === "containerapp") lines.push(containerAppScaleBicep({ environment: metadata.environment, maxReplicas: resource.maxReplicas }));
      lines.push("      containers: [");
      lines.push("        {");
      lines.push("          name: 'app'");
      lines.push(`          image: contains(containerImages, ${bicepString(resource.logicalName)}) ? containerImages[${bicepString(resource.logicalName)}] : 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'`);
      const envEntries = [];
      if (linkedKeyVaults.length === 1) {
        const kvSymbol = keyVaultSymbols.get(linkedKeyVaults[0].logicalName);
        envEntries.push(`{ name: 'KEYVAULT_URI', value: ${kvSymbol}.properties.vaultUri }`);
      }
      const volumeMounts = [];
      const volumes = [];
      // No container-local or SMB volumes and no SQLite: the only mount is an explicit,
      // shared NFS share. Databases are managed postgres resources, never sidecars.
      if (nfs) {
        envEntries.push(`{ name: 'APP_PERSISTENT_MOUNT', value: ${bicepString(nfs.mountPath)} }`);
        volumeMounts.push(`{ volumeName: 'appnfs', mountPath: ${bicepString(nfs.mountPath)} }`);
        volumes.push(`{ name: 'appnfs', storageType: 'NfsAzureFile', storageName: ${bicepString(nfsEnvStorageName)} }`);
      }
      if (envEntries.length) lines.push(`          env: [ ${envEntries.join(", ")} ]`);
      if (volumeMounts.length) lines.push(`          volumeMounts: [ ${volumeMounts.join(", ")} ]`);
      lines.push("        }");
      lines.push("      ]");
      if (volumes.length) lines.push(`      volumes: [ ${volumes.join(", ")} ]`);
      lines.push("    }");
      lines.push("  }");
      lines.push("}", "");
      for (const kv of linkedKeyVaults) {
        const kvSymbol = keyVaultSymbols.get(kv.logicalName);
        const policySymbol = `kvpolicy_${resource.logicalName}_${kv.logicalName}`.replace(/[^A-Za-z0-9_]/g, "_");
        lines.push(`resource ${policySymbol} 'Microsoft.KeyVault/vaults/accessPolicies@2023-07-01' = {`);
        lines.push(`  parent: ${kvSymbol}`);
        lines.push("  name: 'add'");
        lines.push("  properties: {");
        lines.push("    accessPolicies: [");
        lines.push("      {");
        lines.push("        tenantId: subscription().tenantId");
        lines.push(`        objectId: ${symbol}.identity.principalId`);
        lines.push("        permissions: { secrets: [ 'get', 'list' ] }");
        lines.push("      }");
        lines.push("    ]");
        lines.push("  }");
        lines.push("}", "");
      }
    }
  }
  lines.push("output resourceNames array = [");
  for (const resource of contract.resources) lines.push(`  ${bicepString(resource.azureName)}`);
  lines.push("]");
  return lines.join("\n");
}

function generateBicepParameters({ metadata }) {
  const contract = buildBicepDeploymentContract({ slug: metadata.registeredSlug || metadata.slug, manifest: metadata.deploymentManifest, deploymentTarget: metadata.deploymentTarget, namePlan: resourceNamePlan(metadata) });
  const containerImages = {};
  for (const resource of contract.resources) {
    if (resource.type === "containerapp" || resource.type === "worker") containerImages[resource.logicalName] = "";
  }
  return JSON.stringify({
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
    contentVersion: "1.0.0.0",
    parameters: {
      location: { value: metadata.placement?.location || contract.location },
      containerImages: { value: containerImages },
    },
  }, null, 2);
}

function staticWebsiteBicep() {
  return `param storageAccountName string
param location string = resourceGroup().location
@allowed([
  'Standard_LRS'
  'Standard_GRS'
  'Standard_RAGRS'
  'Standard_ZRS'
])
param skuName string = 'Standard_LRS'

resource storageAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  sku: {
    name: skuName
  }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

output storageAccountName string = storageAccount.name
`;
}

function manifestResourceRepoPath(resource, resourceCount) {
  if (resource.type === "staticwebsite" && resourceCount === 1 && resource.path === ".") return "site";
  return `resources/${resource.name}`;
}

async function copyPackageSubtree({ extractedDir, sourcePath, destinationDir }) {
  const sourceDir = sourcePath === "." ? extractedDir : nodePath.join(extractedDir, sourcePath);
  if (!(await pathExists(sourceDir))) throw new Error(`resource_path_not_found:${sourcePath}`);
  await rm(destinationDir, { recursive: true, force: true });
  await mkdir(destinationDir, { recursive: true });
  const entries = await readdir(sourceDir, { withFileTypes: true });
  if (!entries.length) throw new Error(`resource_path_empty:${sourcePath}`);
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === ".mcp" || entry.name === "azure-pipelines.yml" || entry.name === "azure-pipelines-provision.yml" || entry.name === "azure-pipelines-dev.yml" || entry.name === "azure-pipelines-register.yml") continue;
    await cp(nodePath.join(sourceDir, entry.name), nodePath.join(destinationDir, entry.name), { recursive: true, force: true, errorOnExist: false });
  }
}

async function copyExtractedPackageResources({ repoPath, extractedDir, manifest }) {
  await rm(nodePath.join(repoPath, "site"), { recursive: true, force: true });
  await rm(nodePath.join(repoPath, "resources"), { recursive: true, force: true });
  const resources = [];
  for (const resource of manifest.resources) {
    if (!PACKAGE_RESOURCE_TYPES.has(resource.type)) {
      resources.push({ ...resource });
      continue;
    }
    const repoPathForResource = manifestResourceRepoPath(resource, manifest.resources.length);
    const destinationDir = nodePath.join(repoPath, repoPathForResource);
    await copyPackageSubtree({ extractedDir, sourcePath: resource.path, destinationDir });
    if (resource.type === "staticwebsite") {
      const indexPath = resource.indexPath || "index.html";
      if (!(await pathExists(nodePath.join(destinationDir, indexPath)))) throw new Error(`staticwebsite_resource_requires_index:${resource.name}:${indexPath}`);
    }
    if (CONTAINER_RESOURCE_TYPES.has(resource.type)) {
      if (!(await pathExists(nodePath.join(destinationDir, "Dockerfile")))) throw new Error(`${resource.type}_resource_requires_dockerfile:${resource.name}`);
    }
    resources.push({ ...resource, repoPath: repoPathForResource });
  }
  return { ...manifest, resources };
}

async function copyExtractedPackageToSite({ repoPath, extractedDir }) {
  const copiedManifest = await copyExtractedPackageResources({
    repoPath,
    extractedDir,
    manifest: { version: 1, resources: [{ type: "staticwebsite", name: "web", path: ".", indexPath: "index.html" }] },
  });
  return nodePath.join(repoPath, copiedManifest.resources[0].repoPath);
}

// Snapshot only MCP-owned runtime files, not caller content or host environment/secrets.
async function writeDeploymentRuntime({ repoPath, metadata, appEngineUrls = appEngineConfig().urls, pipelineClientId }) {
  const runtime = nodePath.join(repoPath, ".mcp");
  await rm(runtime, { recursive: true, force: true });
  for (const dir of ["src", "scripts", "pipelines"]) await mkdir(nodePath.join(runtime, dir), { recursive: true });
  for (const entry of await readdir(new URL("./", import.meta.url), { withFileTypes: true })) {
    if (entry.isFile() && (entry.name.endsWith(".mjs") || entry.name === "appengine-authoring-guide.md")) {
      await cp(new URL(entry.name, import.meta.url), nodePath.join(runtime, "src", entry.name));
    }
  }
  for (const name of ["package.json", "package-lock.json"]) await cp(new URL(`../${name}`, import.meta.url), nodePath.join(runtime, name));
  await cp(new URL("../scripts/app-deployment-runner.mjs", import.meta.url), nodePath.join(runtime, "scripts", "app-deployment-runner.mjs"));
  await cp(new URL("../scripts/app-decommission-runner.mjs", import.meta.url), nodePath.join(runtime, "scripts", "app-decommission-runner.mjs"));
  // Both environments travel with the commit; the pipeline that runs decides which one applies.
  // Registry names are emitted here so the runner never has to recompute template naming rules,
  // and they are keyed per environment: a commit promoted from dev to main must push to the prod
  // registry, not to the registry of the environment that happened to publish it.
  const registries = {};
  for (const id of DEPLOYMENT_ENVIRONMENT_IDS) {
    registries[id] = {};
    for (const resource of metadata.deploymentManifest?.resources || []) {
      if (!["containerapp", "worker"].includes(resource.type)) continue;
      registries[id][resource.name] = resourceNamePlan({ ...metadata, environment: id, deploymentTarget: metadata.deploymentTargets?.[id] })?.resources?.[`${resource.type}:${resource.name}`]?.registryName || appBasedAzureResourceName({ slug: registeredAppSlug(metadata.slug, id),
        type: resource.type, resourceName: resource.name, dashed: false }).replace(/^ca/, "acr").slice(0, 50);
    }
  }
  const config = { workflowVersion: DEPLOYMENT_WORKFLOW_VERSION, environments: metadata.deploymentTargets,
    registries, security: simpleDeploymentOptions(), applicationEngineUrls: appEngineUrls, pipelineClientId };
  await writeFile(nodePath.join(runtime, "pipelines", "deployment-target.json"), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
}

async function writeDeploymentAppFiles({ repoPath, metadata, appEngineUrls, pipelineClientId, provisionName }) {
  // Establish names BEFORE generating any template or runtime configuration. Read only data;
  // never execute the application's saved runtime to recover its historical naming rules.
  async function optionalFile(relative) {
    try { return await readFile(nodePath.join(repoPath, relative), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  const oldMetadataText = await optionalFile('.appengine/app.json');
  const previous = oldMetadataText ? JSON.parse(oldMetadataText) : null;
  const previousBicep = await optionalFile('infra/main.bicep');
  if (previousBicep && !previous) throw new Error('existing_bicep_metadata_missing:refuse_to_rename_resources');
  const oldConfigText = await optionalFile('.mcp/pipelines/deployment-target.json');
  metadata.resourceNaming = createResourceNaming({ metadata, previous, previousBicep: previousBicep || '',
    previousConfig: oldConfigText ? JSON.parse(oldConfigText) : {}, legacy: legacyResourceNames });
  await mkdir(nodePath.join(repoPath, "infra"), { recursive: true });
  await mkdir(nodePath.join(repoPath, ".appengine"), { recursive: true });
  for (const id of DEPLOYMENT_ENVIRONMENT_IDS) {
    const target = metadata.deploymentTargets?.[id];
    if (!target) continue;
    await writeFile(nodePath.join(repoPath, DEPLOYMENT_ENVIRONMENTS[id].pipelineFile),
      generateDeploymentProvisionPipelineYaml({ deploymentTarget: target, ownerEmail: metadata.ownerEmail, environment: id }), { mode: 0o600 });
  }
  await writeDeploymentRuntime({ repoPath, metadata, appEngineUrls, pipelineClientId });
  await writeFile(nodePath.join(repoPath, "azure-pipelines-register.yml"), generateDeploymentRegisterPipelineYaml(), { mode: 0o600 });
  await writeFile(nodePath.join(repoPath, "infra", "storage-static-website.bicep"), staticWebsiteBicep(), { mode: 0o600 });
  // The committed infrastructure and metadata are environment-neutral. app-deployment-runner.mjs
  // regenerates the Bicep into a temporary directory at deploy time and derives the registered
  // slug, base path, resource names and resource group from the pipeline's own environment, so
  // recording one environment's values here would only be a stale copy - and would make a commit
  // promoted from dev to main look like a dev deployment.
  const neutral = environmentNeutralMetadata(metadata);
  await writeFile(nodePath.join(repoPath, "infra", "main.bicep"), generateBicepMain({ metadata: neutral }), { mode: 0o600 });
  await writeFile(nodePath.join(repoPath, "infra", "main.parameters.json"), generateBicepParameters({ metadata: neutral }), { mode: 0o600 });
  await writeFile(nodePath.join(repoPath, ".appengine", "app.json"), JSON.stringify(neutral, null, 2), { mode: 0o600 });
  await writeFile(nodePath.join(repoPath, "README.md"), `# ${metadata.name}\n\n${metadata.description || "VibeApps App application."}\n\nSlug: \`${metadata.slug}\`\n\nThis repository is managed by the Azure DevOps MCP VibeApps App publisher.\n`, { mode: 0o600 });
}

async function writeStaticWebsiteAppFiles({ repoPath, metadata, appEngineUrls, pipelineClientId, provisionName }) {
  return writeDeploymentAppFiles({ repoPath, metadata, appEngineUrls, pipelineClientId, provisionName });
}

async function pushAppPackageBranch({ token, organization, project, repository, branch, baseBranch = "main", packageId, owner, metadata, deploymentManifest, appEngineUrls, pipelineClientId }) {
  const safeBranch = assertSafeBranch(branch);
  const repoUrl = azureReposUrl({ organization, project, repository });
  const zipPath = await getPackageZipPath(packageId, owner, PACKAGE_CONFIG);
  return await withGitWorkspace(async (workspace) => {
    const repoPath = await gitClone({ token, repoUrl, workspace });
    await gitSetBotIdentity({ repoPath, owner });
    await assertRemoteBranchExists({ token, repoPath, branch: baseBranch });
    // Feature and bug branches are working branches: an unchanged republish reuses the branch,
    // and a changed one commits on top instead of failing.
    const refs = await runGit({ cwd: repoPath, token, args: ["ls-remote", "--heads", "origin", `refs/heads/${safeBranch}`] });
    const branchExists = Boolean(refs.stdout.trim());
    if (branchExists) {
      await runGit({ cwd: repoPath, token, args: ["fetch", "origin", safeBranch] });
      let previous = null;
      try { previous = JSON.parse((await runGit({ cwd: repoPath, args: ["show", `origin/${safeBranch}:.appengine/app.json`] })).stdout); } catch { previous = null; }
      if (previous && previous.contentHash === metadata.contentHash && previous.manifestHash === metadata.manifestHash && previous.workflowVersion === metadata.workflowVersion && previous.runtimeHash === metadata.runtimeHash) {
        return { branch: safeBranch, reused: true, deploymentManifest: previous.deploymentManifest };
      }
      await runGit({ cwd: repoPath, args: ["checkout", "-B", safeBranch, `origin/${safeBranch}`] });
    } else {
      await runGit({ cwd: repoPath, token, args: ["fetch", "origin", baseBranch] });
      await runGit({ cwd: repoPath, args: ["checkout", "-b", safeBranch, `origin/${baseBranch}`] });
    }
    const extractedDir = nodePath.join(workspace, "package");
    const extraction = await extractSafeZip(zipPath, extractedDir);
    const copiedManifest = await copyExtractedPackageResources({ repoPath, extractedDir, manifest: deploymentManifest || metadata.deploymentManifest });
    const metadataWithManifest = { ...metadata, deploymentManifest: copiedManifest, resources: copiedManifest.resources };
    await writeDeploymentAppFiles({ repoPath, metadata: metadataWithManifest, appEngineUrls, pipelineClientId, provisionName: metadata.provisionPipelineName });
    await runGit({ cwd: repoPath, args: ["add", "--all", "--", "."] });
    await runGit({ cwd: repoPath, args: ["commit", "-m", `${metadata.operation} ${metadata.slug} application`] });
    const push = await runGit({ cwd: repoPath, token, args: ["push", ...(branchExists ? [] : [`--force-with-lease=refs/heads/${safeBranch}:`]), "origin", `HEAD:refs/heads/${safeBranch}`] });
    return { branch: safeBranch, baseBranch, extraction, push, deploymentManifest: copiedManifest };
  });
}

async function getPipelineByName(client, project, name) {
  const result = await client.get({ project, path: "_apis/pipelines", expected: [200] });
  return (result?.value || []).find((pipeline) => String(pipeline.name || "").toLowerCase() === name.toLowerCase()) || null;
}

// Azure DevOps rejects every run of a YAML definition that has no default agent queue.
async function resolveDeploymentQueue(client, project) {
  const response = await client.get({ project, path: "_apis/distributedtask/queues",
    query: { queueName: DEPLOYMENT_AGENT_POOL, actionFilter: "use" }, apiVersion: "7.1-preview.1" });
  const queue = (response.value || []).find(q => q.name === DEPLOYMENT_AGENT_POOL);
  if (!queue?.id) throw new Error(`deployment_agent_queue_not_available:${DEPLOYMENT_AGENT_POOL}`);
  return { id: queue.id, name: queue.name, pool: { id: queue.pool?.id, name: queue.pool?.name || queue.name } };
}

async function createPipelineIfMissing(client, project, { name, repository, yamlPath = "/azure-pipelines-provision.yml", branch = "main" }) {
  if (branch !== "main") throw new Error("deployment_pipeline_branch_must_be_main");
  const queue = await resolveDeploymentQueue(client, project);
  const existing = await getPipelineByName(client, project, name);
  const desired = {
    queue,
    name, path: "\\", type: "build", queueStatus: "enabled", jobAuthorizationScope: "project",
    repository: { id: repository.id, name: repository.name, type: "TfsGit", defaultBranch: "refs/heads/main", url: repository.remoteUrl || repository.webUrl },
    process: { type: 2, yamlFilename: yamlPath },
    triggers: [{ triggerType: "continuousIntegration", settingsSourceType: 2, branchFilters: ["+refs/heads/main"], batchChanges: false }],
  };
  if (existing) {
    const definition = await client.get({ project, path: `_apis/build/definitions/${existing.id}` });
    if (definition.repository?.id?.toLowerCase() !== repository.id.toLowerCase() || definition.process?.yamlFilename !== yamlPath) {
      throw new Error(`deployment_pipeline_identity_conflict:${name}`);
    }
    const pipeline = await client.put({ project, path: `_apis/build/definitions/${existing.id}`,
      body: { ...definition, ...desired, repository: { ...definition.repository, ...desired.repository } }, expected: [200] });
    return { pipeline, created: false };
  }
  const pipeline = await client.post({ project, path: "_apis/build/definitions", body: desired, expected: [200, 201] });
  return { pipeline, created: true };
}

// CI-02 (opt-in, APP_DEPLOYMENT_MAIN_BRANCH_POLICY=true): main, the prod integration branch, only
// accepts pull requests approved by someone other than their author. The MCP never merges into main
// (assertAutoMergeTargetBranch), so the policy never blocks the MCP itself.
const MINIMUM_REVIEWERS_POLICY_TYPE = "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd";
async function ensureMainBranchReviewPolicy(client, project, repository, env = process.env) {
  if (!/^(1|true|yes)$/i.test(String(env.APP_DEPLOYMENT_MAIN_BRANCH_POLICY || "").trim())) return { configured: false, reason: "disabled" };
  const existing = await client.get({ project, path: "_apis/policy/configurations",
    query: { repositoryId: repository.id, refName: "refs/heads/main", policyType: MINIMUM_REVIEWERS_POLICY_TYPE } });
  if ((existing.value || []).some((policy) => policy.isEnabled && policy.isBlocking && policy.settings?.creatorVoteCounts === false && Number(policy.settings?.minimumApproverCount) >= 1)) {
    return { configured: true, created: false };
  }
  await client.post({ project, path: "_apis/policy/configurations", expected: [200, 201], body: {
    isEnabled: true, isBlocking: true, type: { id: MINIMUM_REVIEWERS_POLICY_TYPE },
    settings: { minimumApproverCount: 1, creatorVoteCounts: false, allowDownvotes: false, resetOnSourcePush: true,
      scope: [{ repositoryId: repository.id, refName: "refs/heads/main", matchKind: "exact" }] } } });
  return { configured: true, created: true };
}

// Dev only. A branch push normally triggers the dev pipeline; this covers republishing an
// unchanged package, where the branch already exists and no new commit is created.
async function queueDeploymentRun(client, project, pipelineId, branch, templateParameters = null) {
  const run = await client.post({
    project,
    path: `_apis/pipelines/${pipelineId}/runs`,
    body: { resources: { repositories: { self: { refName: `refs/heads/${branch}` } } }, ...(templateParameters ? { templateParameters } : {}) },
    expected: [200, 201],
  });
  return { id: run.id, url: run._links?.web?.href || run.url, state: run.state };
}

// Every app repository needs the integration branch its pipeline deploys from. dev is created
// from the current main head the first time an app deploys to dev.
async function ensureIntegrationBranch(client, project, repository, branch) {
  const name = String(branch || "").replace(/^refs\/heads\//, "");
  if (!name) throw new Error("branch_required");
  const refs = await client.get({ project, path: `_apis/git/repositories/${encodeURIComponent(repository)}/refs`, query: { filter: `heads/${name}` } });
  const existing = (refs.value || []).find((ref) => ref.name === `refs/heads/${name}`);
  if (existing) return { branch: name, created: false, objectId: existing.objectId };
  if (name === "main") throw new Error("integration_branch_missing:main");
  const mainRefs = await client.get({ project, path: `_apis/git/repositories/${encodeURIComponent(repository)}/refs`, query: { filter: "heads/main" } });
  const main = (mainRefs.value || []).find((ref) => ref.name === "refs/heads/main");
  if (!main?.objectId) throw new Error(`integration_branch_source_missing:main`);
  // Creating the branch as a push with a ***NO_CI*** commit keeps Azure Pipelines from running
  // the pipeline YAML that main happens to carry: the branch must only ever deploy commits that
  // a completed pull request merged into it.
  const push = await client.post({
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}/pushes`,
    body: {
      refUpdates: [{ name: `refs/heads/${name}`, oldObjectId: main.objectId }],
      commits: [{
        comment: `Create ${name} integration branch ***NO_CI***`,
        changes: [{
          changeType: "add",
          item: { path: `/.appengine/${name}-integration.md` },
          newContent: {
            content: `# ${name} integration branch\n\nThis branch is the only source the ${name} pipeline deploys from.\nIt is written exclusively by pull requests from ai/feature-* and ai/bug-* branches.\n`,
            contentType: "rawtext",
          },
        }],
      }],
    },
    expected: [200, 201],
  });
  const objectId = push.refUpdates?.[0]?.newObjectId || push.commits?.[0]?.commitId;
  if (!objectId) throw new Error(`integration_branch_create_failed:${name}`);
  return { branch: name, created: true, objectId };
}

// The only merge the MCP may perform. Completing a pull request into any branch other than an
// auto-merge branch (today: dev) is rejected before the request is sent.
async function completePullRequestIntoAutoMergeBranch(client, project, repository, pullRequestId, { mergeStrategy = "squash", deleteSourceBranch = true, waitMs = 45000, mergeReadyWaitMs = 30000, mergeCommitMessage = "" } = {}) {
  const id = Number(pullRequestId);
  if (!Number.isInteger(id) || id < 1) throw new Error("invalid_pull_request_id");
  const path = `_apis/git/repositories/${encodeURIComponent(repository)}/pullrequests/${id}`;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Azure DevOps reports these enums as strings on this api-version, but tolerate the numeric form.
  const STATUS = { 1: "active", 2: "abandoned", 3: "completed" };
  const MERGE = { 0: "notSet", 1: "queued", 2: "conflicts", 3: "succeeded", 4: "rejectedByPolicy", 5: "failure" };
  const read = async () => {
    const pr = await client.get({ project, path });
    return { ...pr, status: STATUS[pr.status] || pr.status, mergeStatus: MERGE[pr.mergeStatus] || pr.mergeStatus };
  };
  const failed = (pr) => pr.status === "abandoned" || ["conflicts", "failure", "rejectedByPolicy"].includes(pr.mergeStatus);

  let pr = await read();
  assertAutoMergeTargetBranch(pr.targetRefName);
  if (pr.status === "completed") return { pullRequestId: id, status: "completed", mergeCommitId: pr.lastMergeCommit?.commitId || null, targetBranch: pr.targetRefName, alreadyCompleted: true };
  if (pr.status !== "active") throw new Error(`pull_request_not_active:${pr.status}`);
  if (pr.isDraft) {
    await client.patch({ project, path, body: { isDraft: false }, expected: [200] });
    pr = await read();
  }

  // A completion request sent while the merge preview is still queued is accepted with 200 and
  // then silently dropped, leaving the pull request active forever. Wait for a computed,
  // conflict-free merge first.
  const mergeReadyDeadline = Date.now() + Math.max(0, mergeReadyWaitMs);
  while (pr.mergeStatus !== "succeeded") {
    if (failed(pr)) throw new Error(`pull_request_merge_failed:${pr.status}:${pr.mergeStatus || "unknown"}`);
    if (Date.now() >= mergeReadyDeadline) throw new Error(`pull_request_merge_not_ready:${pr.mergeStatus || "unknown"}`);
    await sleep(1500);
    pr = await read();
  }

  const complete = async (commitId) => {
    if (!/^[0-9a-f]{40}$/i.test(commitId || "")) throw new Error("pull_request_missing_source_commit");
    await client.patch({
      project,
      path,
      body: { status: "completed", lastMergeSourceCommit: { commitId }, completionOptions: { mergeStrategy, deleteSourceBranch, bypassPolicy: false, transitionWorkItems: false, ...(mergeCommitMessage ? { mergeCommitMessage } : {}) } },
      expected: [200],
    });
  };
  await complete(pr.lastMergeSourceCommit?.commitId);

  // Completion is asynchronous. Poll, and re-issue the request once if Azure DevOps dropped it.
  const deadline = Date.now() + Math.max(0, waitMs);
  let retried = false;
  let current = pr;
  for (;;) {
    await sleep(1500);
    current = await read();
    if (current.status === "completed") {
      return { pullRequestId: id, status: "completed", mergeCommitId: current.lastMergeCommit?.commitId || null, targetBranch: current.targetRefName, alreadyCompleted: false, retried };
    }
    if (failed(current)) throw new Error(`pull_request_merge_failed:${current.status}:${current.mergeStatus || "unknown"}`);
    if (Date.now() >= deadline) break;
    if (!retried && current.status === "active" && current.mergeStatus === "succeeded" && Date.now() >= deadline - Math.max(0, waitMs) / 2) {
      retried = true;
      await complete(current.lastMergeSourceCommit?.commitId);
    }
  }
  return { pullRequestId: id, status: current.status, mergeStatus: current.mergeStatus || null, mergeCommitId: null, targetBranch: current.targetRefName, retried, timedOut: true };
}

async function createPullRequest(client, project, repository, { sourceBranch, targetBranch = "main", title, description }) {
  const active = await client.get({ project, path: `_apis/git/repositories/${encodeURIComponent(repository)}/pullrequests`,
    query: { 'searchCriteria.status': 'active', 'searchCriteria.sourceRefName': `refs/heads/${sourceBranch}`, 'searchCriteria.targetRefName': `refs/heads/${targetBranch}` } });
  if (active.value?.length) return active.value[0];
  return await client.post({
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}/pullrequests`,
    body: {
      sourceRefName: `refs/heads/${sourceBranch}`,
      targetRefName: `refs/heads/${targetBranch}`,
      title,
      description,
      isDraft: false,
    },
    expected: [200, 201],
  });
}

// ---- Decommissioning (dev) ---------------------------------------------------------------
// The decommission pipeline is generated per app, next to its deploy pipelines. It has no
// trigger, so unlike the deploy definitions it is created on the integration branch and only ever
// runs when queued.
async function createDecommissionPipelineIfMissing(client, project, { name, repository, yamlPath, branch }) {
  const queue = await resolveDeploymentQueue(client, project);
  const existing = await getPipelineByName(client, project, name);
  const desired = {
    queue, name, path: "\\", type: "build", queueStatus: "enabled", jobAuthorizationScope: "project",
    repository: { id: repository.id, name: repository.name, type: "TfsGit", defaultBranch: `refs/heads/${branch}`, url: repository.remoteUrl || repository.webUrl },
    process: { type: 2, yamlFilename: yamlPath },
    triggers: [],
  };
  if (existing) {
    const definition = await client.get({ project, path: `_apis/build/definitions/${existing.id}` });
    if (definition.repository?.id?.toLowerCase() !== repository.id.toLowerCase() || definition.process?.yamlFilename !== yamlPath) {
      throw new Error(`decommission_pipeline_identity_conflict:${name}`);
    }
    const pipeline = await client.put({ project, path: `_apis/build/definitions/${existing.id}`,
      body: { ...definition, ...desired, repository: { ...definition.repository, ...desired.repository } }, expected: [200] });
    return { pipeline, created: false };
  }
  const pipeline = await client.post({ project, path: "_apis/build/definitions", body: desired, expected: [200, 201] });
  return { pipeline, created: true };
}

async function getAppMetadataFromBranch(client, project, repository, branch) {
  const response = await client.request({
    method: "GET", project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}/items`,
    query: { path: "/.appengine/app.json", includeContent: true, versionDescriptor: JSON.stringify({ versionType: "branch", version: branch }) },
    expected: [200, 404], returnResponse: true,
  });
  if (response.status !== 200) return null;
  const content = typeof response.data === "string" ? response.data : String(response.data?.content || "");
  if (!content.trim()) return null;
  try { return JSON.parse(content); } catch { throw new Error("decommission_app_metadata_invalid"); }
}

// Starts a decommission; deletes nothing itself. The pipeline it queues previews the plan and waits
// for the approvers of an Azure DevOps Environment before the Delete stage can run.
async function decommissionApp({ args, context, client, project }) {
  for (const field of ["queueRun", "serviceConnection", "resourceGroup", "subscriptionId", "approvalEnvironment", "deleteEnabled"]) {
    if (args[field] !== undefined) throw new Error(`decommission_argument_not_allowed:${field}`);
  }
  const environment = assertDecommissionEnvironment(requiredString(args, "environment"));
  const slug = normalizeSlug(requiredString(args, "slug"));
  if (requiredString(args, "confirmSlug") !== slug) throw new Error("decommission_confirmation_mismatch:confirmSlug_must_equal_slug");
  const flags = { deleteData: optionalBoolean(args, "deleteData"), purgeVaults: optionalBoolean(args, "purgeVaults") };

  const config = decommissionConfigFromEnv();
  const deployTarget = requiredDeploymentTarget({ environment });
  if (config.serviceConnection.toLowerCase() === String(deployTarget.serviceConnection || "").toLowerCase()) {
    throw new Error("decommission_service_connection_must_differ_from_deployment");
  }
  const integrationBranch = environmentIntegrationBranch(environment);
  const target = { subscriptionId: deployTarget.subscriptionId, resourceGroup: deployTarget.resourceGroup };

  const repo = await getRepositoryIfExists(client, project, slug);
  if (!repo) return textResult({ status: "not_found", reason: "app_repository_missing", slug, message: `There is no repository named ${slug}; nothing to decommission.` });
  const app = await getAppMetadataFromBranch(client, project, slug, integrationBranch);
  if (!app) return textResult({ status: "not_found", reason: "app_not_deployed_to_environment", slug, environment, message: `Repository ${slug} has no .appengine/app.json on ${integrationBranch}, so there is no ${environment} deployment to remove.` });
  if (app.slug !== slug) throw new Error("decommission_repository_slug_mismatch");

  // Everything that can be decided without writing anything is decided first.
  const plan = buildDecommissionPlan({ app, environment, target, flags, protectedNames: config.protectedNames });
  const gate = await assertApprovalGateReady(client, project, config);
  const yamlFile = decommissionPipelineFile(environment);
  const pipelineName = decommissionPipelineName(slug, environment);
  const yaml = generateDecommissionPipeline({ slug, environment, ...target, serviceConnection: config.serviceConnection,
    approvalEnvironment: config.approvalEnvironment, deleteEnabled: config.deleteEnabled, protectedNames: config.protectedNames });

  const branch = deploymentBranchName({ changeType: "feature", changeDescription: `decommission ${slug}` });
  const { urls: applicationEngineUrls, pipelineClientId } = appEngineConfig();
  const commitMessage = `Add ${environment} decommission pipeline for ${slug} ***NO_CI***`;
  const push = await withGitWorkspace(async (workspace) => {
    const repoPath = await gitClone({ token: context.adoToken, repoUrl: azureReposUrl({ organization: context.organization, project, repository: slug }), workspace });
    await gitSetBotIdentity({ repoPath, owner: context.user });
    await runGit({ cwd: repoPath, token: context.adoToken, args: ["fetch", "origin", integrationBranch] });
    const refs = await runGit({ cwd: repoPath, token: context.adoToken, args: ["ls-remote", "--heads", "origin", `refs/heads/${branch}`] });
    const branchExists = Boolean(refs.stdout.trim());
    if (branchExists) {
      await runGit({ cwd: repoPath, token: context.adoToken, args: ["fetch", "origin", branch] });
      await runGit({ cwd: repoPath, args: ["checkout", "-B", branch, `origin/${branch}`] });
    } else {
      await runGit({ cwd: repoPath, args: ["checkout", "-b", branch, `origin/${integrationBranch}`] });
    }
    // Old apps carry an older runtime without the decommission runner; refresh it from this server.
    await writeDeploymentRuntime({ repoPath, metadata: app, appEngineUrls: applicationEngineUrls, pipelineClientId });
    await writeFile(nodePath.join(repoPath, yamlFile), yaml, { mode: 0o600 });
    const changed = (await runGit({ cwd: repoPath, args: ["status", "--porcelain"] })).stdout.trim();
    if (!changed) return { branch, changed: false };
    await runGit({ cwd: repoPath, args: ["add", "--all", "--", "."] });
    await runGit({ cwd: repoPath, args: ["commit", "-m", commitMessage] });
    await runGit({ cwd: repoPath, token: context.adoToken, args: ["push", "origin", `HEAD:refs/heads/${branch}`] });
    return { branch, changed: true };
  });

  let pullRequest = null;
  if (push.changed) {
    const created = await createPullRequest(client, project, slug, { sourceBranch: branch, targetBranch: integrationBranch,
      title: `Add ${environment} decommission pipeline for ${slug}`,
      description: `Adds ${yamlFile} and refreshes the MCP runtime. This only adds the decommission pipeline; nothing is deleted until its Delete stage is approved in Azure DevOps Environment ${config.approvalEnvironment}.` });
    const merged = await completePullRequestIntoAutoMergeBranch(client, project, slug, created.pullRequestId, { mergeCommitMessage: commitMessage });
    pullRequest = { id: created.pullRequestId, status: merged.status, targetBranch: merged.targetBranch };
    if (merged.status !== "completed") {
      return textResult({ status: "pending_merge", slug, environment, pullRequest, message: `The pull request into ${integrationBranch} is not merged yet. Merge it, then call this tool again; no run was queued.` });
    }
  }

  const { pipeline, created: pipelineCreated } = await createDecommissionPipelineIfMissing(client, project, { name: pipelineName, repository: repo, yamlPath: `/${yamlFile}`, branch: integrationBranch });
  const active = await client.get({ project, path: "_apis/build/builds", query: { definitions: pipeline.id, statusFilter: "notStarted,inProgress,postponed" } });
  if (active.value?.length) {
    return textResult({ status: "already_running", slug, environment, pipeline: { id: pipeline.id, name: pipelineName }, run: { id: active.value[0].id, url: active.value[0]._links?.web?.href }, message: "A decommission run for this app is already waiting or running; no second run was queued." });
  }
  const run = await queueDeploymentRun(client, project, pipeline.id, integrationBranch, { confirmSlug: slug, deleteData: String(flags.deleteData), purgeVaults: String(flags.purgeVaults) });
  return textResult({
    status: "awaiting_approval", slug, registeredSlug: plan.registeredSlug, environment, repository: slug,
    pipeline: { id: pipeline.id, name: pipelineName, created: pipelineCreated }, pullRequest, run,
    deleteSwitch: config.deleteEnabled ? "on" : "off",
    approval: { environment: config.approvalEnvironment, group: config.approverGroup, environmentId: gate.environmentId },
    plan: { hash: plan.hash, flags: plan.flags, delete: plan.delete.map((item) => ({ type: item.type, name: item.name, data: item.dataBearing })), kept: plan.kept.map((item) => ({ type: item.type, name: item.name, reason: item.reason })) },
    preview: renderPlanMarkdown(plan, { deleteEnabled: config.deleteEnabled }),
    notIncluded: [`The app's entry on VibeApps (${plan.registeredSlug}) is not removed by this pipeline.`, "The Azure DevOps repository and pipelines are left in place."],
    message: config.deleteEnabled
      ? `Run queued. Nothing is deleted until the ${config.approverGroup} approve the Delete stage in Azure DevOps.`
      : `Run queued in dry-run mode: the administrator has not enabled deletes (APP_DECOMMISSION_DELETE_ENABLED), so after approval the pipeline only reports what it would delete.`,
  });
}

// Hash of the MCP-owned runtime snapshot. Included in app identity so that fixing the runtime
// always produces a new version, even when the caller package and manifest are unchanged.
let deploymentRuntimeHashCache = null;
async function deploymentRuntimeHash() {
  if (deploymentRuntimeHashCache) return deploymentRuntimeHashCache;
  const files = [["scripts/app-deployment-runner.mjs", new URL("../scripts/app-deployment-runner.mjs", import.meta.url)],
    ["scripts/app-decommission-runner.mjs", new URL("../scripts/app-decommission-runner.mjs", import.meta.url)]];
  for (const name of ["package.json", "package-lock.json"]) files.push([name, new URL(`../${name}`, import.meta.url)]);
  for (const entry of await readdir(new URL("./", import.meta.url), { withFileTypes: true })) {
    if (entry.isFile() && (entry.name.endsWith(".mjs") || entry.name === "appengine-authoring-guide.md")) {
      files.push([`src/${entry.name}`, new URL(entry.name, import.meta.url)]);
    }
  }
  const hash = createHash("sha256");
  for (const [name, url] of files.sort((a, b) => a[0].localeCompare(b[0]))) {
    hash.update(`${name}\0`);
    hash.update(await readFile(url));
    hash.update("\0");
  }
  deploymentRuntimeHashCache = `sha256:${hash.digest("hex")}`;
  return deploymentRuntimeHashCache;
}

async function publishStaticWebsiteFromZipPackage({ args, context, client, project }) {
  // The developer chooses the environment; the MCP owns what each environment means.
  const environment = normalizeDeploymentEnvironment(requiredString(args, "environment"));
  const environmentSpec = deploymentEnvironment(environment);
  const deploymentTargets = appDeploymentTargets();
  const deploymentTarget = requiredDeploymentTarget({ environment });
  const security = simpleDeploymentOptions();
  for (const field of ["queueRun", "applicationEngineUrl", "pipelineClientId"]) {
    if (args[field] !== undefined) throw new Error(`deployment_argument_removed:${field}:merge_main_then_approve`);
  }
  const operation = normalizeOperation(requiredString(args, "operation"));
  const deploymentManifest = normalizeDeploymentManifest(args);
  const applicationType = deploymentManifest.compatibilityApplicationType || (deploymentManifest.resources.length === 1 ? deploymentManifest.resources[0].type : "manifest");
  const slug = normalizeSlug(requiredString(args, "slug"));
  const packageId = requiredString(args, "packageId");
  const name = requiredString(args, "name");
  const description = optionalString(args, "description", "Protected static website");
  const ownerEmail = requiredString(args, "ownerEmail");
  const ownerName = requiredString(args, "ownerName");
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(slug)) throw new Error("invalid_deployment_slug:3_to_63_characters_starting_with_letter");
  // Dev registers as <slug>-dev, so the slug must leave room for the suffix.
  const registeredSlug = registeredAppSlug(slug, environment);
  if (!/^[a-z][a-z0-9-]{2,62}$/.test(registeredSlug)) throw new Error("invalid_deployment_slug:shorten_the_slug_to_leave_room_for_the_dev_suffix");
  const basePath = `/run/${registeredSlug}/`;
  if (!deploymentManifest.resources.some(r => ["staticwebsite", "containerapp"].includes(r.type))) throw new Error("deployment_requires_web_resource");
  for (const [field, value] of Object.entries({ name, ownerEmail, ownerName })) if (value.length > 512 || /[\x00-\x1f]/.test(value)) throw new Error(`invalid_app_metadata:${field}`);
  const providedAppId = optionalString(args, "appId", "");
  const manifestForMetadata = { version: deploymentManifest.version, resources: deploymentManifest.resources };
  const contentHash = await packageContentHash(packageId, context.user);
  const manifestHash = stableJsonHash(manifestForMetadata);
  const runtimeHash = await deploymentRuntimeHash();
  // Human-readable working branch, e.g. ai/feature-make-things-better or ai/bug-fix-login.
  const changeType = optionalString(args, "changeType", "feature");
  const changeDescription = requiredString(args, "changeDescription");
  const branch = deploymentBranchName({ changeType, changeDescription });
  const integrationBranch = environmentIntegrationBranch(environment);
  const requestedIdentity = { appId: providedAppId, slug, name, ownerEmail, deploymentManifest: manifestForMetadata, contentHash, manifestHash, runtimeHash };
  const repositoryName = slug;
  const provisionName = provisionPipelineName(slug, environment);
  const registerName = registerPipelineName(slug);
  const { urls: applicationEngineUrls, pipelineClientId } = appEngineConfig();
  // Mandatory preflight completes before any repository or pipeline writes.
  // No external security JSON, template repository or check-management permission is required.
  const preflight = await withGitWorkspace(async workspace => {
    const zip = await getPackageZipPath(packageId, context.user, PACKAGE_CONFIG);
    const rootDir = nodePath.join(workspace, "preflight");
    await extractSafeZip(zip, rootDir);
    const result = await runAppenginePreflight({ rootDir, slug });
    if (!result.summary.ready) throw new Error(`deployment_preflight_failed:${JSON.stringify(result.findings.filter(f => f.severity === "error"))}`);
    // Validate package layout without writing to a repository.
    await copyExtractedPackageResources({ repoPath: nodePath.join(workspace, "layout"), extractedDir: rootDir, manifest: deploymentManifest });
    return result;
  });

  const [repo, appLookup, similarApps] = await Promise.all([
    getRepositoryIfExists(client, project, repositoryName),
    appEngineGetAppInEnvironments({ urls: applicationEngineUrls, pipelineClientId, slug }),
    findSimilarAppRepos(client, project, requestedIdentity),
  ]);

  const similarDifferentRepo = similarApps.find((candidate) => candidate.repository.name.toLowerCase() !== repositoryName.toLowerCase());
  const existingSameSlugApp = appLookup.exists;
  if (operation === "create" && (existingSameSlugApp || similarDifferentRepo)) {
    return textResult({
      status: "conflict",
      reason: similarDifferentRepo ? "similar_app_repo_exists" : "app_or_repo_exists",
      slug,
      appId: providedAppId || generatedAppId(slug),
      existing: {
        azureDevOps: repo ? { repoExists: true, repoUrl: repo.webUrl, readmeSummary: await getReadmeSummary(client, project, repositoryName) } : { repoExists: false },
        appEngine: appLookup.exists ? appLookup.data?.app || appLookup.data : { exists: false },
        similarApps: similarApps.slice(0, 5).map((candidate) => ({
          score: candidate.score,
          slug: candidate.metadata.slug || candidate.repository.name,
          appId: candidate.metadata.appId,
          name: candidate.metadata.name,
          repo: candidate.repository.name,
          repoUrl: candidate.repository.webUrl,
        })),
      },
      message: similarDifferentRepo
        ? `A similar app repo already exists: ${similarDifferentRepo.repository.name}. Reuse it with operation: update unless the user explicitly asks for a separate app.`
        : "An VibeApps App app with this slug already exists. Use update if this is the same app, or choose another slug.",
    });
  }

  if (operation === "update" && !repo) {
    return textResult({
      status: "not_found",
      reason: "app_or_repo_missing",
      slug,
      existing: {
        azureDevOps: repo ? { repoExists: true, repoUrl: repo.webUrl } : { repoExists: false },
        appEngine: appLookup.exists ? appLookup.data?.app || appLookup.data : { exists: false },
      },
      message: "Update requires an existing Azure Repos repository for this slug.",
    });
  }

  let repository = repo;
  if (!repository) {
    repository = await client.post({
      project,
      path: "_apis/git/repositories",
      body: { name: repositoryName },
      expected: [201],
    });
    await gitBootstrapMainBranch({ token: context.adoToken, organization: context.organization, project, repository: repositoryName, repoName: repositoryName, owner: context.user });
  }

  const existingApp = appLookup.data?.app || {};
  const existingMetadata = repo ? await getAppMetadataIfExists(client, project, repositoryName) : null;
  const appId = providedAppId || existingMetadata?.appId || generatedAppId(slug);
  const storageAccountName = operation === "update" ? String(existingApp.staticStorageAccount || "") : "";

  const { ownerObjectId } = resolveAppOwnerObjectId({ existingMetadata, ownerEmail, user: context.user });
  const metadata = { workflowVersion: DEPLOYMENT_WORKFLOW_VERSION, appIdentityVersion: 2, appId, operation, applicationType, slug, environment, registeredSlug, basePath, name, description, ownerEmail, ownerName, ...(ownerObjectId ? { ownerObjectId } : {}), repository: repositoryName, provisionPipelineName: provisionName, registerPipelineName: registerName, storageAccountName, deploymentTarget, deploymentTargets, deploymentManifest: manifestForMetadata, resources: manifestForMetadata.resources, contentHash, manifestHash, runtimeHash, createdAt: existingMetadata?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
  // Register every configured environment's definition now, even for a new repo whose YAML is still in the branch.
  const pipelineInfos = {};
  for (const id of DEPLOYMENT_ENVIRONMENT_IDS) {
    if (!deploymentTargets[id]) continue;
    pipelineInfos[id] = await createPipelineIfMissing(client, project, { name: provisionPipelineName(slug, id), repository, yamlPath: `/${DEPLOYMENT_ENVIRONMENTS[id].pipelineFile}`, branch: "main" });
  }
  // Best effort: a caller without "Edit policies" permission still gets the app published.
  let mainBranchPolicy;
  try { mainBranchPolicy = await ensureMainBranchReviewPolicy(client, project, repository); }
  catch (error) { mainBranchPolicy = { configured: false, reason: `policy_failed:${String(error?.message || error).slice(0, 200)}` }; }
  const provisionPipelineInfo = pipelineInfos[environment];
  const pipelineSummary = Object.fromEntries(Object.entries(pipelineInfos).map(([id, info]) => [id, {
    id: info.pipeline.id,
    name: provisionPipelineName(slug, id),
    created: info.created,
    requiresPullRequest: DEPLOYMENT_ENVIRONMENTS[id].requiresPullRequest,
    requiresApproval: DEPLOYMENT_ENVIRONMENTS[id].requiresApproval,
    resourceGroup: deploymentTargets[id].resourceGroup,
    url: info.pipeline._links?.web?.href || `${client.baseUrl}/${encodeURIComponent(project)}/_build?definitionId=${info.pipeline.id}`,
  }]));
  // Both flows deploy from an integration branch, so both can already be finished there.
  const mainHasRequestedApp = environmentSpec.requiresPullRequest && existingMetadata?.workflowVersion === DEPLOYMENT_WORKFLOW_VERSION && mainContainsRequestedApp(existingMetadata, metadata);
  if (mainHasRequestedApp) {
    return textResult({ status: "already_on_main", slug, registeredSlug, environment, appId, preflight,
      repository: { name: repositoryName, id: repository.id, url: repository.webUrl, branch: integrationBranch },
      pipelines: { provision: { id: provisionPipelineInfo.pipeline.id, name: provisionName, branch: integrationBranch }, register: null, environments: pipelineSummary },
      run: null, pullRequest: null,
      message: `This version is already on ${integrationBranch}. The merge-triggered pipeline owns deployment${environmentSpec.requiresApproval ? " and human approval" : ""}; no model follow-up or duplicate run was queued.` });
  }

  // The integration branch must exist before a pull request can target it.
  const integrationBranchInfo = await ensureIntegrationBranch(client, project, repositoryName, integrationBranch);

  const push = await pushAppPackageBranch({
    token: context.adoToken,
    organization: context.organization,
    project,
    repository: repositoryName,
    branch,
    baseBranch: integrationBranch,
    packageId,
    owner: context.user,
    metadata,
    deploymentManifest: manifestForMetadata,
    appEngineUrls: applicationEngineUrls,
    pipelineClientId,
  });

  // Both environments go through a pull request into their integration branch. Prod waits for a
  // human merge and the ManualValidation gate; dev is merged by the MCP straight away.
  const pullRequest = await createPullRequest(client, project, repositoryName, {
    sourceBranch: branch,
    targetBranch: integrationBranch,
    title: `${operation === "create" ? "Create" : "Update"} ${name}`,
    description: environmentSpec.requiresApproval
      ? `VibeApps App ${operation} request for slug \`${slug}\` targeting **prod** (${deploymentTarget.resourceGroup}, registered on ${applicationEngineUrls.prod}${basePath}). The deployment pipeline is already registered. Merge to ${integrationBranch} to automatically start validation, then approve the ManualValidation deployment job. No model follow-up is required.`
      : `VibeApps App ${operation} request for slug \`${slug}\` targeting **dev** (${deploymentTarget.resourceGroup}). The MCP merges this pull request into ${integrationBranch} itself; the dev pipeline then deploys the merged commit and registers ${registeredSlug} on ${applicationEngineUrls.dev}${basePath}. No human review or approval is required.`,
  });
  // Dev only: the MCP is allowed to complete its own pull request, but only into dev.
  const merge = environmentSpec.autoCompletePullRequest
    ? await completePullRequestIntoAutoMergeBranch(client, project, repositoryName, pullRequest.pullRequestId)
    : null;
  // The merge itself is a push to the integration branch, which is the trigger allowed to deploy.
  // A definition created in this very call may not have its YAML trigger registered yet, so only
  // then is a run queued explicitly, and only after the merge completed, so the queued commit is
  // the merged one. Never queue before the merge: that would deploy an unmerged commit.
  const run = merge?.status === "completed" && provisionPipelineInfo?.created
    ? await queueDeploymentRun(client, project, provisionPipelineInfo.pipeline.id, integrationBranch)
    : null;

  await markPackageUsed(packageId, context.user, PACKAGE_CONFIG);
  return textResult({
    status: environmentSpec.autoCompletePullRequest ? (merge?.status === "completed" ? "deploying" : "pending_merge") : "pending_merge",
    operation,
    environment,
    changeType: normalizeChangeType(changeType),
    integrationBranch: { name: integrationBranch, created: integrationBranchInfo.created },
    applicationType,
    deploymentManifest: push.deploymentManifest,
    slug,
    registeredSlug,
    appId,
    resourceGroup: deploymentTarget.resourceGroup,
    identity: { appId, contentHash, manifestHash, runtimeHash },
    repository: { name: repositoryName, id: repository.id, url: repository.webUrl, branch },
    pullRequest: pullRequest ? { id: pullRequest.pullRequestId, url: pullRequest.url, webUrl: pullRequest._links?.web?.href, targetBranch: integrationBranch } : null,
    merge,
    pipelines: {
      provision: provisionPipelineInfo ? { id: provisionPipelineInfo.pipeline.id, name: provisionName, created: provisionPipelineInfo.created, branch: integrationBranch, url: provisionPipelineInfo.pipeline._links?.web?.href || `${client.baseUrl}/${encodeURIComponent(project)}/_build?definitionId=${provisionPipelineInfo.pipeline.id}` } : null,
      register: null,
      environments: pipelineSummary,
    },
    mainBranchPolicy,
    run,
    protectedUrl: `${applicationEngineUrls[environment]}${basePath}`,
    keyVaultOwnerAccess: keyVaultOwnerAccessSummary({ manifest: manifestForMetadata, metadata, resourceGroup: deploymentTarget.resourceGroup }),
    preflight,
    workflowVersion: DEPLOYMENT_WORKFLOW_VERSION,
    message: environmentSpec.requiresApproval
      ? `PR ${pullRequest.pullRequestId} and the ${integrationBranch}-only prod pipeline are ready, targeting ${deploymentTarget.resourceGroup}. Merge the PR; Azure DevOps automatically validates the merged commit and waits for the ManualValidation human deployment approval. Registration runs once after successful deployment. No return to the model is needed.`
      : merge?.status === "completed"
        ? `Branch ${branch} was merged into ${integrationBranch} by the MCP (PR ${pullRequest.pullRequestId}) and the dev pipeline ${provisionName} deploys that commit to ${deploymentTarget.resourceGroup} and registers ${registeredSlug}. No human review, approval or model follow-up is required.`
        : `Branch ${branch} is pushed and PR ${pullRequest.pullRequestId} into ${integrationBranch} is open, but the merge did not complete yet (${merge?.mergeStatus || merge?.status || "unknown"}). Resolve the conflict or policy blocking the merge; the dev pipeline deploys as soon as the PR completes.`,
  });
}


function normalizeGitRef(value, fallback = "") {
  const ref = String(value || fallback).trim().replace(/^refs\/heads\//, "");
  if (!ref) return "";
  if (ref.startsWith("-") || ref.includes("..") || ref.includes("\\") || ref.includes("~") || ref.includes("^") || ref.includes(":")) {
    throw new Error(`invalid_git_ref:${value}`);
  }
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref)) throw new Error(`invalid_git_ref:${value}`);
  return ref;
}

function safeZipFileName(value) {
  const safe = String(value || "repository")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "repository";
  return safe.toLowerCase().endsWith(".zip") ? safe : `${safe}.zip`;
}

async function gitCloneRepositoryToDownloadPackage({ token, organization, project, repository, branch, owner, publicBaseUrl }) {
  const repoUrl = azureReposUrl({ organization, project, repository });
  return await withGitWorkspace(async (workspace) => {
    const repoPath = await gitClone({ token, repoUrl, workspace });
    const normalizedBranch = normalizeGitRef(branch);
    if (normalizedBranch) {
      await runGit({ token, cwd: repoPath, args: ["checkout", "--detach", `refs/remotes/origin/${normalizedBranch}`] });
    }

    const zipPath = nodePath.join(workspace, "repository.zip");
    await runGit({ cwd: repoPath, args: ["archive", "--format=zip", `--output=${zipPath}`, "HEAD"] });
    const buffer = await readFile(zipPath);
    const packageFileName = safeZipFileName(`${repository}${normalizedBranch ? `-${normalizedBranch.replaceAll("/", "-")}` : ""}.zip`);
    const downloadPackage = await createDownloadPackage(
      {
        fileName: packageFileName,
        owner,
        buffer,
      },
      PACKAGE_CONFIG,
    );
    const relativeDownloadUrl = `/packages/${downloadPackage.packageId}/download`;
    const base = String(publicBaseUrl || "").replace(/\/$/, "");
    return {
      packageId: downloadPackage.packageId,
      downloadUrl: base ? `${base}${relativeDownloadUrl}` : relativeDownloadUrl,
      downloadToken: downloadPackage.downloadToken,
      fileName: downloadPackage.fileName,
      sha256: downloadPackage.sha256,
      sizeBytes: downloadPackage.sizeBytes,
      expiresAt: downloadPackage.expiresAt,
      repository,
      branch: normalizedBranch || null,
    };
  });
}

function normalizePath(path) {
  const value = String(path || "").trim();
  if (!value) throw new Error("path_required");
  if (value.includes("..")) throw new Error("path_must_not_contain_parent_traversal");
  return value.startsWith("/") ? value : `/${value}`;
}

// Wiki page creation is org-wide but confined to this root path.
const AI_GENERATED_WIKI_ROOT = "/AI-Generated";
function assertAiGeneratedWikiPath(pagePath) {
  const lower = String(pagePath || "").toLowerCase();
  const rootLower = AI_GENERATED_WIKI_ROOT.toLowerCase();
  if (lower !== rootLower && !lower.startsWith(`${rootLower}/`)) {
    throw new Error(`wiki_page_path_must_be_under:${AI_GENERATED_WIKI_ROOT}`);
  }
}

function createClient(context) {
  return new AdoRestClient({
    organization: context.organization,
    token: context.adoToken,
    defaultProject: context.defaultProject,
  });
}

function projectIdOrDefault(args, context) {
  return optionalString(args, "projectId", context.defaultProjectId || "");
}


function splitNodePath(path) {
  const clean = String(path || "").trim().replace(/^\/+|\/+$/g, "");
  if (!clean) throw new Error("node_path_required");
  if (clean.includes("..")) throw new Error("node_path_must_not_contain_parent_traversal");
  const parts = clean.split("/").filter(Boolean);
  return {
    name: parts.at(-1),
    parentPath: parts.slice(0, -1).join("/"),
    fullPath: parts.join("/"),
  };
}

async function assertClassificationNodeDoesNotExist(client, project, structureGroup, path) {
  const response = await client.get({
    project,
    path: `_apis/wit/classificationnodes/${structureGroup}/${path}`,
    expected: [200, 404],
    returnResponse: true,
  });
  if (response.status === 200) throw new Error(`classification_node_already_exists:${structureGroup}/${path}`);
}

async function listTeams(client, projectId) {
  const result = await client.get({
    path: `_apis/projects/${encodeURIComponent(projectId)}/teams`,
    expected: [200],
  });
  return result?.value || [];
}

async function listFeeds(client, project) {
  const result = await client.get({
    base: client.feedsBaseUrl,
    project,
    path: "_apis/packaging/feeds",
    expected: [200],
  });
  return result?.value || [];
}

async function getRepository(client, project, repository) {
  return await client.get({
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}`,
  });
}

async function listRefs(client, project, repository, filter = "heads/") {
  const result = await client.get({
    project,
    path: `_apis/git/repositories/${encodeURIComponent(repository)}/refs`,
    query: { filter },
  });
  return result?.value || [];
}

async function assertRepositoryEmpty(client, project, repository) {
  const refs = await listRefs(client, project, repository, "");
  if (refs.length > 0) {
    throw new Error("repository_not_empty");
  }
}

async function refBranchExists(client, project, repository, branch) {
  const safeBranch = String(branch || "").replace(/^refs\/heads\//, "");
  if (!safeBranch) throw new Error("branch_required");
  const refs = await listRefs(client, project, repository, `heads/${safeBranch}`);
  return refs.some((ref) => ref?.name === `refs/heads/${safeBranch}`);
}

async function assertRefBranchExists(client, project, repository, branch, label) {
  if (!(await refBranchExists(client, project, repository, branch))) {
    throw new Error(`${label || "branch"}_not_found:${branch}`);
  }
}

const CUSTOM_REPO_TOOLS = [
  {
    name: "custom_repo_create_repository",
    description: "Create a new Azure Repos Git repository in the configured Azure DevOps project, bootstrap a main branch with a minimal README and create the dev integration branch from it. Development then happens on ai/feature-* or ai/bug-* branches merged into dev. Create-only; does not delete or modify existing repositories. Repository writes are confined to the VibeApps project only.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        name: { type: "string", description: "Repository name to create." },
      },
      required: ["name"],
    },
  },
];

const CUSTOM_WIKI_TOOLS = [
  {
    name: "custom_wiki_create_wiki",
    description: "Create a new Azure DevOps wiki. Create-only; does not edit or delete existing wikis.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        projectId: { type: "string", description: "Project GUID. Defaults to configured AZURE_DEVOPS_PROJECT_ID." },
        name: { type: "string", description: "Wiki name to create." },
        type: { type: "string", enum: ["projectWiki", "codeWiki"], description: "Wiki type. Defaults to projectWiki." },
        repositoryId: { type: "string", description: "Backing repo ID for codeWiki only." },
        mappedPath: { type: "string", description: "Mapped repo folder path for codeWiki only. Defaults to /." },
        version: { type: "string", description: "Branch/version for codeWiki only. Defaults to main." },
      },
      required: ["name"],
    },
  },
  {
    name: "custom_wiki_create_page_only",
    description: "Create a new wiki page in any project's wiki across the organization. The page path must be under /AI-Generated. Fails if the page already exists; never edits existing pages.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name (any project in the organization). Defaults to configured AZURE_DEVOPS_PROJECT." },
        wikiIdentifier: { type: "string", description: "Wiki ID or wiki name." },
        path: { type: "string", description: "New wiki page path. Must be under /AI-Generated (e.g. /AI-Generated/My-Page)." },
        content: { type: "string", description: "Markdown page content." },
        comment: { type: "string", description: "Optional page creation comment." },
      },
      required: ["wikiIdentifier", "path", "content"],
    },
  },
];


const CUSTOM_BOARDS_ARTIFACTS_TOOLS = [
  {
    name: "custom_work_create_area_path",
    description: "Create a new Azure Boards area path. Create-only; fails if the area path already exists.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        path: { type: "string", description: "Area path to create, relative to the project root, e.g. TeamA/ComponentB." },
      },
      required: ["path"],
    },
  },
  {
    name: "custom_work_create_team",
    description: "Create a new Azure DevOps team in the configured project. Create-only; does not manage team members or permissions.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        projectId: { type: "string", description: "Project GUID. Defaults to configured AZURE_DEVOPS_PROJECT_ID." },
        name: { type: "string", description: "Team name to create." },
        description: { type: "string", description: "Optional team description." },
      },
      required: ["name"],
    },
  },
  {
    name: "custom_artifacts_create_feed",
    description: "Create a new project-scoped Azure Artifacts feed. Create-only; does not manage feed permissions or delete feeds.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        name: { type: "string", description: "Feed name to create." },
        description: { type: "string", description: "Optional feed description, max 255 characters." },
        hideDeletedPackageVersions: { type: "boolean", description: "Whether to hide deleted package versions. Defaults to true." },
      },
      required: ["name"],
    },
  },
];


const CUSTOM_APP_TOOLS = [
  {
    name: "vibeapps_app_deploy",
    description: `Create or update a VibeApps app from a ZIP and an approved resource manifest, maintaining one Azure Repos repo per app identity. Deploys to two environments, each with its own resource group and its own VibeApps instance: dev registers <slug>-dev on ${vibeAppsLinks().dev} (app URL ${vibeAppsLinks().dev}/run/<slug>-dev/), prod registers <slug> on ${vibeAppsLinks().prod} (app URL ${vibeAppsLinks().prod}/run/<slug>/). Instances: dev always runs each containerapp as a single instance that sleeps when idle (scale to zero, first request after idle is slower). For prod, ALWAYS ASK the developer whether each containerapp runs as a single instance or multiple instances and, if multiple, the maximum (2-5); put the answer in maxReplicas (without an answer prod defaults to 1 instance). In both environments every app must be built multi-instance safe (authoring guide section 3a); preflight blocks deploys that are not. ALWAYS ASK THE DEVELOPER whether to deploy to dev or prod before calling this tool; never guess the environment. Work always happens on a short-lived ai/feature-<changeDescription> or ai/bug-<changeDescription> branch built from changeType and changeDescription; hash-based branch names no longer exist. environment: 'dev' pushes that branch, opens a pull request into the repository's dev branch, merges it itself with no human review or approval, and the dev pipeline deploys the merged dev commit and registers <slug>-dev. environment: 'prod' keeps the reviewed flow: the tool opens a PR into main, a human merges it, main CI verifies a completed PR for that exact commit and waits at an explicit ManualValidation human-approval job before using the deployment service connection, then deploys into the prod resource group and registers <slug>. The MCP may only merge into dev; every other branch, including main, still requires a human. Both environments are created from one repository and two pipelines, so the same package can go to dev first and prod later. Use create only for a genuinely new app and update for an existing app; identity, content hash and name similarity checks prevent duplicate creates. The MCP enforces preflight and creates/reuses both pipelines in the same operation. Never stop after merely creating a branch: return the pipeline link and, for prod, the PR link. Apps must read APP_BASE_PATH (injected by the MCP as /run/<registered slug>/) instead of hardcoding the slug. Deployment regenerates Bicep using the MCP runtime included in the commit; caller Bicep/scripts/steps/targets are not accepted. Read vibeapps_app_authoring_guide first. No APP_DEPLOYMENT_SECURITY_JSON, separate template repository or external check setup is required. The YAML/runtime controls are editable in the app repository and must be preserved during review. The result includes protectedUrl, the app link on the VibeApps instance of the chosen environment.`,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        operation: { type: "string", enum: ["create", "update"], description: "Create a genuinely new app or update an existing app. Do not use create when the same or similar app already exists; this tool enforces one repo per app identity." },
        environment: { type: "string", enum: ["dev", "prod"], description: `Target environment, chosen by the developer and never guessed by the model. 'dev' opens a pull request into the dev branch, merges it automatically, then deploys into the dev resource group and registers <slug>-dev on ${vibeAppsLinks().dev} from the merged dev commit with no human review or approval. 'prod' opens a pull request into main and only deploys <slug> into the prod resource group and registers it on ${vibeAppsLinks().prod} after a human merge and an explicit ManualValidation approval.` },
        changeType: { type: "string", enum: CHANGE_TYPES, description: "Kind of change being deployed. Decides the working branch prefix: 'feature' gives ai/feature-<description>, 'bug' gives ai/bug-<description>. Defaults to feature." },
        changeDescription: { type: "string", description: "Short human-readable description of this change, e.g. 'make things better' or 'fix login redirect'. Slugified into the branch name (ai/feature-make-things-better). 3-48 characters after slugification." },
        applicationType: { type: "string", enum: ["staticwebsite"], description: "Backward-compatible shorthand. If deploymentManifest is omitted, staticwebsite creates one static website resource from the package root." },
        deploymentManifest: {
          type: "object",
          description: "AI-selected deployment manifest describing the resources required by the application. If omitted, applicationType staticwebsite is used for backward compatibility.",
          properties: {
            version: { type: "number", enum: [1], description: "Manifest schema version." },
            resources: {
              type: "array",
              minItems: 1,
              description: "Resources to provision and deploy for this application.",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", enum: ["staticwebsite", "containerapp", "worker", "postgres", "mysql", "redis", "storageaccount", "keyvault", "queue"], description: "Resource type selected by the AI. For keyvault, the MCP creates the vault and access wiring only; it never accepts, seeds, creates, or updates secret values." },
                  name: { type: "string", description: "Resource name unique within this app manifest." },
                  path: { type: "string", description: "Relative path in the uploaded package for this resource. Defaults to package root for staticwebsite." },
                  indexPath: { type: "string", description: "Static website entry file relative to path. Defaults to index.html." },
                  port: { type: "number", description: "Container listening port, for containerapp and worker resources. Defaults to 8080." },
                  maxReplicas: { type: "number", minimum: 1, maximum: 5, description: "Prod instance count. For a prod deploy ALWAYS ASK the developer first whether prod runs a single instance (1) or multiple instances, and if multiple the maximum (2-5); if there is no answer it defaults to 1. Prod keeps at least one instance running and scales out at 50 concurrent HTTP requests. Ignored for dev: dev always runs one instance that sleeps when idle. Every app must be multi-instance safe in both environments (authoring guide section 3a)." },
                  databaseName: { type: "string", description: "PostgreSQL or MySQL database name. Defaults to app." },
                  version: { type: "string", description: "Database version. postgres: major version 13-16, defaults to 16. mysql: 8.0 only, the default." },
                  sku: { type: "string", description: "Fixed approved SKU only: Standard_LRS for storage, Standard_B1ms for Postgres and MySQL, Basic for Redis." },
                  queueName: { type: "string", description: "Storage queue name. Defaults to resource name." },
                  persistence: {
                    type: "object",
                    description: "Durable storage for a containerapp/worker. Emits a VNet-injected environment plus a Premium Azure Files NFS share mounted into the container. Use for data that must survive restarts/scale (e.g. persistent application uploads; sidecars are not supported).",
                    properties: {
                      type: { type: "string", enum: ["nfs"], description: "Persistent volume type. Only 'nfs' is supported." },
                      mountPath: { type: "string", description: "Absolute path where the NFS volume is mounted in the container. Defaults to /mnt/persistent." },
                      sizeGiB: { type: "number", description: "Premium NFS share size: 100–1000 GiB. Defaults to 100." }
                    },
                    required: ["type"]
                  },
                  dependsOn: { type: "array", items: { type: "string" }, description: "Resource names that must be provisioned before this resource." }
                },
                required: ["type", "name"]
              }
            }
          },
          required: ["version", "resources"]
        },
        appId: { type: "string", description: "Optional stable VibeApps App app identity. If supplied, the tool searches existing app metadata and blocks duplicate creates for the same appId." },
        slug: { type: "string", description: "Stable human-readable app slug. Also used as Azure Repos repository name." },
        name: { type: "string", description: "Human-readable app name." },
        description: { type: "string", description: "App description." },
        ownerEmail: { type: "string", description: "Owner email." },
        ownerName: { type: "string", description: "Owner display name." },
        packageId: { type: "string", description: "Package ID returned by custom_package_create_upload_session after zip upload." },
      },
      required: ["operation", "environment", "changeDescription", "slug", "name", "ownerEmail", "ownerName", "packageId"],
    },
  },
  {
    name: "vibeapps_app_decommission",
    description: "Start the controlled removal of an app's Azure resources from DEV (prod is not supported yet). ALWAYS ASK the developer to confirm the app slug and whether to also delete data (databases, caches, storage accounts) before calling. This tool deletes nothing itself: it adds a decommission pipeline to the app's repo (a pull request into dev, merged automatically), then queues a run that first shows the plan and then waits for the approvers of a dedicated Azure DevOps Environment. Only after they approve, and only if an administrator has switched deletes on, does the pipeline delete the app's own container app, registry, vaults and network. Databases, caches and storage accounts are kept unless deleteData is true; Key Vaults are soft-deleted unless purgeVaults is true. Shared platform resources are never touched. The app's entry on VibeApps and its Azure DevOps repo are not removed. Returns the plan, the run link and whether deletes are switched on.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Slug of the app to decommission. Also its Azure Repos repository name." },
        confirmSlug: { type: "string", description: "Type the slug again to confirm. Must equal slug exactly." },
        environment: { type: "string", enum: ["dev", "prod"], description: "Environment to remove the app from, chosen by the developer. Only dev is supported; prod is rejected." },
        deleteData: { type: "boolean", description: "Also delete databases, caches and storage accounts (irreversible). Defaults to false: they are kept." },
        purgeVaults: { type: "boolean", description: "Purge the app's soft-deleted Key Vaults (irreversible, frees their names). Defaults to false." },
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
      },
      required: ["slug", "confirmSlug", "environment"],
    },
  },
];

const CUSTOM_PACKAGE_TOOLS = [
  {
    name: "custom_package_create_upload_session",
    description: "Step 1 of the zip-to-Git workflow. Create a short-lived one-time upload session for a local zip file. Returns packageId, uploadUrl, and temporary uploadToken. After calling this tool, upload the zip with HTTP PUT to uploadUrl using Authorization: Bearer <uploadToken> and Content-Type: application/zip. Then pass the same packageId to one of the custom_git_*_zip_package tools. This tool does not write to Azure Repos Git.",
    inputSchema: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "Zip file name for the package upload session. Defaults to package.zip." },
      },
    },
  },
];

const CUSTOM_GIT_TOOLS = [
  {
    name: "custom_git_clone_repository_zip",
    description: "Read-only clone helper, and the preferred way to read repository contents. Use this whenever you need a repo's code, or to read more than one file. Clones an existing Azure Repos Git repository using the caller's OBO bearer token, archives the checked-out code as a zip, stores it temporarily, and returns a downloadUrl plus temporary downloadToken. Do NOT fetch files one-by-one with repo_get_file_content; clone once with this tool instead. Does not create repos, branches, commits, pull requests, or pipelines.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Existing repository name." },
        branch: { type: "string", description: "Optional branch name to archive. Defaults to the repository default branch." },
      },
      required: ["repository"],
    },
  },
  {
    name: "custom_git_create_branch_from_zip_package",
    description: "Step 3 of the zip-to-existing-repo workflow. Use after custom_package_create_upload_session and the required HTTP PUT zip upload. Clones the existing Azure Repos Git repo with real git over HTTPS using the caller's OBO bearer token, creates a new safe feature branch from sourceBranch, extracts the uploaded zip into targetPath, commits, and pushes. Blocks protected branches. Allows adding or replacing files only on the newly created safe feature branch; use a pull request for human review. Repository writes are confined to the VibeApps project only.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Existing repository name." },
        branch: { type: "string", description: "New branch name. Must use an allowed prefix such as ai/, feature/, or users/." },
        sourceBranch: { type: "string", description: "Source branch. Defaults to main." },
        packageId: { type: "string", description: "Package ID returned by custom_package_create_upload_session after the client has uploaded the zip to uploadUrl with uploadToken." },
        targetPath: { type: "string", description: "Repository folder where package files will be copied. Use . or / for repo root. Existing files on the safe feature branch may be replaced." },
        comment: { type: "string", description: "Commit message." },
      },
      required: ["repository", "branch", "packageId", "targetPath"],
    },
  },
  {
    name: "custom_git_commit_zip_package_to_branch",
    description: "Step 3 of the zip-to-existing-branch workflow. Use after custom_package_create_upload_session and the required HTTP PUT zip upload. Clones the existing Azure Repos Git repo with real git over HTTPS using the caller's OBO bearer token, checks out an existing safe branch, extracts the uploaded zip into targetPath, commits, and pushes. Blocks protected branches. Allows adding or replacing files only on the existing safe feature branch; use a pull request for human review. Repository writes are confined to the VibeApps project only.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Existing repository name." },
        branch: { type: "string", description: "Existing safe branch name, e.g. ai/my-app." },
        packageId: { type: "string", description: "Package ID returned by custom_package_create_upload_session after the client has uploaded the zip to uploadUrl with uploadToken." },
        targetPath: { type: "string", description: "Repository folder where package files will be copied. Use . or / for repo root. Existing files on the safe feature branch may be replaced." },
        comment: { type: "string", description: "Commit message." },
      },
      required: ["repository", "branch", "packageId", "targetPath"],
    },
  },
  {
    name: "custom_git_push_zip_package_to_new_repo",
    description: "Step 3 of the zip-to-new-repo workflow. Push an already-uploaded zip package as the initial commit to an existing empty Azure Repos Git repository on a safe branch using the caller's OBO Azure DevOps token. Use only after custom_package_create_upload_session and the required HTTP PUT zip upload. The repository must already exist and have no refs. This tool does not accept raw zip bytes or uploadUrl/uploadToken; it only accepts packageId.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Existing empty repository name." },
        branch: { type: "string", description: "Branch to create. Defaults to ai/initial-upload." },
        packageId: { type: "string", description: "Package ID returned by custom_package_create_upload_session after the client has uploaded the zip to uploadUrl with uploadToken." },
        comment: { type: "string", description: "Commit message." },
      },
      required: ["repository", "packageId"],
    },
  },
  {
    name: "custom_git_open_pull_request_for_branch",
    description: "Open a pull request from a safe feature branch into any existing target branch after changes were pushed. Before creating the PR, verifies that both source and target branches already exist. Does not complete, approve, vote, or merge the PR. Repository writes are confined to the VibeApps project only.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Repository name or ID." },
        sourceBranch: { type: "string", description: "Safe source branch, e.g. ai/my-change." },
        targetBranch: { type: "string", description: "Target branch. Defaults to main. Must already exist." },
        title: { type: "string", description: "Pull request title." },
        description: { type: "string", description: "Pull request description." },
        isDraft: { type: "boolean", description: "Create as draft. Defaults to true." },
      },
      required: ["repository", "sourceBranch", "title"],
    },
  },
  {
    name: "custom_git_complete_pull_request_into_dev",
    description: `Complete (merge) an existing pull request, but only when its target branch is the dev integration branch. Any other target, including main and master, is rejected before the request is sent, so the MCP can never merge a reviewed branch. Branch policies are never bypassed. Use this to promote an ai/feature-* or ai/bug-* branch into dev so the dev pipeline deploys it without human interaction. Allowed target branches: ${AUTO_MERGE_BRANCHES.join(", ")}.`,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        repository: { type: "string", description: "Repository name or ID." },
        pullRequestId: { type: "number", description: "ID of the active pull request to complete. Its target branch must be dev." },
        mergeStrategy: { type: "string", enum: ["squash", "noFastForward", "rebase", "rebaseMerge"], description: "Merge strategy. Defaults to squash." },
        deleteSourceBranch: { type: "boolean", description: "Delete the ai/ source branch after the merge. Defaults to true." },
      },
      required: ["repository", "pullRequestId"],
    },
  },
];

const CUSTOM_GUIDE_TOOLS = [
  {
    name: "vibeapps_app_authoring_guide",
    description: `Return the versioned VibeApps App authoring guide (${APPENGINE_GUIDE_VERSION}). Read this BEFORE generating or editing an app's code, bicep, or pipelines, and before calling vibeapps_app_deploy. It encodes the rules that make an app run correctly behind VibeApps App: /run/<slug>/ base path and router basename, no SQLite or Postgres on Azure Files SMB, ingress targetPort matching, ACR registries/secrets, contains() guards in bicep, writable UPLOAD_DIR, nginx SPA fallback + /api proxy, env-driven CORS, containerUrl at registration, and SharePoint/Key Vault patterns (managed identity, KEYVAULT_URI, azure-client-id/azure-client-secret, Sites.Selected site grant). No inputs required.`,
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "vibeapps_app_preflight",
    description: "Analyze an app's source against the VibeApps App authoring rules and return findings (errors/warnings/info) with suggested fixes, each referencing a section of vibeapps_app_authoring_guide. Use it to inspect app code before publishing and to drive the changes needed for the app to run flawlessly on VibeApps App. Provide either a packageId (an uploaded zip from custom_package_create_upload_session) or an existing repository name to clone. Fix all 'error' findings before publishing.",
    inputSchema: {
      type: "object",
      properties: {
        packageId: { type: "string", description: "Package ID of an uploaded zip (from custom_package_create_upload_session) to analyze." },
        repository: { type: "string", description: "Existing Azure Repos repository name to clone and analyze. Ignored if packageId is provided." },
        branch: { type: "string", description: "Branch to analyze when using repository. Defaults to main." },
        project: { type: "string", description: "Project name. Defaults to configured AZURE_DEVOPS_PROJECT." },
        slug: { type: "string", description: "App slug, used to make base-path suggestions concrete (/run/<slug>/)." },
      },
    },
  },
];

const CUSTOM_TOOLS = [...CUSTOM_REPO_TOOLS, ...CUSTOM_WIKI_TOOLS, ...CUSTOM_BOARDS_ARTIFACTS_TOOLS, ...CUSTOM_PACKAGE_TOOLS, ...CUSTOM_APP_TOOLS, ...CUSTOM_GIT_TOOLS, ...CUSTOM_GUIDE_TOOLS];

const DEV_MINIMAL_CUSTOM_TOOL_NAMES = new Set([
  "custom_git_clone_repository_zip",
  "vibeapps_app_authoring_guide",
  "vibeapps_app_preflight",
]);

// Fail closed: only these custom tools are available to mantu-dev.
const MANTU_DEV_CUSTOM_TOOL_NAMES = new Set([
  "custom_repo_create_repository",
  "custom_wiki_create_page_only",
  "custom_package_create_upload_session",
  "custom_git_clone_repository_zip",
  "custom_git_create_branch_from_zip_package",
  "custom_git_open_pull_request_for_branch",
]);

const MINIMAL_CUSTOM_TOOL_NAMES = new Set([
  "custom_git_clone_repository_zip",
  "vibeapps_app_authoring_guide",
  "vibeapps_app_preflight",
  "custom_repo_create_repository",
  "custom_package_create_upload_session",
  "custom_git_push_zip_package_to_new_repo",
  "custom_git_create_branch_from_zip_package",
  "custom_git_commit_zip_package_to_branch",
  "custom_git_open_pull_request_for_branch",
  "custom_git_complete_pull_request_into_dev",
  "vibeapps_app_deploy",
]);

function customToolsForPolicy(policyMode) {
  if (policyMode === "readonly") return [];
  if (policyMode === "mantu-vibecoder") return CUSTOM_TOOLS;
  if (policyMode === "mantu-dev") return CUSTOM_TOOLS.filter((tool) => MANTU_DEV_CUSTOM_TOOL_NAMES.has(tool.name));
  if (policyMode === "dev-minimal") return CUSTOM_TOOLS.filter((tool) => DEV_MINIMAL_CUSTOM_TOOL_NAMES.has(tool.name));
  if (policyMode === "minimal") return CUSTOM_TOOLS.filter((tool) => MINIMAL_CUSTOM_TOOL_NAMES.has(tool.name));
  return CUSTOM_TOOLS;
}

export function customToolNames(policyMode) {
  return new Set(customToolsForPolicy(policyMode).map((tool) => tool.name));
}

export function listCustomTools(policyMode) {
  const tools = customToolsForPolicy(policyMode);
  if (policyMode !== "mantu-dev") return tools;
  const descriptions = {
    custom_repo_create_repository: "Create a new empty Azure Repos Git repository in any accessible project within the configured organization, using the caller’s permissions. No README, commits or branches are created. Create-only: never edits or deletes existing repositories.",
    custom_git_complete_pull_request_into_dev: "Complete a pull request only when it targets the dev integration branch. Any other target, including main, is rejected. Branch policies are never bypassed.",
    custom_git_create_branch_from_zip_package: "Create a new ai/ branch populated only from an uploaded ZIP package in any accessible project in the configured organization. Use an upload session and HTTP PUT first. Existing repositories branch from sourceBranch (default main); empty repositories receive their first commit on the new ai/ branch. Never updates an existing branch, even if it is created concurrently. No other file/commit writes are allowed.",
    custom_git_open_pull_request_for_branch: "Open a pull request from an existing ai/ source branch into any existing target branch in any accessible project within the configured organization. Both branches must exist. Does not approve, complete or merge the PR. Draft by default.",
  };
  return tools.map((tool) => {
    let description = descriptions[tool.name] || tool.description;
    if (["custom_git_create_branch_from_zip_package", "custom_git_commit_zip_package_to_branch"].includes(tool.name)) {
      description += " In mantu-dev, the branch must start with ai/.";
    }
    const branchField = tool.name === "custom_git_open_pull_request_for_branch" ? "sourceBranch" : "branch";
    const properties = tool.inputSchema.properties;
    return {
      ...tool,
      description,
      inputSchema: { ...tool.inputSchema, properties: {
        ...properties,
        ...(properties[branchField] && tool.name !== "custom_git_clone_repository_zip" ? {
          [branchField]: { ...properties[branchField], description: "Branch name must start with ai/, e.g. ai/my-change." },
        } : {}),
      } },
    };
  });
}

export function isCustomTool(name, policyMode) {
  return customToolNames(policyMode).has(name);
}

async function callCustomToolImpl(name, args, context) {
  args = enforceBranchToolArgs(name, args, context.policyMode);
  const client = createClient(context);
  const project = client.projectOrDefault(optionalString(args, "project"));

  if (name === "vibeapps_app_authoring_guide") {
    return textResult(appengineAuthoringGuide());
  }

  if (name === "vibeapps_app_decommission") {
    return await decommissionApp({ args, context, client, project });
  }

  if (name === "vibeapps_app_preflight") {
    const packageId = optionalString(args, "packageId");
    const repository = optionalString(args, "repository");
    const slug = optionalString(args, "slug");
    if (!packageId && !repository) throw new Error("vibeapps_app_preflight_requires_packageId_or_repository");

    const report = await withGitWorkspace(async (workspace) => {
      if (packageId) {
        const zipPath = await getPackageZipPath(packageId, context.user, PACKAGE_CONFIG);
        const extractedDir = nodePath.join(workspace, "package");
        await extractSafeZip(zipPath, extractedDir);
        return runAppenginePreflight({ rootDir: extractedDir, slug });
      }
      const branch = String(optionalString(args, "branch", "main")).replace(/^refs\/heads\//, "");
      const repoUrl = azureReposUrl({ organization: context.organization, project, repository });
      const repoPath = await gitClone({ token: context.adoToken, repoUrl, workspace });
      if (branch && branch !== "main") {
        await runGit({ cwd: repoPath, token: context.adoToken, args: ["fetch", "origin", branch] });
        await runGit({ cwd: repoPath, args: ["checkout", "-B", branch, `origin/${branch}`] });
      }
      return runAppenginePreflight({ rootDir: repoPath, slug: slug || repository });
    });
    return textResult(report);
  }

  if (name === "custom_package_create_upload_session") {
    await cleanupExpiredPackages(PACKAGE_CONFIG).catch(() => undefined);
    const session = await createUploadSession(
      {
        fileName: optionalString(args, "fileName", "package.zip"),
        owner: context.user,
      },
      PACKAGE_CONFIG,
    );
    const relativeUploadUrl = `/packages/${session.packageId}/upload`;
    const base = String(context.publicBaseUrl || "").replace(/\/$/, "");
    return textResult({
      packageId: session.packageId,
      uploadUrl: base ? `${base}${relativeUploadUrl}` : relativeUploadUrl,
      uploadToken: session.uploadToken,
      fileName: session.fileName,
      maxSizeBytes: session.maxSizeBytes,
      expiresAt: session.expiresAt,
    });
  }

  if (name === "vibeapps_app_deploy") {
    return await publishStaticWebsiteFromZipPackage({ args, context, client, project });
  }

  if (name === "custom_repo_create_repository") {
    const repoName = requiredString(args, "name");
    const result = await client.post({
      project,
      path: "_apis/git/repositories",
      body: { name: repoName },
      expected: [201],
    });
    if (context.policyMode === "mantu-dev") return textResult(result);
    const bootstrap = await gitBootstrapMainBranch({
      token: context.adoToken,
      organization: context.organization,
      project,
      repository: repoName,
      repoName,
      owner: context.user,
    });
    // Every repository gets the dev integration branch up front, so feature and bug branches
    // always have a dev target to merge into.
    const devBranch = await ensureIntegrationBranch(client, project, repoName, "dev");
    return textResult({ ...result, bootstrap, devBranch });
  }

  if (name === "custom_wiki_create_wiki") {
    const wikiName = requiredString(args, "name");
    const locked = enforceWikiTargetProject(args);
    const project = locked.project;
    const projectId = locked.projectId;
    if (!projectId) throw new Error("projectId_required");
    const wikiType = optionalString(args, "type", "projectWiki");
    if (!["projectWiki", "codeWiki"].includes(wikiType)) throw new Error("invalid_wiki_type");

    const existing = await client.get({
      project,
      path: "_apis/wiki/wikis",
      expected: [200],
    });
    if ((existing?.value || []).some((wiki) => String(wiki.name || "").toLowerCase() === wikiName.toLowerCase())) {
      throw new Error(`wiki_already_exists:${wikiName}`);
    }

    const body = {
      type: wikiType,
      name: wikiName,
      projectId,
    };

    if (wikiType === "codeWiki") {
      body.repositoryId = requiredString(args, "repositoryId");
      body.mappedPath = optionalString(args, "mappedPath", "/");
      body.version = { version: optionalString(args, "version", "main") };
    }

    const result = await client.post({
      project,
      path: "_apis/wiki/wikis",
      body,
      expected: [201],
    });
    return textResult(result);
  }

  if (name === "custom_wiki_create_page_only") {
    const wikiIdentifier = requiredString(args, "wikiIdentifier");
    const pagePath = normalizePath(requiredString(args, "path"));
    assertAiGeneratedWikiPath(pagePath);
    const content = requiredString(args, "content");

    const existing = await client.get({
      project,
      path: `_apis/wiki/wikis/${encodeURIComponent(wikiIdentifier)}/pages`,
      query: { path: pagePath },
      expected: [200, 404],
      returnResponse: true,
    });
    if (existing.status === 200) throw new Error(`wiki_page_already_exists:${pagePath}`);

    const result = await client.put({
      project,
      path: `_apis/wiki/wikis/${encodeURIComponent(wikiIdentifier)}/pages`,
      query: {
        path: pagePath,
        comment: optionalString(args, "comment", `Create ${pagePath}`),
      },
      body: { content },
      expected: [201],
    });
    return textResult(result);
  }


  if (name === "custom_work_create_area_path") {
    const node = splitNodePath(requiredString(args, "path"));
    await assertClassificationNodeDoesNotExist(client, project, "Areas", node.fullPath);

    const result = await client.post({
      project,
      path: node.parentPath
        ? `_apis/wit/classificationnodes/Areas/${node.parentPath}`
        : "_apis/wit/classificationnodes/Areas",
      body: { name: node.name },
      expected: [201],
    });
    return textResult(result);
  }

  if (name === "custom_work_create_team") {
    const teamName = requiredString(args, "name");
    const projectId = projectIdOrDefault(args, context);
    if (!projectId) throw new Error("projectId_required");

    const existingTeams = await listTeams(client, projectId);
    if (existingTeams.some((team) => String(team.name || "").toLowerCase() === teamName.toLowerCase())) {
      throw new Error(`team_already_exists:${teamName}`);
    }

    const body = { name: teamName };
    const description = optionalString(args, "description");
    if (description) body.description = description;

    const result = await client.post({
      path: `_apis/projects/${encodeURIComponent(projectId)}/teams`,
      body,
      expected: [200, 201],
    });
    return textResult(result);
  }

  if (name === "custom_artifacts_create_feed") {
    const feedName = requiredString(args, "name");
    const existingFeeds = await listFeeds(client, project);
    if (existingFeeds.some((feed) => String(feed.name || "").toLowerCase() === feedName.toLowerCase())) {
      throw new Error(`feed_already_exists:${feedName}`);
    }

    const body = {
      name: feedName,
      hideDeletedPackageVersions: typeof args.hideDeletedPackageVersions === "boolean" ? args.hideDeletedPackageVersions : true,
      upstreamEnabled: false,
      upstreamSources: [],
    };
    const description = optionalString(args, "description");
    if (description) body.description = description.slice(0, 255);

    const result = await client.post({
      base: client.feedsBaseUrl,
      project,
      path: "_apis/packaging/feeds",
      body,
      expected: [200, 201],
    });
    return textResult(result);
  }

  if (name === "custom_git_clone_repository_zip") {
    await cleanupExpiredPackages(PACKAGE_CONFIG).catch(() => undefined);
    const repository = requiredString(args, "repository");
    await getRepository(client, project, repository);
    const result = await gitCloneRepositoryToDownloadPackage({
      token: context.adoToken,
      organization: context.organization,
      project,
      repository,
      branch: optionalString(args, "branch", ""),
      owner: context.user,
      publicBaseUrl: context.publicBaseUrl,
    });
    return textResult(result);
  }

  if (name === "custom_git_create_branch_from_zip_package") {
    const repository = requiredString(args, "repository");
    await getRepository(client, project, repository);
    const result = await gitCreateBranchFromZipPackage({
      createOnly: context.policyMode === "mantu-dev",
      token: context.adoToken,
      organization: context.organization,
      project,
      repository,
      branch: requiredString(args, "branch"),
      sourceBranch: optionalString(args, "sourceBranch", "main"),
      packageId: requiredString(args, "packageId"),
      targetPath: requiredString(args, "targetPath"),
      owner: context.user,
      comment: optionalString(args, "comment", "Add package"),
    });
    return textResult(result);
  }

  if (name === "custom_git_commit_zip_package_to_branch") {
    const repository = requiredString(args, "repository");
    await getRepository(client, project, repository);
    const result = await gitCommitZipPackageToBranch({
      token: context.adoToken,
      organization: context.organization,
      project,
      repository,
      branch: requiredString(args, "branch"),
      packageId: requiredString(args, "packageId"),
      targetPath: requiredString(args, "targetPath"),
      owner: context.user,
      comment: optionalString(args, "comment", "Add package"),
    });
    return textResult(result);
  }

  if (name === "custom_git_push_zip_package_to_new_repo") {
    const repository = requiredString(args, "repository");
    await getRepository(client, project, repository);
    await assertRepositoryEmpty(client, project, repository);
    const result = await gitPushZipPackageToNewRepo({
      token: context.adoToken,
      organization: context.organization,
      project,
      repository,
      branch: optionalString(args, "branch", "ai/initial-upload"),
      packageId: requiredString(args, "packageId"),
      owner: context.user,
      comment: optionalString(args, "comment", "Initial package upload"),
    });
    return textResult(result);
  }

  if (name === "custom_git_open_pull_request_for_branch") {
    const repository = requiredString(args, "repository");
    const sourceBranch = assertSafeBranch(requiredString(args, "sourceBranch"));
    const targetBranch = optionalString(args, "targetBranch", "main").replace(/^refs\/heads\//, "");
    if (!targetBranch || targetBranch === "." || targetBranch.includes("..") || targetBranch.includes("\\")) {
      throw new Error(`invalid_target_branch:${targetBranch}`);
    }
    if (sourceBranch.toLowerCase() === targetBranch.toLowerCase()) {
      throw new Error(`pull_request_same_source_and_target:${sourceBranch}`);
    }
    const title = requiredString(args, "title");
    const description = optionalString(args, "description", "");

    await getRepository(client, project, repository);
    await assertRefBranchExists(client, project, repository, sourceBranch, "source_branch");
    await assertRefBranchExists(client, project, repository, targetBranch, "target_branch");

    const result = await client.post({
      project,
      path: `_apis/git/repositories/${encodeURIComponent(repository)}/pullrequests`,
      body: {
        sourceRefName: `refs/heads/${sourceBranch}`,
        targetRefName: `refs/heads/${targetBranch}`,
        title,
        description,
        isDraft: typeof args.isDraft === "boolean" ? args.isDraft : true,
      },
      expected: [200, 201],
    });
    return textResult(result);
  }

  if (name === "custom_git_complete_pull_request_into_dev") {
    const repository = requiredString(args, "repository");
    await getRepository(client, project, repository);
    const result = await completePullRequestIntoAutoMergeBranch(client, project, repository, args.pullRequestId, {
      mergeStrategy: optionalString(args, "mergeStrategy", "squash"),
      deleteSourceBranch: typeof args.deleteSourceBranch === "boolean" ? args.deleteSourceBranch : true,
    });
    return textResult({ ...result, allowedTargetBranches: AUTO_MERGE_BRANCHES });
  }

  throw new Error(`unknown_custom_tool:${name}`);
}


export async function callCustomTool(name, args, context) {
  if (context?.policyMode === "mantu-dev" && !isCustomTool(name, context.policyMode)) {
    throw new Error(`blocked_by_mcp_policy:not_allowlisted:${name}:mantu-dev`);
  }
  const startedAt = Date.now();
  const fields = {
    tool: name,
    project: optionalString(args, "project", context?.defaultProject || ""),
    repository: optionalString(args, "repository", optionalString(args, "name", "")),
    branch: optionalString(args, "branch", optionalString(args, "sourceBranch", "")),
    argKeys: Object.keys(args || {}).sort(),
  };

  customToolCallLog("info", "tool_start", fields);
  try {
    const result = await callCustomToolImpl(name, args, context);
    customToolCallLog("info", "tool_end", { ...fields, durationMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    customToolCallLog("error", "tool_error", {
      ...fields,
      durationMs: Date.now() - startedAt,
      error: sanitizeLogError(error),
    });
    throw error;
  }
}

export { resolveAppOwnerObjectId, keyVaultOwnerObjectId, acrPullIdentityName, ensureMainBranchReviewPolicy, appEngineConfig, appEngineGetAppInEnvironments, resourceNamePlan, legacyResourceNames, managedEnvironmentSpecs, deploymentRuntimeHash, resolveDeploymentQueue, writeDeploymentRuntime, writeDeploymentAppFiles, createPipelineIfMissing, createPullRequest, completePullRequestIntoAutoMergeBranch, ensureIntegrationBranch, queueDeploymentRun, generateBicepParameters, manifestResourceRepoPath, generateBicepMain, buildBicepDeploymentContract, normalizeDeploymentManifest, appDeploymentConfig, appDeploymentTargets, requiredDeploymentTarget, provisionPipelineName, generateDeploymentProvisionPipelineYaml, generateDeploymentRegisterPipelineYaml, mainContainsRequestedApp };
