/**
 * ai-clis.ts: the AI command-line tools Métis looks for, in the order it prefers them. One read-only sweep finds
 * each (installed, signed in) and the best usable one answers Ask unless the organisation's allowlist says
 * otherwise. Nothing here installs anything: a missing tool only gets a "How to install" line. Pure and
 * renderer-safe, shared by main (detection) and the one "Connect your AI" card (Settings and onboarding).
 */
import type { CliProviderId } from './ask-routing'

export const AI_CLIS_IPC = { detect: 'aiClis:detect', connect: 'aiClis:connect' } as const

export type AiCliKey = CliProviderId | 'cursor-cli' | 'grok-cli' | 'dust-cli'

export interface AiCliTool {
  key: AiCliKey
  bin: string
  label: string
  /** The provider adapter Ask can run, or null when the tool is only detected (no one-shot adapter). */
  askProvider: CliProviderId | null
  installHow: string
  /** A zero-token status command for a detect-only tool whose sign-in can be read (never a prompt). */
  statusArgs?: string[]
}

/**
 * Preference order: Claude Code, Codex, Gemini, Cursor agent, Grok, Dust. Only the first three can answer Ask; the rest
 * are found and shown (Cursor agent's one-shot mode ignores stdin and repeats output on reconnect, so it is
 * detect-only).
 */
export const AI_CLI_TOOLS: readonly AiCliTool[] = [
  {
    key: 'claude-cli',
    bin: 'claude',
    label: 'Claude Code',
    askProvider: 'claude-cli',
    installHow: 'npm install -g @anthropic-ai/claude-code'
  },
  {
    key: 'codex-cli',
    bin: 'codex',
    label: 'Codex',
    askProvider: 'codex-cli',
    installHow: 'npm install -g @openai/codex'
  },
  {
    key: 'gemini-cli',
    bin: 'gemini',
    label: 'Gemini CLI',
    askProvider: 'gemini-cli',
    installHow: 'npm install -g @google/gemini-cli'
  },
  {
    key: 'cursor-cli',
    bin: 'cursor-agent',
    label: 'Cursor agent',
    askProvider: null,
    installHow: 'curl https://cursor.com/install -fsS | bash',
    statusArgs: ['status']
  },
  {
    key: 'grok-cli',
    bin: 'grok',
    label: 'Grok CLI',
    askProvider: null,
    installHow: 'Install the Grok CLI from its publisher, then sign in.'
  },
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
  /** A dotted version from the tool's own --version, or null when that line is missing or not a version. */
  version?: string | null
}

/** The first a.b or a.b.c on a version line. Paths, emails and other words stay out of the UI. */
export function cliVersionLabel(raw: string | null | undefined): string | null {
  if (!raw) return null
  const line = raw.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? ''
  const match = line.match(/\d+\.\d+(?:\.\d+)?/)
  return match ? match[0] : null
}

export function isUsableAiCli(f: AiCliFound, allowed: readonly string[] | null = null): boolean {
  return !!f.askProvider && f.installed && f.signedIn === true && (!allowed || allowed.includes(f.askProvider))
}

/** The best usable tool in preference order, or null. */
export function pickBestAiCli(
  found: readonly AiCliFound[],
  allowed: readonly string[] | null = null
): AiCliFound | null {
  return AI_CLI_TOOLS.map((t) => found.find((f) => f.key === t.key)).find((f) => f && isUsableAiCli(f, allowed)) ?? null
}

/** Approved wording for a tool that is installed but cannot answer (D-REPAIR-05). */
export const AI_CLI_DETECT_ONLY_STATUS = 'Found. Not used for answers yet.'

/** The short status for a found tool. Cursor and Dust show sign-in. Grok stays detect-only. */
export function aiCliStatusText(f: AiCliFound, selected: boolean): string {
  if (!f.installed) return 'Not installed'
  if (!f.askProvider) {
    if ((f.key === 'cursor-cli' || f.key === 'dust-cli') && f.signedIn === true) return 'Connected'
    if ((f.key === 'cursor-cli' || f.key === 'dust-cli') && f.signedIn === false) return 'Not signed in'
    return AI_CLI_DETECT_ONLY_STATUS
  }
  if (selected) return 'Ready'
  if (f.signedIn === false) return 'Not signed in'
  if (f.signedIn === null) return 'Sign-in not confirmed'
  return 'Signed in'
}

/**
 * Merge a cliConnected patch onto the map that exists at write time.
 * Keys the patch omits stay. A later write cannot drop a tool it did not name.
 */
export function mergeCliConnected(
  current: Record<string, boolean> | null | undefined,
  patch: Record<string, boolean> | null | undefined
): Record<string, boolean> {
  return { ...(current ?? {}), ...(patch ?? {}) }
}

/** Shallow settings merge, except cliConnected, which merges one key at a time. */
export function mergeCliConnectedWrite(
  prev: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...prev, ...patch }
  const incoming = patch.cliConnected
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return next
  const prior = prev.cliConnected
  const base =
    prior && typeof prior === 'object' && !Array.isArray(prior) ? (prior as Record<string, boolean>) : {}
  next.cliConnected = mergeCliConnected(base, incoming as Record<string, boolean>)
  return next
}

/** Reads the one line a status command prints: true "Logged in", false "Not logged in", null when it says neither. */
export function classifyStatusLogin(stdout: string, stderr: string): boolean | null {
  const text = `${stdout}\n${stderr}`
  if (/\bnot logged in\b/i.test(text)) return false
  return /\blogged in\b/i.test(text) ? true : null
}
