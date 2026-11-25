/**
 * cli-autoselect.ts: which of the user's own CLI logins answers Ask without any setup.
 *
 * Owner rules: the user's own CLI first (Claude Code, then Codex), company AI only when the CLI is capped, never a
 * personal key. Detection is read-only (version plus a zero-token status command, see checkCliSession); nothing here
 * installs, signs in or spends a turn. Pure and renderer-safe so main (the sweep) and the screens (Settings, the
 * onboarding setup row) read the same answer.
 */
import type { CliSessionVerdict } from './ipc'
import { CLI_PROVIDER_IDS, pickWorkingCliPrimary, type CliProviderId } from './ask-routing'

/**
 * What start-up auto-select may connect without a click: Claude Code, then Codex, as before. Gemini CLI connects only
 * when the person presses "Connect your AI" (a new vendor never receives meeting text unasked).
 */
export const CLI_AUTO_ORDER: readonly CliProviderId[] = ['claude-cli', 'codex-cli']

const LOGIN_LABEL: Record<CliProviderId, string> = {
  'claude-cli': 'Claude Code',
  'codex-cli': 'Codex',
  'gemini-cli': 'Gemini CLI'
}

export function cliLoginLabel(id: CliProviderId): string {
  return LOGIN_LABEL[id]
}

/** A signed-in CLI can serve Ask; a weekly cap still counts as signed in (company AI covers the gap). */
export function isUsableVerdict(v: CliSessionVerdict | undefined): boolean {
  return v === 'live' || v === 'weekly-limit'
}

/** The first CLI to answer: a live one wins over a capped one, and Claude Code wins ties. */
export function pickAutoCli(verdicts: Partial<Record<CliProviderId, CliSessionVerdict>>): CliProviderId | null {
  return (
    CLI_AUTO_ORDER.find((id) => verdicts[id] === 'live') ??
    CLI_AUTO_ORDER.find((id) => verdicts[id] === 'weekly-limit') ??
    null
  )
}

export interface AnswerSourceInput {
  cliConnected?: Record<string, boolean | undefined>
  lastClickedCli?: string | null
}

/** The CLI Ask uses first right now, or null when no CLI login is connected. */
export function answerSourceCli(s: AnswerSourceInput): CliProviderId | null {
  return pickWorkingCliPrimary({ cliConnected: s.cliConnected ?? {}, lastClickedCli: s.lastClickedCli }) ?? null
}

/** The one sentence Settings and onboarding show for where answers come from. */
export function answerSourceSentence(s: AnswerSourceInput): string | null {
  const id = answerSourceCli(s)
  return id ? `Answers come from your ${cliLoginLabel(id)} login` : null
}

/** The connected CLIs, in the order the user can switch between them. */
export function connectedClis(s: AnswerSourceInput): CliProviderId[] {
  return CLI_PROVIDER_IDS.filter((id) => s.cliConnected?.[id] === true)
}
