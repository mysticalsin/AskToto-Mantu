import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { ManagedIdentityCredential } from "@azure/identity";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import express from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { assertOfficialToolAllowed, enforceBranchToolArgs, filterOfficialTools, orgScopedToolNames, POLICY_MODES } from "./policy.mjs";
import { assertToolAllowedInOrganization, organizationConfig, resolveTargetOrganization, withOrganizationParameter } from "./org-scope.mjs";
import { callCustomTool, isCustomTool, listCustomTools } from "./custom-tools.mjs";
import { environmentApplicationEngineUrl } from "./deployment-environments.mjs";
import { assertPackageOwner, cleanupExpiredPackages, completeUploadPackage, getDownloadPackage, packageStoreConfigFromEnv } from "./package-store.mjs";

// Single source of truth for the gateway version: the package manifest. Bump it there and the
// MCP server identity plus the /version endpoint follow automatically.
const APP_VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
// Commit SHA of the deployed build, injected by the pipeline (az containerapp update --set-env-vars GIT_SHA=...).
const GIT_SHA = process.env.GIT_SHA || "unknown";
const PORT = Number(process.env.PORT || 8070);
const MCP_PATH = process.env.MCP_PATH || "/mcp";
const TENANT_ID = requiredEnv("AZURE_TENANT_ID");
const CLIENT_ID = requiredEnv("AZURE_CLIENT_ID");
const MANAGED_IDENTITY_CLIENT_ID = requiredEnv("AZURE_MANAGED_IDENTITY_CLIENT_ID");
const TOKEN_EXCHANGE_AUDIENCE = process.env.AZURE_TOKEN_EXCHANGE_AUDIENCE || "api://AzureADTokenExchange";
const REQUIRED_SCOPE = process.env.REQUIRED_SCOPE || "Mcp.Tools.ReadWrite";
const LOGIN_ENDPOINT = (process.env.AZURE_LOGIN_ENDPOINT || "https://login.microsoftonline.com/").replace(/\/$/, "");
const ADO_ORG = (process.env.AZURE_DEVOPS_ORG || process.env.AZURE_DEVOPS_ORG_URL || "").replace(/^https:\/\/dev\.azure\.com\//i, "").replace(/\/$/, "");
const ADO_SCOPE = process.env.ADO_OBO_SCOPE || "499b84ac-1321-427f-aa17-267ca6975798/.default";
const TOOL_DOMAINS = (process.env.ADO_MCP_DOMAINS || "").split(",").map((v) => v.trim()).filter(Boolean);
const ADO_PROJECT = process.env.ADO_MCP_PROJECT || process.env.AZURE_DEVOPS_PROJECT || "";
const ADO_PROJECT_ID = process.env.ADO_MCP_PROJECT_ID || process.env.AZURE_DEVOPS_PROJECT_ID || "";
const ADO_TEAM = process.env.ADO_MCP_TEAM || process.env.AZURE_DEVOPS_TEAM || "";
const ADO_ALLOWED_ORG = normalizeOrg(process.env.ADO_ALLOWED_ORG || ADO_ORG);
// Extra organizations (comma-separated) callers can target with an `organization` argument; see org-scope.mjs.
const ORG_CONFIG = organizationConfig({ defaultOrg: ADO_ORG, allowedOrg: ADO_ALLOWED_ORG, additionalOrgs: process.env.ADO_ADDITIONAL_ORGS || "" });
const ENFORCE_ADO_SCOPE = (process.env.ENFORCE_ADO_SCOPE || "true").toLowerCase() !== "false";
const MCP_POLICY_MODE = (process.env.MCP_POLICY_MODE || "safe").toLowerCase();
const PACKAGE_CONFIG = packageStoreConfigFromEnv();
let lastPackageCleanupAt = 0;

if (!ADO_ORG) throw new Error("Set AZURE_DEVOPS_ORG or AZURE_DEVOPS_ORG_URL");
if (!POLICY_MODES.has(MCP_POLICY_MODE)) {
  throw new Error(`Invalid MCP_POLICY_MODE '${MCP_POLICY_MODE}'. Expected one of: ${[...POLICY_MODES].join(", ")}`);
}

// Org-scoped reads and explicitly allowed creation tools are defined by the active policy.
const ORG_SCOPED_TOOLS = orgScopedToolNames(MCP_POLICY_MODE);

const requestContext = new AsyncLocalStorage();
const miCredential = new ManagedIdentityCredential(MANAGED_IDENTITY_CLIENT_ID);
const jwks = createRemoteJWKSet(new URL(`${LOGIN_ENDPOINT}/${TENANT_ID}/discovery/v2.0/keys`));
const issuer = `${LOGIN_ENDPOINT}/${TENANT_ID}/v2.0`;
const audiences = [CLIENT_ID, `api://${CLIENT_ID}`];
let cachedToolsPromise;
const APP_DIAGNOSTICS_VERSION = "diagnostics-20260610-1726";

function sanitizeServerLogError(error) {
  return String(error?.message || error || "unknown_error")
    .replace(/bearer\s+[^\s"']+/gi, "bearer <redacted>")
    .replace(/upt_[A-Za-z0-9._-]+/g, "upt_<redacted>")
    .replace(/pkg_[A-Za-z0-9._-]+/g, "pkg_<redacted>");
}

function mcpToolCallLog(level, event, fields = {}) {
  console.log(JSON.stringify({
    level,
    component: "mcp-tool-call",
    event,
    timestamp: new Date().toISOString(),
    ...fields,
  }));
}

function serverDiagLog(level, event, fields = {}) {
  console.log(JSON.stringify({
    level,
    component: "server-diagnostics",
    event,
    timestamp: new Date().toISOString(),
    version: APP_DIAGNOSTICS_VERSION,
    ...fields,
  }));
}

function summarizeMcpBody(body) {
  const item = Array.isArray(body) ? body[0] : body;
  if (!item || typeof item !== "object") {
    return { bodyType: typeof body, isArray: Array.isArray(body) };
  }
  return {
    jsonrpc: item.jsonrpc,
    id: item.id ?? "",
    method: item.method || "",
    toolName: item.params?.name || "",
    paramKeys: item.params && typeof item.params === "object" ? Object.keys(item.params).sort() : [],
    argumentKeys: item.params?.arguments && typeof item.params.arguments === "object" ? Object.keys(item.params.arguments).sort() : [],
  };
}

process.on("uncaughtException", (error) => {
  serverDiagLog("fatal", "uncaught_exception", { error: sanitizeServerLogError(error), stack: String(error?.stack || "").slice(0, 4000) });
});

process.on("unhandledRejection", (reason) => {
  serverDiagLog("fatal", "unhandled_rejection", { error: sanitizeServerLogError(reason), stack: String(reason?.stack || "").slice(0, 4000) });
});

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function normalizeOrg(value) {
  return String(value || "")
    .replace(/^https:\/\/dev\.azure\.com\//i, "")
    .replace(/^https:\/\/[a-z0-9-]+\.visualstudio\.com\/?/i, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

function normalizeValue(value) {
  return String(value || "").trim().toLowerCase();
}

function userFromClaims(claims) {
  return {
    objectId: String(claims?.oid || claims?.sub || "").trim(),
    email: String(claims?.preferred_username || claims?.upn || claims?.email || "").trim(),
    displayName: String(claims?.name || "").trim(),
  };
}

async function cleanupPackagesIfDue({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastPackageCleanupAt < 5 * 60 * 1000) return { skipped: true };
  lastPackageCleanupAt = now;
  return cleanupExpiredPackages(PACKAGE_CONFIG);
}

function collectNamedValues(input, names, values = []) {
  if (Array.isArray(input)) {
    for (const item of input) collectNamedValues(item, names, values);
    return values;
  }
  if (!input || typeof input !== "object") return values;

  for (const [key, value] of Object.entries(input)) {
    if (names.has(key.toLowerCase()) && typeof value === "string" && value.trim()) {
      values.push(value);
    }
    collectNamedValues(value, names, values);
  }
  return values;
}

function assertAdoScope(toolName, args, target = null) {
  if (!ENFORCE_ADO_SCOPE) return;

  // Organization names inside arguments must match the call's target organization.
  const orgValues = collectNamedValues(args, new Set(["org", "organization", "organizationname", "orgname", "account"]));
  for (const value of orgValues) {
    if (normalizeOrg(value) !== (target && !target.isDefault ? normalizeOrg(target.organization) : ADO_ALLOWED_ORG)) {
      throw new Error(`blocked_by_ado_scope: organization '${value}' is not allowed`);
    }
  }

  if ((ADO_PROJECT || ADO_PROJECT_ID) && !ORG_SCOPED_TOOLS.has(toolName)) {
    const projectValues = collectNamedValues(args, new Set(["project", "projectname"]));
    for (const value of projectValues) {
      if (normalizeValue(value) !== normalizeValue(ADO_PROJECT)) {
        throw new Error(`blocked_by_ado_scope: project '${value}' is not allowed`);
      }
    }

    const projectIdValues = collectNamedValues(args, new Set(["projectid"]));
    for (const value of projectIdValues) {
      if (!ADO_PROJECT_ID || normalizeValue(value) !== normalizeValue(ADO_PROJECT_ID)) {
        throw new Error(`blocked_by_ado_scope: project id '${value}' is not allowed`);
      }
    }

    if (/project.*(create|delete|update|rename)|(?:create|delete|update|rename).*project/i.test(toolName)) {
      throw new Error("blocked_by_ado_scope: project management tools are disabled when a project restriction is configured");
    }
  }
}

function adoArgs(organization = ADO_ORG) {
  const args = [organization, "--authentication", "envvar"];
  for (const domain of TOOL_DOMAINS) args.push("-d", domain);
  return args;
}

async function validateBearer(authHeader) {
  if (!authHeader?.toLowerCase().startsWith("bearer ")) {
    const error = new Error("missing_bearer_token");
    error.status = 401;
    throw error;
  }

  const rawToken = authHeader.slice(7).trim();
  const { payload } = await jwtVerify(rawToken, jwks, {
    issuer,
    audience: audiences,
  });

  const scopes = String(payload.scp || "").split(/\s+/).filter(Boolean);
  if (!scopes.includes(REQUIRED_SCOPE)) {
    const error = new Error(`missing_required_scope:${REQUIRED_SCOPE}`);
    error.status = 403;
    throw error;
  }

  return { rawToken, claims: payload };
}

async function acquireClientAssertion() {
  const result = await miCredential.getToken(TOKEN_EXCHANGE_AUDIENCE);
  if (!result?.token) throw new Error("failed_managed_identity_assertion");
  return result.token;
}

async function acquireAdoTokenOnBehalfOf(userAssertion) {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_assertion: await acquireClientAssertion(),
    client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    requested_token_use: "on_behalf_of",
    assertion: userAssertion,
    scope: ADO_SCOPE,
  });

  const response = await fetch(`${LOGIN_ENDPOINT}/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(`obo_failed:${response.status}:${JSON.stringify(data).slice(0, 1000)}`);
  }
  return data.access_token;
}

async function withAdoClient(adoToken, fn, organization = ADO_ORG) {
  // Default project/team hints belong to the default organization only.
  const isDefault = organization === ADO_ORG;
  const transport = new StdioClientTransport({
    command: "mcp-server-azuredevops",
    args: adoArgs(organization),
    env: {
      ...process.env,
      ado_mcp_project: isDefault ? ADO_PROJECT : "",
      ado_mcp_project_id: isDefault ? ADO_PROJECT_ID : "",
      ado_mcp_team: isDefault ? ADO_TEAM : "",
      ADO_MCP_AUTH_TOKEN: adoToken,
    },
  });
  const client = new Client({ name: "ado-mcp-obo-gateway", version: APP_VERSION });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function listUpstreamTools() {
  if (!cachedToolsPromise) {
    cachedToolsPromise = withAdoClient("tool-list-placeholder", async (client) => {
      const result = await client.listTools();
      return result.tools || [];
    });
  }
  return cachedToolsPromise;
}

function vibeAppsUrl(environment) {
  try { return environmentApplicationEngineUrl(environment); }
  catch { return environment === "dev" ? "https://dev.vibeapps.mantu.com" : "https://vibeapps.mantu.com"; }
}

function buildServerInstructions() {
  const org = ORG_CONFIG.any
    ? "any organization the signed-in user can access"
    : ORG_CONFIG.multi ? [...ORG_CONFIG.organizations.values()].join("', '") : (ADO_ALLOWED_ORG || ADO_ORG);
  const orgNote = ORG_CONFIG.multi
    ? `Organizations: ${ORG_CONFIG.any ? org : `'${org}'`}. Default '${ORG_CONFIG.defaultOrganization}'; pass the optional \`organization\` argument to target another one. Only organization-wide tools (those advertising \`organization\`) work outside the default organization; project-scoped tools and VibeApps deployment stay in '${ORG_CONFIG.defaultOrganization}'.`
    : "";
  const project = ADO_PROJECT || "(configured project)";
  if (MCP_POLICY_MODE === "mantu-vibecoder") {
    return [
      `Azure DevOps MCP OBO Gateway. Policy mode: ${MCP_POLICY_MODE}. All calls run on behalf of the authenticated user and are restricted to organization '${org}'.`,
      "Exposes official repository, pipeline, project and wiki read tools, plus all custom tools, including VibeApps deployment, authoring guide, and preflight.",
      "Official reads and custom_git_clone_repository_zip are organization-wide. custom_wiki_create_page_only can create new pages organization-wide, only under /AI-Generated.",
      `Other custom tools, including repository writes and deployment pipeline creation, remain confined to configured project '${project}' when scope enforcement is enabled.`,
      "Read vibeapps_app_authoring_guide and run vibeapps_app_preflight before vibeapps_app_deploy. Repository package writes use safe feature branches and pull requests.",
      `vibeapps_app_deploy has two environments; always ask the developer which one. dev: own resource group, registers <slug>-dev on ${vibeAppsUrl("dev")}, MCP merges into the dev branch with no human approval. prod: own resource group, registers <slug> on ${vibeAppsUrl("prod")}, deploys only from main after human merge and ManualValidation approval.`,
      "Official pipeline create/run/update tools are not exposed; VibeApps deployment uses the custom deployment workflow. Tool availability and scope are enforced server-side.",
      ...(orgNote ? [orgNote] : []),
    ].join("\n");
  }
  if (MCP_POLICY_MODE !== "mantu-dev") {
    return `Azure DevOps MCP OBO Gateway. Policy mode: ${MCP_POLICY_MODE}. All calls are executed on-behalf-of the authenticated user and are restricted to organization '${org}'. Tool availability and scope are enforced server-side; blocked calls fail.${orgNote ? ` ${orgNote}` : ""}`;
  }
  return [
    "# Azure DevOps MCP - access & limitations (policy: mantu-dev)",
    "",
    "All calls run on-behalf-of the authenticated user. Scope is enforced server-side; you cannot bypass these limits and out-of-scope calls fail.",
    ORG_CONFIG.multi ? orgNote : `Organization: only '${org}'. Any tool call referencing another organization is rejected.`,
    "",
    "## Read access - organization-wide",
    "Every read/list/get tool works across ALL projects in the org (the project argument is optional and any project is allowed):",
    "- Repos & pull requests: list repos, branches, directories, file contents, commits, pull requests, PR threads and comments.",
    "- Repo cloning: custom_git_clone_repository_zip (preferred for reading a repo or multiple files at once).",
    "- Pipelines/builds: definitions, revisions, builds, logs, runs, statuses, artifacts (read only).",
    "- Boards & work items: read backlogs, iterations, capacities, team settings, items, comments, revisions, types, queries and attachments. No board or work-item mutations.",
    "- Wikis: get/list wikis, pages and page content.",
    "- Projects: core_list_projects.",
    "To read many files, clone once with custom_git_clone_repository_zip; use repo_get_file_content only for a single known file.",
    "",
    "## Write access - limited",
    "- Wiki pages: custom_wiki_create_page_only can CREATE (never edit) a page in ANY project's wiki org-wide, but ONLY under the path /AI-Generated. Any other path is rejected. Fails if the page already exists.",
    "- Repository creation: custom_repo_create_repository creates empty repositories (no README, commits or branches) in any accessible project in the organization, subject to the caller’s permissions.",
    "- ZIP branch creation: custom_git_create_branch_from_zip_package creates new ai/ branches populated from uploaded ZIPs in any accessible project. Empty repositories receive their first commit only on the new ai/ branch. Existing branches are never updated.",
    "- Pull requests: custom_git_open_pull_request_for_branch opens PRs organization-wide, only from ai/ source branches into existing target branches. No approval or merge.",
    "- Upload helper: custom_package_create_upload_session stages ZIP uploads; it does not write to Git.",
    "- No other file/commit writes, updates to existing branches, or branch creation without a ZIP are allowed.",
    "  Writes only land on ai/ branches (use ai/feature-<short description> for features and ai/bug-<short description> for fixes); protected branches such as main and dev are blocked. Changes reach main only via a pull request a human reviews and merges.",
    "",
    "## Not available",
    "- No pipeline create/run or build-stage updates.",
    "- No work-item creation or edits.",
    "- No wiki page editing and no creating whole wikis.",
    "- No VibeApps app publishing/deploy or preflight.",
    "- No direct file writes/edits or commits to existing branches. Only create a new ai/ branch from a ZIP and open a pull request.",
  ].join("\n");
}

function createMcpServer() {
  const server = new Server(
    { name: "Azure DevOps MCP OBO Gateway", version: APP_VERSION },
    { capabilities: { tools: {} }, instructions: buildServerInstructions() },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: withOrganizationParameter([
      ...filterOfficialTools(await listUpstreamTools(), MCP_POLICY_MODE),
      ...listCustomTools(MCP_POLICY_MODE),
    ], ORG_SCOPED_TOOLS, ORG_CONFIG),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const startedAt = Date.now();
    const context = requestContext.getStore();
    const toolName = request.params.name;
    let args = request.params.arguments || {};
    const logFields = {
      tool: toolName,
      policyMode: MCP_POLICY_MODE,
      argKeys: Object.keys(args || {}).sort(),
      project: typeof args.project === "string" ? args.project : ADO_PROJECT,
      repository: typeof args.repository === "string" ? args.repository : "",
    };

    mcpToolCallLog("info", "call_start", logFields);
    try {
      if (!context?.rawToken) throw new Error("missing_authenticated_context");

      const target = resolveTargetOrganization(args, ORG_CONFIG);
      args = target.args;
      assertToolAllowedInOrganization(toolName, target, ORG_SCOPED_TOOLS, ORG_CONFIG);
      logFields.organization = target.organization;
      args = enforceBranchToolArgs(toolName, args, MCP_POLICY_MODE);
      assertAdoScope(toolName, args, target);
      mcpToolCallLog("info", "scope_ok", { ...logFields, durationMs: Date.now() - startedAt });

      const adoToken = await acquireAdoTokenOnBehalfOf(context.rawToken);
      mcpToolCallLog("info", "obo_ok", { ...logFields, durationMs: Date.now() - startedAt });

      let result;
      if (isCustomTool(toolName, MCP_POLICY_MODE)) {
        mcpToolCallLog("info", "dispatch_custom", { ...logFields, durationMs: Date.now() - startedAt });
        result = await callCustomTool(toolName, args, {
          adoToken,
          policyMode: MCP_POLICY_MODE,
          organization: target.organization,
          defaultProject: target.isDefault ? ADO_PROJECT : "",
          defaultProjectId: target.isDefault ? ADO_PROJECT_ID : "",
          user: userFromClaims(context.claims),
          publicBaseUrl: process.env.MCP_PUBLIC_BASE_URL || context.requestBaseUrl || "",
        });
      } else {
        assertOfficialToolAllowed(toolName, MCP_POLICY_MODE);
        mcpToolCallLog("info", "dispatch_official", { ...logFields, durationMs: Date.now() - startedAt });
        result = await withAdoClient(adoToken, async (client) => {
          return await client.callTool({
            name: toolName,
            arguments: args,
          });
        }, target.organization);
      }

      mcpToolCallLog("info", "call_end", { ...logFields, durationMs: Date.now() - startedAt });
      return result;
    } catch (error) {
      mcpToolCallLog("error", "call_error", {
        ...logFields,
        durationMs: Date.now() - startedAt,
        error: sanitizeServerLogError(error),
      });
      throw error;
    }
  });

  return server;
}

const app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "10mb" }));

app.use((req, res, next) => {
  const startedAt = Date.now();
  const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const path = req.path || req.url || "";
  if (path === MCP_PATH || path.startsWith("/packages/")) {
    serverDiagLog("info", "http_request_start", { requestId, method: req.method, path });
    res.on("finish", () => {
      serverDiagLog("info", "http_request_end", { requestId, method: req.method, path, statusCode: res.statusCode, durationMs: Date.now() - startedAt });
    });
  }
  next();
});

app.get("/healthz", (_req, res) => res.type("text/plain").send("ok"));

// Unauthenticated build fingerprint so a deployment can be proven live, not just "healthy".
app.get("/version", (_req, res) => res.json({ name: "ado-mcp-obo-gateway", version: APP_VERSION, gitSha: GIT_SHA }));

app.post("/packages/cleanup", async (req, res) => {
  try {
    await validateBearer(req.get("authorization"));
    const result = await cleanupPackagesIfDue({ force: true });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "server_error" });
  }
});

app.get("/packages/:packageId", async (req, res) => {
  try {
    const verified = await validateBearer(req.get("authorization"));
    const metadata = await assertPackageOwner(req.params.packageId, userFromClaims(verified.claims), PACKAGE_CONFIG);
    res.json({
      packageId: metadata.packageId,
      fileName: metadata.fileName,
      sha256: metadata.sha256,
      sizeBytes: metadata.sizeBytes,
      expiresAt: metadata.expiresAt,
      uploadedAt: metadata.uploadedAt,
      usedAt: metadata.usedAt,
      uploadedByEmail: metadata.uploadedByEmail,
    });
  } catch (error) {
    const message = error.message || "server_error";
    const status = message.includes("owner_mismatch") ? 403 : message.includes("expired") ? 410 : message.includes("invalid_package_id") ? 400 : error.status || 500;
    res.status(status).json({ error: message });
  }
});

app.get("/packages/:packageId/download", async (req, res) => {
  try {
    const auth = String(req.get("authorization") || "");
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({ error: "download_token_required" });
      return;
    }

    await cleanupPackagesIfDue().catch(() => undefined);
    const { metadata, zipPath } = await getDownloadPackage(
      {
        packageId: req.params.packageId,
        downloadToken: match[1],
      },
      PACKAGE_CONFIG,
    );

    res.download(zipPath, metadata.fileName || "repository.zip");
  } catch (error) {
    const message = error.message || "server_error";
    const status = message.includes("invalid_download_token") ? 401 : message.includes("not_downloadable") ? 403 : message.includes("expired") ? 410 : message.includes("invalid_package_id") ? 400 : error.status || 500;
    res.status(status).json({ error: message });
  }
});

app.put(
  "/packages/:packageId/upload",
  express.raw({
    type: ["application/zip", "application/x-zip-compressed", "application/octet-stream"],
    limit: `${Math.ceil(PACKAGE_CONFIG.maxSizeBytes / (1024 * 1024))}mb`,
  }),
  async (req, res) => {
    const startedAt = Date.now();
    serverDiagLog("info", "package_upload_start", { packageId: req.params.packageId, contentLength: req.get("content-length") || "" });
    try {
      const auth = String(req.get("authorization") || "");
      const match = auth.match(/^Bearer\s+(.+)$/i);
      if (!match) {
        res.status(401).json({ error: "upload_token_required" });
        return;
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: "zip_body_required" });
        return;
      }

      await cleanupPackagesIfDue().catch(() => undefined);
      const metadata = await completeUploadPackage(
        {
          packageId: req.params.packageId,
          uploadToken: match[1],
          buffer: req.body,
        },
        PACKAGE_CONFIG,
      );

      serverDiagLog("info", "package_upload_end", { packageId: metadata.packageId, sizeBytes: metadata.sizeBytes, durationMs: Date.now() - startedAt });
      res.json({
        packageId: metadata.packageId,
        fileName: metadata.fileName,
        sha256: metadata.sha256,
        sizeBytes: metadata.sizeBytes,
        expiresAt: metadata.expiresAt,
        uploadedAt: metadata.uploadedAt,
      });
    } catch (error) {
      const message = error.message || "server_error";
      const status = message.includes("too_large") ? 413 : message.includes("invalid_upload_token") ? 401 : 500;
      serverDiagLog("error", "package_upload_error", { packageId: req.params.packageId, statusCode: status, durationMs: Date.now() - startedAt, error: sanitizeServerLogError(error) });
      res.status(status).json({ error: message });
    }
  },
);

app.get("/.well-known/oauth-protected-resource", (req, res) => {
  const base = `${req.protocol}://${req.get("host")}`;
  res.json({
    resource: base,
    authorization_servers: [`${LOGIN_ENDPOINT}/${TENANT_ID}/v2.0`],
    // offline_access is what makes Entra return a refresh token, so clients renew silently instead
    // of restarting the interactive authorization flow whenever the access token expires.
    scopes_supported: [`api://${CLIENT_ID}/${REQUIRED_SCOPE}`, "offline_access", "openid", "profile"],
    bearer_methods_supported: ["header"],
    resource_documentation: "https://github.com/microsoft/azure-devops-mcp",
  });
});

app.all(MCP_PATH, async (req, res) => {
  try {
    const verified = await validateBearer(req.get("authorization"));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = createMcpServer();
    res.on("close", () => transport.close());
    await server.connect(transport);
    serverDiagLog("info", "mcp_boundary_before_handle", {
      method: req.method,
      path: req.path || req.url || "",
      ...summarizeMcpBody(req.body),
    });
    const requestBaseUrl = `${req.protocol}://${req.get("host")}`;
    await requestContext.run({ ...verified, requestBaseUrl }, async () => {
      await transport.handleRequest(req, res, req.body);
    });
    serverDiagLog("info", "mcp_boundary_after_handle", {
      method: req.method,
      path: req.path || req.url || "",
      ...summarizeMcpBody(req.body),
    });
  } catch (error) {
    const status = error.status || 500;
    if (!res.headersSent) {
      res.status(status).json({ error: error.message || "server_error" });
    }
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  await listUpstreamTools().catch((error) => {
    console.error("Failed to pre-load Azure DevOps MCP tools", error);
  });
  serverDiagLog("info", "startup", { port: PORT, mcpPath: MCP_PATH, policyMode: MCP_POLICY_MODE, project: ADO_PROJECT, projectIdConfigured: Boolean(ADO_PROJECT_ID), packageStorageMode: PACKAGE_CONFIG.mode });
  console.log(`Azure DevOps MCP OBO gateway listening on :${PORT}${MCP_PATH}`);
});
