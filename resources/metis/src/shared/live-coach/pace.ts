import type { TranscriptLine } from '../transcript-line'

export const MONOLOGUE_FRESH_MS = 15_000
export const SHARE_WINDOW_MS = 300_000
export const SHARE_MIN_WORDS = 40
/** A reply this close before the run counts as where the run began. */
const HANDOVER_MS = 30_000

/** Final lines with a side and some text. Provisional lines, unknown speakers and empty text never count. */
export function speechLines(lines: readonly TranscriptLine[]): TranscriptLine[] {
  return lines.filter((l) => !l.provisional && (l.speaker === 'you' || l.speaker === 'them') && l.text.trim() !== '')
}

export function wordCount(text: string): number {
  const t = text.trim()
  return t === '' ? 0 : t.split(/\s+/).length
}

export interface YouRun {
  run: TranscriptLine[]
  before: TranscriptLine | null
}

/** The trailing unbroken run of `you` lines, oldest first, plus the line that came before it. */
export function trailingYouRun(speech: readonly TranscriptLine[]): YouRun {
  let start = speech.length
  while (start > 0 && speech[start - 1].speaker === 'you') start--
  return { run: speech.slice(start), before: start > 0 ? speech[start - 1] : null }
}

export interface PaceSignals {
  monologueMs: number
  youShare5m: number | null
}

export function paceSignals(
  lines: readonly TranscriptLine[],
  nowMs: number,
  options?: { farSideCaptured?: boolean }
): PaceSignals {
  const speech = speechLines(lines)
  let youShare5m = youShare(speech, nowMs)
  // A you-only window is not "you spoke all of it" when the other side was never captured.
  if (options?.farSideCaptured === false && youShare5m === 1) youShare5m = null
  return { monologueMs: monologueMs(speech, nowMs), youShare5m }
}

function monologueMs(speech: readonly TranscriptLine[], nowMs: number): number {
  const { run, before } = trailingYouRun(speech)
  if (run.length === 0) return 0
  const last = run[run.length - 1]
  if (nowMs - last.t > MONOLOGUE_FRESH_MS) return 0
  const first = run[0]
  const start = before !== null && first.t - before.t <= HANDOVER_MS ? before.t : first.t
  return last.t - start
}

function youShare(speech: readonly TranscriptLine[], nowMs: number): number | null {
  let you = 0
  let them = 0
  for (const l of speech) {
    if (l.t < nowMs - SHARE_WINDOW_MS) continue
    if (l.speaker === 'you') you += wordCount(l.text)
    else them += wordCount(l.text)
  }
  return you + them < SHARE_MIN_WORDS ? null : you / (you + them)
}
