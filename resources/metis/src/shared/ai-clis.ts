/**
 * ai-clis.ts: the AI command-line tools Métis looks for, in the order it prefers them. One read-only sweep finds
 * each (installed, signed in) and the best usable one answers Ask unless the organisation's allowlist says
 * otherwise. Nothing here installs anything: a missing tool only gets a "How to install" line. Pure and
 * renderer-safe, shared by main (detection) and the one "Connect your AI" card (Settings and onboarding).
 */
import type { CliProviderId } from './ask-routing'

export const AI_CLIS_IPC = { detect: 'aiClis:detect', connect: 'aiClis:connect' } as const

export type AiCliKey = CliProviderId | 'grok-cli' | 'dust-cli'

export interface AiCliTool {
  key: AiCliKey
  bin: string
  label: string
  /** The provider adapter Ask can run, or null when the tool is only detected (no one-shot adapter). */
  askProvider: CliProviderId | null
  installHow: string
}

/** Preference order: Claude Code, Codex, Gemini, Cursor agent, Grok, Dust. */
export const AI_CLI_TOOLS: readonly AiCliTool[] = [
  { key: 'claude-cli', bin: 'claude', label: 'Claude Code', askProvider: 'claude-cli', installHow: 'npm install -g @anthropic-ai/claude-code' },
  { key: 'codex-cli', bin: 'codex', label: 'Codex', askProvider: 'codex-cli', installHow: 'npm install -g @openai/codex' },
  { key: 'gemini-cli', bin: 'gemini', label: 'Gemini CLI', askProvider: 'gemini-cli', installHow: 'npm install -g @google/gemini-cli' },
  { key: 'cursor-cli', bin: 'cursor-agent', label: 'Cursor agent', askProvider: 'cursor-cli', installHow: 'curl https://cursor.com/install -fsS | bash' },
  { key: 'grok-cli', bin: 'grok', label: 'Grok CLI', askProvider: null, installHow: 'Install the Grok CLI from its publisher, then sign in.' },
  { key: 'dust-cli', bin: 'dust', label: 'Dust CLI', askProvider: null, installHow: 'npm install -g @dust-tt/dust-cli' }
]

export interface AiCliFound {
  key: AiCliKey
  label: string
  installed: boolean
  /** true / false from a zero-token status check, null when the tool cannot be checked without a terminal. */
  signedIn: boolean | null
  askProvider: CliProviderId | null
  installHow: string
}

export function isUsableAiCli(f: AiCliFound, allowed: readonly string[] | null = null): boolean {
  return !!f.askProvider && f.installed && f.signedIn === true && (!allowed || allowed.includes(f.askProvider))
}

/** The best usable tool in preference order, or null. */
export function pickBestAiCli(found: readonly AiCliFound[], allowed: readonly string[] | null = null): AiCliFound | null {
  return AI_CLI_TOOLS.map((t) => found.find((f) => f.key === t.key)).find((f) => f && isUsableAiCli(f, allowed)) ?? null
}

/** The one short status word for a found tool. */
export function aiCliStatusText(f: AiCliFound, selected: boolean): string {
  if (!f.installed) return 'Not installed'
  if (selected) return 'Ready'
  if (f.signedIn === false) return 'Not signed in'
  if (f.signedIn === null) return f.askProvider ? 'Sign-in not confirmed' : 'Found'
  return f.askProvider ? 'Signed in' : 'Found'
}
