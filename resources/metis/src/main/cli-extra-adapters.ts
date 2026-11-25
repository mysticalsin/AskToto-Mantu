/**
 * cli-extra-adapters.ts: the one-shot Ask adapters for Gemini CLI (`gemini`) and Cursor agent (`cursor-agent`),
 * beside the Claude Code and Codex ones in cli.ts. Same contract: the prompt and system text go in on stdin
 * (never argv), the process runs in a throwaway empty cwd, the env is scrubbed so the user's own CLI login is
 * used (never an API key left in the environment) and the model is pinned by tier (see shared/cli-extra-providers).
 * Plain-text output: every line is a piece of the answer, and the process exit ends the ask.
 *
 * Status is zero-token: `cursor-agent status` prints "Logged in as ..."; Gemini CLI has no status command, so
 * its stored OAuth login is checked by the file existing (the file is never opened).
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProviderId } from '@shared/providers'
import type { CliConfig } from './cli'

/** Told to the CLI as its one argv prompt: the real request arrives on stdin. */
const STDIN_PROMPT = 'Answer the request given on stdin.'

export const EXTRA_CLI_CONFIGS: Partial<Record<ProviderId, CliConfig>> = {
  'gemini-cli': {
    bin: 'gemini',
    buildArgs({ model }) {
      return ['-m', model || 'gemini-2.5-flash', '-p', STDIN_PROMPT]
    },
    parseLine: (line) => `${line}\n`,
    // Gemini CLI has no status command: its OAuth login file is checked for existence only.
    loginPresent: () => existsSync(join(homedir(), '.gemini', 'oauth_creds.json')),
    useTmpCwd: true
  },
  'cursor-cli': {
    bin: 'cursor-agent',
    buildArgs({ model }) {
      // ask mode is read-only Q&A: no edits and no shell. --model is unconditional so an empty model can never
      // inherit the user's own (possibly premium) default.
      return ['-p', '--mode', 'ask', '--output-format', 'text', '--model', model || 'composer-2.5-fast', STDIN_PROMPT]
    },
    parseLine: (line) => `${line}\n`,
    statusArgs: ['status'],
    useTmpCwd: true
  }
}

const EXTRA_ENV_SCRUB: Partial<Record<ProviderId, string[]>> = {
  'gemini-cli': ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL'],
  'cursor-cli': ['CURSOR_API_KEY', 'CURSOR_API_ENDPOINT']
}

/** cliEnv for these CLIs: drop the key and endpoint variables so the spawned CLI uses the person's own login. */
export function scrubExtraCliEnv(env: NodeJS.ProcessEnv, provider: ProviderId): void {
  for (const k of EXTRA_ENV_SCRUB[provider] ?? []) delete env[k]
}
