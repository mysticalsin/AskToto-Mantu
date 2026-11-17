// dev is the integration branch every app deploys from. Like main it is never written directly:
// the MCP pushes an ai/feature-* or ai/bug-* branch and merges it through a pull request.
const DEFAULT_PROTECTED_BRANCHES = ["main", "master", "dev"];
// Development branches are ai/feature-<description> or ai/bug-<description>; the app deploy flow
// generates exactly those. The broader ai/ prefix stays allowed for non-development uploads.
const DEFAULT_ALLOWED_BRANCH_PREFIXES = ["ai/", "feature/", "users/"];
function parseCsv(value, fallback) {
  const parsed = String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return parsed.length ? parsed : fallback;
}

export function gitPolicyFromEnv(env = process.env) {
  return {
    protectedBranches: parseCsv(env.GIT_PROTECTED_BRANCHES, DEFAULT_PROTECTED_BRANCHES),
    allowedBranchPrefixes: parseCsv(env.GIT_ALLOWED_BRANCH_PREFIXES, DEFAULT_ALLOWED_BRANCH_PREFIXES),
  };
}

export function normalizeBranchName(branch) {
  const value = String(branch || "").trim();
  if (!value) throw new Error("branch_required");
  return value.replace(/^refs\/heads\//, "");
}

export function assertSafeBranch(branch, policy = gitPolicyFromEnv()) {
  const normalized = normalizeBranchName(branch);
  if (normalized.includes("..") || normalized.startsWith("/") || normalized.endsWith("/") || normalized.includes("//")) {
    throw new Error(`unsafe_branch_name:${branch}`);
  }

  if (policy.protectedBranches.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
    throw new Error(`protected_branch_blocked:${normalized}`);
  }

  if (!policy.allowedBranchPrefixes.some((prefix) => normalized.startsWith(prefix))) {
    throw new Error(`branch_prefix_not_allowed:${normalized}`);
  }

  return normalized;
}

export function gitPolicySummary(policy = gitPolicyFromEnv()) {
  return {
    protectedBranches: policy.protectedBranches,
    allowedBranchPrefixes: policy.allowedBranchPrefixes,
  };
}
