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
}

export function isUsableAiCli(f: AiCliFound, allowed: readonly string[] | null = null): boolean {
  return !!f.askProvider && f.installed && f.signedIn === true && (!allowed || allowed.includes(f.askProvider))
}

/**
 * The line under Connect your AI when nothing found can answer.
 * Not installed is not the same as installed and waiting for a sign-in.
 * A held Gemini that is actually on this computer is not "not installed".
 */
export function aiConnectEmptyNote(found: readonly AiCliFound[], geminiBlocked = false): string {
  const installed = found.some(
    (f) => f.installed && !!f.askProvider && !(geminiBlocked && f.key === 'gemini-cli')
  )
  if (installed) return 'No signed-in AI tool found. Sign in to one, then press again.'
  const heldGemini = geminiBlocked && found.some((f) => f.key === 'gemini-cli' && f.installed)
  if (heldGemini) return 'Gemini CLI is on this computer. It is not available yet.'
  return 'No AI tool is installed on this computer.'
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

/** The short status for a found tool. Detect-only tools use the approved sentence. */
export function aiCliStatusText(f: AiCliFound, selected: boolean): string {
  if (!f.installed) return 'Not installed'
  if (!f.askProvider) return AI_CLI_DETECT_ONLY_STATUS
  if (selected) return 'Ready'
  if (f.signedIn === false) return 'Not signed in'
  if (f.signedIn === null) return 'Sign-in not confirmed'
  return 'Signed in'
}

/** Reads the one line a status command prints: true "Logged in", false "Not logged in", null when it says neither. */
export function classifyStatusLogin(stdout: string, stderr: string): boolean | null {
  const text = `${stdout}\n${stderr}`
  if (/\bnot logged in\b/i.test(text)) return false
  return /\blogged in\b/i.test(text) ? true : null
}
