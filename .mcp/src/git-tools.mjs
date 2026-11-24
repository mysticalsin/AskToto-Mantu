import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const DEFAULT_TIMEOUT_MS = Number.parseInt(process.env.GIT_TIMEOUT_MS || "30000", 10) || 30000;
const WORKSPACE_PREFIX = path.join(tmpdir(), "ado-git-mcp-");

function redactToken(value, token) {
  return String(value || "").replaceAll(token, "<redacted>");
}

export function azureReposUrl({ organization, project, repository }) {
  if (!organization) throw new Error("organization_required");
  if (!project) throw new Error("project_required");
  if (!repository) throw new Error("repository_required");

  return `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}`;
}

export async function createGitWorkspace() {
  return await mkdtemp(WORKSPACE_PREFIX);
}

async function assertTrustedWorkspace(workspace) {
  if (!workspace || !workspace.startsWith(WORKSPACE_PREFIX)) {
    throw new Error("untrusted_git_workspace");
  }

  const resolvedTmp = await realpath(tmpdir());
  const resolvedWorkspace = await realpath(workspace);
  if (!resolvedWorkspace.startsWith(resolvedTmp + path.sep)) {
    throw new Error("git_workspace_outside_tmp");
  }
}

export async function cleanupGitWorkspace(workspace) {
  await assertTrustedWorkspace(workspace);
  await rm(workspace, { recursive: true, force: true });
}

export async function withGitWorkspace(fn) {
  const workspace = await createGitWorkspace();
  await assertTrustedWorkspace(workspace);
  try {
    return await fn(workspace);
  } finally {
    await cleanupGitWorkspace(workspace).catch(() => undefined);
  }
}

export async function withIsolatedGitRepo({ token, repoUrl }, fn) {
  return await withGitWorkspace(async (workspace) => {
    const repoPath = await gitClone({ token, repoUrl, workspace });
    await assertTrustedWorkspace(workspace);
    return await fn({ workspace, repoPath });
  });
}

export function gitAuthArgs(token) {
  if (!token) throw new Error("git_token_required");
  return ["-c", `http.extraheader=AUTHORIZATION: bearer ${token}`];
}

export async function runGit({ args, cwd, token, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!Array.isArray(args) || args.length === 0) throw new Error("git_args_required");
  if (!cwd) throw new Error("git_cwd_required");

  const fullArgs = token ? [...gitAuthArgs(token), ...args] : args;

  return await new Promise((resolve, reject) => {
    const child = spawn("git", fullArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
      },
    });

    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`git_timeout:${args.join(" ")}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const safeStdout = redactToken(stdout, token);
      const safeStderr = redactToken(stderr, token);
      if (code !== 0) {
        reject(new Error(`git_failed:${code}:${args.join(" ")}:${safeStderr || safeStdout}`));
        return;
      }
      resolve({ stdout: safeStdout, stderr: safeStderr });
    });
  });
}

export async function gitClone({ token, repoUrl, workspace, directory = "repo" }) {
  await runGit({
    token,
    cwd: workspace,
    args: ["clone", "--no-tags", repoUrl, directory],
  });
  return path.join(workspace, directory);
}

// Commits are attributed to the OBO caller, so history shows who used the gateway.
// The bot identity remains only as a fallback when the token carries no name or email.
export async function gitSetBotIdentity({ repoPath, owner = null, name = "", email = "" }) {
  const authorName = String(name || owner?.displayName || owner?.email || "ADO MCP Gateway").trim();
  const authorEmail = String(email || owner?.email || "ado-mcp-gateway@example.invalid").trim();
  await runGit({ cwd: repoPath, args: ["config", "user.name", authorName] });
  await runGit({ cwd: repoPath, args: ["config", "user.email", authorEmail] });
}
