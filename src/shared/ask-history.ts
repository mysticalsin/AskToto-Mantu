/**
 * ask-history.ts: the prior turns of ONE conversation, shaped to ride along with the next ask.
 *
 * A follow-up such as "Make it shorter" only means something next to the turn it refers to. The renderer keeps the
 * turns of the current conversation (cleared on New chat, a mode switch or a new meeting), and every provider sees
 * them as prompt text, so they are bounded here: the newest turns win, each turn is clipped, and the whole block has
 * a character budget. Redaction uses the same function and the same switch (`redactSensitive`) as the live transcript.
 */
import type { ChatTurn } from './ipc'

/** Total characters of prior turns that may ride along with one ask. */
export const ASK_HISTORY_MAX_CHARS = 6_000
/** One prior turn is clipped to this many characters (a long answer keeps its opening). */
export const ASK_HISTORY_TURN_MAX_CHARS = 1_800

export interface AskHistoryOptions {
  /** `redactSecrets` when `settings.redactSensitive`, else undefined. */
  redact?: (text: string) => string
  maxChars?: number
  turnMaxChars?: number
}

/** The newest turns that fit the budget, in their original order. Never mutates its input. */
export function boundAskHistory(history: readonly ChatTurn[], opts: AskHistoryOptions = {}): ChatTurn[] {
  const budget = opts.maxChars ?? ASK_HISTORY_MAX_CHARS
  const turnMax = opts.turnMaxChars ?? ASK_HISTORY_TURN_MAX_CHARS
  const kept: ChatTurn[] = []
  let used = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i]
    let content = opts.redact ? opts.redact(turn.content) : turn.content
    if (content.length > turnMax) content = `${content.slice(0, turnMax).trimEnd()}...`
    if (used + content.length > budget) break
    used += content.length
    kept.push({ ...turn, content })
  }
  return kept.reverse()
}
