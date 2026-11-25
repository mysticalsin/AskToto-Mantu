/**
 * cli-extra-adapters.ts: the one-shot Ask adapter for Gemini CLI (`gemini`), beside the Claude Code and Codex ones in
 * cli.ts. Same contract: the prompt and system text go in on stdin (never argv), the process runs in a throwaway empty
 * cwd, the env is scrubbed so the user's own CLI login is used (never a key left in the environment) and the model is
 * pinned by tier (see shared/cli-extra-providers). Plain-text output: every line is a piece of the answer, and the
 * process exit ends the ask.
 *
 * Hardening, from the official docs (read 2026-11-25; the CLI is not installed on the dev Mac, so flags are docs-only):
 *  - `--approval-mode plan` is the documented read-only mode, so the one-shot can neither edit files nor run commands.
 *  - The docs list NO flag that turns extensions or MCP servers off for one run (`-e none` is not documented, and
 *    `--allowed-tools` is deprecated), so none is passed. Instead the run is confined: an empty throwaway cwd (never a
 *    project folder, so no project settings, GEMINI.md or workspace files load) and the person's own user-level config
 *    untouched. A person who has installed user-level extensions or MCP servers keeps them, as in their terminal.
 *
 * Sign-in: the docs name NO read-only status command (`/auth` and `/about` exist only inside the interactive session).
 * So the check stays a file check: the cached OAuth login file existing (never opened). It cannot see an expired
 * token, so Settings may say "Signed in" for a login that needs refreshing; the first real ask then reports it.
 *
 * Cursor agent has no adapter on purpose: its one-shot mode ignores stdin in stream-json (the only mode that reports
 * a reliable end) and repeats output in text mode when it reconnects, so a prompt could only travel in argv. It is
 * detected and shown, never asked (see shared/ai-clis).
 */
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROVIDER_IDS, type ProviderId } from '@shared/providers'
import type { CliConfig } from './cli-config'
import { providerEnvironmentVariable } from './secrets'

/** Told to the CLI as its one argv prompt: the real request arrives on stdin. */
const STDIN_PROMPT = 'Answer the request given on stdin.'

export const EXTRA_CLI_CONFIGS: Partial<Record<ProviderId, CliConfig>> = {
  'gemini-cli': {
    bin: 'gemini',
    buildArgs({ model }) {
      return ['-m', model || 'gemini-2.5-flash', '--approval-mode', 'plan', '-p', STDIN_PROMPT]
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
}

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
