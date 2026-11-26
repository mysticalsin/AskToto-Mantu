// Multi-organization support. The gateway always has one default organization (AZURE_DEVOPS_ORG); extra
// organizations listed in ADO_ADDITIONAL_ORGS can be targeted per call with an `organization` argument.
// Only organization-scoped tools (read tools, clone, wiki page creation, mantu-dev repo/branch/PR tools)
// work outside the default organization; project-scoped tools and VibeApps deployment stay in the default one.
// All organizations must be backed by the gateway's Entra tenant: the OBO Azure DevOps token comes from it.
// ADO_ADDITIONAL_ORGS="*" allows any organization: Azure DevOps itself then limits each call to the organizations
// the signed-in user can access, because every call runs with that user's on-behalf-of token.

export function normalizeOrg(value) {
  return String(value || "")
    .trim()
    .replace(/^https:\/\/dev\.azure\.com\//i, "")
    .replace(/^https:\/\/([a-z0-9-]+)\.visualstudio\.com\/?$/i, "$1")
    .replace(/\/$/, "")
    .toLowerCase();
}

const organizationNamePattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;

function displayOrg(value) {
  return String(value || "")
    .trim()
    .replace(/^https:\/\/dev\.azure\.com\//i, "")
    .replace(/^https:\/\/([a-z0-9-]+)\.visualstudio\.com\/?$/i, "$1")
    .replace(/\/$/, "");
}

// Returns { defaultOrganization, organizations: Map<normalized, display>, multi, any }.
export function organizationConfig({ defaultOrg, allowedOrg = "", additionalOrgs = "" }) {
  const defaultOrganization = displayOrg(defaultOrg);
  if (!defaultOrganization) throw new Error("Set AZURE_DEVOPS_ORG or AZURE_DEVOPS_ORG_URL");
  const organizations = new Map([[normalizeOrg(allowedOrg || defaultOrganization), defaultOrganization]]);
  const entries = String(additionalOrgs || "").split(",").map((value) => value.trim()).filter(Boolean);
  const any = entries.includes("*");
  for (const raw of entries.filter((value) => value !== "*")) {
    const name = displayOrg(raw);
    if (!organizationNamePattern.test(name)) throw new Error(`Invalid organization in ADO_ADDITIONAL_ORGS: '${raw}'`);
    if (!organizations.has(normalizeOrg(name))) organizations.set(normalizeOrg(name), name);
  }
  return { defaultOrganization, organizations, multi: any || organizations.size > 1, any };
}

// Picks the call's organization from a top-level `organization` argument (multi-organization only) and
// removes that argument, so tools never receive it. Returns the target and whether it is the default.
export function resolveTargetOrganization(args, config) {
  const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  if (!config.multi || !Object.prototype.hasOwnProperty.call(input, "organization")) {
    return { organization: config.defaultOrganization, isDefault: true, args: input };
  }
  const { organization: requested, ...rest } = input;
  if (requested === undefined || requested === null || requested === "") {
    return { organization: config.defaultOrganization, isDefault: true, args: rest };
  }
  if (typeof requested !== "string") throw new Error("blocked_by_ado_scope: organization must be a string");
  let organization = config.organizations.get(normalizeOrg(requested));
  if (!organization && config.any) {
    const name = displayOrg(requested);
    if (organizationNamePattern.test(name)) organization = name;
  }
  if (!organization) throw new Error(`blocked_by_ado_scope: organization '${requested}' is not allowed`);
  return { organization, isDefault: organization === config.defaultOrganization, args: rest };
}

export function assertToolAllowedInOrganization(toolName, target, orgScopedTools, config) {
  if (target.isDefault || orgScopedTools.has(toolName)) return;
  throw new Error(`blocked_by_ado_scope: '${toolName}' is only available in organization '${config.defaultOrganization}'`);
}

// Advertises the optional `organization` argument on tools that can run in every configured organization.
export function withOrganizationParameter(tools, orgScopedTools, config) {
  if (!config.multi) return tools;
  const names = [...config.organizations.values()];
  return tools.map((tool) => {
    if (!orgScopedTools.has(tool.name)) return tool;
    const schema = tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object" };
    if (schema.properties?.organization) return tool;
    return {
      ...tool,
      inputSchema: {
        ...schema,
        type: schema.type || "object",
        properties: {
          ...(schema.properties || {}),
          organization: config.any
            ? {
              type: "string",
              description: `Azure DevOps organization name (any organization you can access). Optional; defaults to '${config.defaultOrganization}'.`,
            }
            : {
              type: "string",
              enum: names,
              description: `Azure DevOps organization. Optional; defaults to '${config.defaultOrganization}'.`,
            },
        },
      },
    };
  });
}
