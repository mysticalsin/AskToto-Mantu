/**
 * cli-extra-adapters.ts: the one-shot Ask adapter for Gemini CLI (`gemini`), beside the Claude Code and Codex ones in
 * cli.ts. Same contract: the prompt and system text go in on stdin (never argv), the process runs in a throwaway empty
 * cwd, the env is scrubbed so the user's own CLI login is used (never a key left in the environment) and the model is
 * pinned by tier (see shared/cli-extra-providers). Plain-text output: every line is a piece of the answer, and the
 * process exit ends the ask.
 *
 * D-REPAIR-02 option A: the adapter is registered only when GEMINI_CLI_LOCKDOWN_RECORDED is true. The Gemini CLI docs
 * (read 2026-11-25) list no flag that turns user extensions or MCP servers off for one run, and this binary was not
 * checked here. Until a lockdown check is recorded on the QA identity, Métis does not spawn gemini at all.
 *
 * When that check is recorded, the one-shot stays read-only: `--approval-mode plan`, an empty throwaway cwd (never a
 * project folder), and no undocumented extension or MCP flag (`-e none` is not documented, `--allowed-tools` is
 * deprecated).
 *
 * Sign-in: the docs name no read-only status command (`/auth` and `/about` exist only inside the interactive session).
 * So the check stays a file check: the cached OAuth login file existing (never opened). It cannot see an expired
 * token. Until the lockdown flag is true, the Connect row shows the unavailable state and this check is not used.
 *
 * Cursor agent has no adapter on purpose: its one-shot mode ignores stdin in stream-json (the only mode that reports
 * a reliable end) and repeats output in text mode when it reconnects, so a prompt could only travel in argv. It is
 * detected and shown, never asked (see shared/ai-clis).
 */
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { GEMINI_CLI_BASE_MODEL, GEMINI_CLI_LOCKDOWN_RECORDED } from '@shared/cli-extra-providers'
import { PROVIDER_IDS, type ProviderId } from '@shared/providers'
import type { CliConfig } from './cli-config'
import { providerEnvironmentVariable } from './secrets'

/** Told to the CLI as its one argv prompt: the real request arrives on stdin. */
const STDIN_PROMPT = 'Answer the request given on stdin.'

export const geminiCliConfig: CliConfig = {
  bin: 'gemini',
  buildArgs({ model }) {
    return ['-m', model || GEMINI_CLI_BASE_MODEL, '--approval-mode', 'plan', '-p', STDIN_PROMPT]
  },
  parseLine: (line) => `${line}\n`,
  // Plain text has no protocol lines, so any output line proves the CLI is alive (a long answer is not an idle one).
  pingOnText: true,
  // No read-only status command exists (see the header): the cached OAuth login file is checked for existence only.
  loginPresent: () =>
    access(join(homedir(), '.gemini', 'oauth_creds.json')).then(
      () => true,
      () => false
    ),
  useTmpCwd: true
}

export const EXTRA_CLI_CONFIGS: Partial<Record<ProviderId, CliConfig>> = GEMINI_CLI_LOCKDOWN_RECORDED
  ? { 'gemini-cli': geminiCliConfig }
  : {}

/** Keys a third-party CLI must never inherit besides the provider ones (the speech vendor's). */
const OTHER_SECRET_ENV = ['SONIOX_API_KEY']
const VENDOR_ENV: Partial<Record<ProviderId, string[]>> = {
  'gemini-cli': ['GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL']
}

/**
 * cliEnv for these CLIs: drop EVERY provider credential variable (not only this vendor's, so another vendor's key in
 * the environment never reaches a third party's process) and the speech key, so the CLI uses the person's own login.
 */
export function scrubExtraCliEnv(env: NodeJS.ProcessEnv, provider: ProviderId): void {
  for (const id of PROVIDER_IDS) {
    const name = providerEnvironmentVariable(id)
    if (name) delete env[name]
  }
  for (const name of [...OTHER_SECRET_ENV, ...(VENDOR_ENV[provider] ?? [])]) delete env[name]
}
