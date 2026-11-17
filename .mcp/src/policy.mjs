import { assertSafeBranch, gitPolicyFromEnv } from "./git-policy.mjs";

const READONLY_OFFICIAL_TOOLS = new Set([
  "core_list_projects",
  "core_list_project_teams",
  "core_get_identity_ids",

  "work_list_team_iterations",
  "work_list_iterations",
  "work_get_team_capacity",
  "work_get_iteration_capacities",
  "work_get_team_settings",

  "pipelines_get_build_definitions",
  "pipelines_get_build_definition_revisions",
  "pipelines_get_builds",
  "pipelines_get_build_log",
  "pipelines_get_build_log_by_id",
  "pipelines_get_build_changes",
  "pipelines_get_run",
  "pipelines_list_runs",
  "pipelines_get_build_status",
  "pipelines_list_artifacts",
  "pipelines_download_artifact",

  "repo_list_repos_by_project",
  "repo_list_pull_requests_by_repo_or_project",
  "repo_list_pull_request_threads",
  "repo_list_pull_request_thread_comments",
  "repo_list_branches_by_repo",
  "repo_list_my_branches_by_repo",
  "repo_get_repo_by_name_or_id",
  "repo_get_branch_by_name",
  "repo_get_pull_request_by_id",
  "repo_get_pull_request_changes",
  "repo_search_commits",
  "repo_list_pull_requests_by_commits",
  "repo_list_directory",
  "repo_get_file_content",

  "wit_list_backlogs",
  "wit_list_backlog_work_items",
  "wit_my_work_items",
  "wit_get_work_items_batch_by_ids",
  "wit_get_work_item",
  "wit_list_work_item_comments",
  "wit_list_work_item_revisions",
  "wit_get_work_items_for_iteration",
  "wit_get_work_item_type",
  "wit_get_query",
  "wit_get_query_results_by_id",
  "wit_query_by_wiql",
  "wit_get_work_item_attachment",

  "wiki_get_wiki",
  "wiki_list_wikis",
  "wiki_list_pages",
  "wiki_get_page",
  "wiki_get_page_content",
]);

const MINIMAL_OFFICIAL_TOOLS = new Set([
  "core_list_projects",
  "repo_list_repos_by_project",
  "repo_get_repo_by_name_or_id",
  "repo_list_branches_by_repo",
  "repo_get_branch_by_name",
  "pipelines_create_pipeline",
  "pipelines_get_build_changes",
  "pipelines_get_build_definition_revisions",
  "pipelines_get_build_definitions",
  "pipelines_get_build_log",
  "pipelines_get_build_log_by_id",
  "pipelines_get_build_status",
  "pipelines_get_builds",
  "pipelines_get_run",
  "pipelines_list_artifacts",
  "pipelines_list_runs",
  "pipelines_run_pipeline",
  "pipelines_update_build_stage",
]);

// Shared mantu profile reads (no official mutations).
const MANTU_COMMON_OFFICIAL_TOOLS = new Set([
  "pipelines_get_build_changes",
  "pipelines_get_build_definition_revisions",
  "pipelines_get_build_definitions",
  "pipelines_get_build_log",
  "pipelines_get_build_log_by_id",
  "pipelines_get_build_status",
  "pipelines_get_builds",
  "pipelines_get_run",
  "pipelines_list_artifacts",
  "pipelines_list_runs",

  "wiki_get_wiki",
  "wiki_list_wikis",
  "wiki_list_pages",
  "wiki_get_page",
  "wiki_get_page_content",

  "core_list_projects",
  "repo_list_repos_by_project",
  "repo_get_repo_by_name_or_id",
  "repo_list_branches_by_repo",
  "repo_list_my_branches_by_repo",
  "repo_get_branch_by_name",
  "repo_search_commits",
  "repo_list_directory",
  "repo_get_file_content",
  "repo_get_pull_request_by_id",
  "repo_get_pull_request_changes",
  "repo_list_pull_requests_by_repo_or_project",
  "repo_list_pull_requests_by_commits",
  "repo_list_pull_request_threads",
  "repo_list_pull_request_thread_comments",
]);


// mantu-dev adds board/work-item reads; all official mutations remain blocked.
const MANTU_DEV_OFFICIAL_TOOLS = new Set([
  ...MANTU_COMMON_OFFICIAL_TOOLS,
  "work_list_team_iterations",
  "work_list_iterations",
  "work_get_team_capacity",
  "work_get_iteration_capacities",
  "work_get_team_settings",
  "wit_list_backlogs",
  "wit_list_backlog_work_items",
  "wit_my_work_items",
  "wit_get_work_items_batch_by_ids",
  "wit_get_work_item",
  "wit_list_work_item_comments",
  "wit_list_work_item_revisions",
  "wit_get_work_items_for_iteration",
  "wit_get_work_item_type",
  "wit_get_query",
  "wit_get_query_results_by_id",
  "wit_query_by_wiql",
  "wit_get_work_item_attachment",
]);

const DEV_MINIMAL_OFFICIAL_TOOLS = new Set([
  "core_list_projects",
  "core_list_project_teams",
  "core_get_identity_ids",

  "repo_list_repos_by_project",
  "repo_get_repo_by_name_or_id",
  "repo_list_branches_by_repo",
  "repo_list_my_branches_by_repo",
  "repo_get_branch_by_name",
  "repo_search_commits",
  "repo_list_directory",
  "repo_get_file_content",

  "pipelines_get_build_changes",
  "pipelines_get_build_definition_revisions",
  "pipelines_get_build_definitions",
  "pipelines_get_build_log",
  "pipelines_get_build_log_by_id",
  "pipelines_get_build_status",
  "pipelines_get_builds",
  "pipelines_get_run",
  "pipelines_list_artifacts",
  "pipelines_list_runs",

  "work_list_team_iterations",
  "work_list_iterations",
  "work_get_team_capacity",
  "work_get_iteration_capacities",
  "work_get_team_settings",

  "wit_list_backlogs",
  "wit_list_backlog_work_items",
  "wit_my_work_items",
  "wit_get_work_items_batch_by_ids",
  "wit_get_work_item",
  "wit_list_work_item_comments",
  "wit_list_work_item_revisions",
  "wit_get_work_items_for_iteration",
  "wit_get_work_item_type",
  "wit_get_query",
  "wit_get_query_results_by_id",
  "wit_query_by_wiql",
  "wit_get_work_item_attachment",

  "wiki_get_wiki",
  "wiki_list_wikis",
  "wiki_list_pages",
  "wiki_get_page",
  "wiki_get_page_content",
]);

const SAFE_CREATE_APPEND_OFFICIAL_TOOLS = new Set([
  "repo_create_branch",
  "repo_create_pull_request",
  "repo_create_pull_request_thread",
  "repo_reply_to_comment",

  "wit_create_work_item",
  "wit_add_work_item_comment",
  "wit_add_child_work_items",
  "wit_work_items_link",
]);

const BLOCKED_OFFICIAL_TOOLS = new Set([
  "work_create_iterations",
  "work_assign_iterations",
  "work_update_team_capacity",

  "pipelines_create_pipeline",
  "pipelines_run_pipeline",
  "pipelines_update_build_stage",

  "repo_update_pull_request",
  "repo_update_pull_request_reviewers",
  "repo_update_pull_request_thread",
  "repo_vote_pull_request",

  "wit_update_work_item",
  "wit_update_work_items_batch",
  "wit_update_work_item_comment",
  "wit_work_item_unlink",
  "wit_add_artifact_link",
  "wit_link_work_item_to_pull_request",

  "wiki_create_or_update_page",
]);

// Custom tools whose project scope is relaxed to the whole org in mantu-dev (project check skipped, org still enforced).
// custom_git_clone_repository_zip is a read; custom_wiki_create_page_only is a scoped write confined to the /AI-Generated wiki root.
const MANTU_DEV_ORG_SCOPED_CUSTOM_TOOLS = new Set([
  "custom_git_clone_repository_zip",
  "custom_wiki_create_page_only",
]);

export const POLICY_MODES = new Set(["minimal", "mantu-dev", "mantu-vibecoder", "dev-minimal", "readonly", "safe", "full"]);

export function allowedOfficialToolNames(policyMode) {
  if (policyMode === "full") return null;
  if (policyMode === "minimal") return new Set(MINIMAL_OFFICIAL_TOOLS);
  if (policyMode === "mantu-dev") return new Set(MANTU_DEV_OFFICIAL_TOOLS);
  if (policyMode === "mantu-vibecoder") return new Set(MANTU_COMMON_OFFICIAL_TOOLS);
  if (policyMode === "dev-minimal") return new Set(DEV_MINIMAL_OFFICIAL_TOOLS);

  const allowed = new Set(READONLY_OFFICIAL_TOOLS);
  if (policyMode === "safe") {
    for (const tool of SAFE_CREATE_APPEND_OFFICIAL_TOOLS) allowed.add(tool);
  }
  return allowed;
}

// Organization-wide reads and explicitly scoped creation tools; organization checks remain enforced.
export function orgScopedToolNames(policyMode) {
  if (policyMode === "mantu-dev" || policyMode === "mantu-vibecoder") {
    return new Set([
      ...allowedOfficialToolNames(policyMode),
      ...MANTU_DEV_ORG_SCOPED_CUSTOM_TOOLS,
      ...(policyMode === "mantu-dev" ? ["custom_repo_create_repository", "custom_git_create_branch_from_zip_package", "custom_git_open_pull_request_for_branch"] : []),
    ]);
  }
  return new Set();
}

export function isOfficialToolAllowed(toolName, policyMode) {
  if (policyMode === "full") return true;
  const allowed = allowedOfficialToolNames(policyMode);
  return allowed.has(toolName);
}

const MANTU_DEV_DESCRIPTION_OVERRIDES = {
  repo_get_file_content:
    "Read the contents of a SINGLE known file. To read a whole repository or several files, do NOT call this repeatedly; use custom_git_clone_repository_zip to clone once instead.",
};

export function filterOfficialTools(tools, policyMode) {
  if (policyMode === "full") return tools;
  const allowed = allowedOfficialToolNames(policyMode);
  const filtered = tools.filter((tool) => allowed.has(tool.name));
  if (policyMode !== "mantu-dev" && policyMode !== "mantu-vibecoder") return filtered;
  return filtered.map((tool) =>
    MANTU_DEV_DESCRIPTION_OVERRIDES[tool.name]
      ? { ...tool, description: MANTU_DEV_DESCRIPTION_OVERRIDES[tool.name] }
      : tool,
  );
}

export function assertOfficialToolAllowed(toolName, policyMode) {
  if (isOfficialToolAllowed(toolName, policyMode)) return;

  const category = BLOCKED_OFFICIAL_TOOLS.has(toolName) ? "blocked" : "not_allowlisted";
  throw new Error(`blocked_by_mcp_policy:${category}:${toolName}:${policyMode}`);
}

export function policySummary(policyMode) {
  return {
    mode: policyMode,
    minimalTools: [...MINIMAL_OFFICIAL_TOOLS].sort(),
    mantuDevTools: [...MANTU_DEV_OFFICIAL_TOOLS].sort(),
    devMinimalTools: [...DEV_MINIMAL_OFFICIAL_TOOLS].sort(),
    readonlyTools: [...READONLY_OFFICIAL_TOOLS].sort(),
    safeCreateAppendTools: [...SAFE_CREATE_APPEND_OFFICIAL_TOOLS].sort(),
    blockedTools: [...BLOCKED_OFFICIAL_TOOLS].sort(),
  };
}

// Enforced at dispatch, not merely advertised in tool descriptions. Other profiles are unchanged.
export function enforceBranchToolArgs(toolName, args, policyMode) {
  if (policyMode !== "mantu-dev") return args;
  const field = {
    repo_create_branch: "branchName",
    custom_git_create_branch_from_zip_package: "branch",
    custom_git_commit_zip_package_to_branch: "branch",
    custom_git_open_pull_request_for_branch: "sourceBranch",
  }[toolName];
  if (!field) return args;
  const branch = assertSafeBranch(args[field], { ...gitPolicyFromEnv(), allowedBranchPrefixes: ["ai/"] });
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(branch) || branch.includes("@{") ||
      branch.endsWith(".") || branch.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) {
    throw new Error(`unsafe_branch_name:${branch}`);
  }
  return { ...args, [field]: branch };
}
