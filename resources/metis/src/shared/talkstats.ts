import type { TranscriptLine } from './ipc'

/**
 * Talk-time stats — the single most-quoted meeting metric (Gong's "talk ratio"), computed here from
 * data competitors don't have: per-line speaker labels with timestamps from the live dual-channel
 * capture. Pure function over the transcript; every number is a count over real lines.
 *
 * youShare is a WORD share, not a wall-clock share: line timestamps mark starts, not durations, so
 * words spoken is the honest proxy (and robust to silence between lines). The monologue read uses
 * the timestamps for what they CAN prove — the span from a run's first line to the line that ends it.
 */

export interface TalkPerson {
  /** Display name: You, Them, or the name on the line. */
  label: string
  words: number
  /** This person's share of the words that were actually heard, 0..1. */
  share: number
}

export interface TalkStats {
  /** Your share of all words spoken, 0..1. Null when nobody said anything, or when the other side was not captured. */
  youShare: number | null
  youWords: number
  themWords: number
  /** Longest unbroken run of YOUR lines, in seconds (first line of the run → the line after it). */
  longestMonologueSec: number
  /** Questions the other side asked (their lines ending in, or containing, a question mark). */
  themQuestions: number
  /** One row per person who was heard, in the order they first spoke. */
  people: TalkPerson[]
  /** True when the other side's audio was not captured, so a you-only transcript is not a monologue. */
  farSideMissing: boolean
}

export interface TalkStatsOptions {
  /**
   * False when the other side's audio was not captured. Absent means the capture is unknown and a
   * you-only transcript is still read as a monologue.
   */
  farSideCaptured?: boolean
}

const words = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0)

function personLabel(line: TranscriptLine): string {
  const name = line.name?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (name) return name
  return line.speaker === 'you' ? 'You' : 'Them'
}

export function talkStats(lines: readonly TranscriptLine[], options?: TalkStatsOptions): TalkStats {
  let youWords = 0
  let themWords = 0
  let themQuestions = 0
  let longestMonologueSec = 0
  let runStart: number | null = null // t of the first line in the current 'you' run
  const byLabel = new Map<string, number>()

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const said = words(l.text)
    if ((l.speaker === 'you' || l.speaker === 'them') && said > 0) {
      const label = personLabel(l)
      byLabel.set(label, (byLabel.get(label) ?? 0) + said)
    }
    if (l.speaker === 'you') {
      youWords += said
      runStart ??= l.t
      // A run's span ends at the NEXT line's start (them speaking) or, at transcript end, its own last line.
      const next = lines[i + 1]
      const end = next ? next.t : l.t
      if (runStart !== null) longestMonologueSec = Math.max(longestMonologueSec, Math.round((end - runStart) / 1000))
    } else if (l.speaker === 'them') {
      themWords += said
      if (l.text.includes('?')) themQuestions++
      runStart = null
    } else {
      // Imported recordings are not diarized. Excluding unknown speakers keeps live talk-ratio metrics
      // honest rather than treating unidentified speech as the other participant.
      runStart = null
    }
  }

  const total = youWords + themWords
  // A you-only transcript is a monologue only when the other side was actually being recorded.
  const farSideMissing = options?.farSideCaptured === false && youWords > 0 && themWords === 0
  const people: TalkPerson[] = farSideMissing
    ? []
    : [...byLabel.entries()].map(([label, count]) => ({ label, words: count, share: total === 0 ? 0 : count / total }))
  return {
    youShare: total === 0 || farSideMissing ? null : youWords / total,
    youWords,
    themWords,
    longestMonologueSec,
    themQuestions,
    people,
    farSideMissing
  }
}
