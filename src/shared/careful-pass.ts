/**
 * Merge for the post-meeting "careful" pass. The live transcript is fast (6 s windows decoded as they close);
 * the careful pass re-decodes the same channel's audio with long, pause-aligned windows and the stored lines are
 * rewritten with the better text. The merge is deliberately conservative:
 *  - only lines of the requested channel are eligible, so the other side of the call is never touched;
 *  - a rewritten line keeps its speaker, name, name state, language and timing (a manual name correction wins);
 *  - an empty careful window never deletes live text, and lines no window covers stay as they were;
 *  - a window the live pass lost entirely is inserted as a new line on that channel;
 *  - cloud-final lines (they carry the provider segment) are never rewritten;
 *  - a careful window that is much shorter than the live text it would replace is not trusted: a long window that
 *    spans a change of language can come back with only one of the two languages, so the live text is kept.
 * A live line's `t` is when it was committed, which is at or shortly after the end of its audio, so a line belongs
 * to the window whose end is nearest to `t` within a small lag allowance.
 */
import type { TranscriptLine } from './transcript-line'
import { dedupeCarefulWindowTexts, isLoopbackBleed } from './transcript-quality'

export interface CarefulWindow {
  startMs: number
  endMs: number
  text: string
}

export interface CarefulMerge {
  lines: TranscriptLine[]
  /** Live lines whose text was folded into a careful window. */
  replaced: number
  /** Careful windows with no live line, added as new lines. */
  inserted: number
  /** Windows whose text was dropped because it was much shorter than the live text it covered. */
  keptLive: number
}

/** A careful window under this share of the live word count is treated as having lost speech. */
const MIN_WORD_RATIO = 0.8
/** Below this many live words a length comparison says nothing. */
const MIN_WORDS_TO_COMPARE = 5

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** Live decode plus commit delay: a line can be stamped this long after its audio ended. */
const COMMIT_LAG_MS = 4_000

function repeatsOtherChannel(
  lines: readonly TranscriptLine[],
  window: CarefulWindow,
  speaker: TranscriptLine['speaker']
): boolean {
  const from = window.startMs - COMMIT_LAG_MS
  const to = window.endMs + COMMIT_LAG_MS
  return lines.some((line) => {
    if (line.speaker === speaker || line.provisional || !line.text) return false
    if (line.t < from || line.t > to) return false
    return isLoopbackBleed(line.text, window.text)
  })
}

export function mergeCarefulWindows(
  lines: readonly TranscriptLine[],
  windows: readonly CarefulWindow[],
  options: { speaker: TranscriptLine['speaker'] }
): CarefulMerge {
  const sorted = windows
    .map((w) => ({ ...w, text: w.text.trim() }))
    .filter((w) => w.text !== '' && w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs)
    .filter((w) => !repeatsOtherChannel(lines, w, options.speaker))
  // Stitch after the raw check. A previous-window tail can hide an echo the raw text did not match.
  const usable = dedupeCarefulWindowTexts(sorted).filter((w) => !repeatsOtherChannel(lines, w, options.speaker))

  const groups = new Map<number, number[]>()
  lines.forEach((line, index) => {
    if (line.speaker !== options.speaker || line.provisional || line.speech) return
    let best = -1
    let bestGap = Infinity
    usable.forEach((w, wi) => {
      if (line.t < w.startMs || line.t > w.endMs + COMMIT_LAG_MS) return
      const gap = Math.abs(line.t - w.endMs)
      if (gap < bestGap) {
        best = wi
        bestGap = gap
      }
    })
    if (best >= 0) groups.set(best, [...(groups.get(best) ?? []), index])
  })

  const rewritten = new Map<number, TranscriptLine>()
  const removed = new Set<number>()
  let replaced = 0
  let keptLive = 0
  for (const [wi, members] of groups) {
    const liveWords = members.reduce((n, index) => n + wordCount(lines[index].text), 0)
    if (liveWords >= MIN_WORDS_TO_COMPARE && wordCount(usable[wi].text) < MIN_WORD_RATIO * liveWords) {
      keptLive += 1
      continue
    }
    const [first, ...rest] = members
    rewritten.set(first, { ...lines[first], text: usable[wi].text })
    for (const index of rest) removed.add(index)
    replaced += members.length
  }

  const out: TranscriptLine[] = []
  lines.forEach((line, index) => {
    if (removed.has(index)) return
    out.push(rewritten.get(index) ?? line)
  })

  let inserted = 0
  usable.forEach((w, wi) => {
    if (groups.has(wi)) return // covered by live lines, whether or not it replaced them
    const fresh: TranscriptLine = { speaker: options.speaker, text: w.text, t: w.startMs }
    const at = out.findIndex((l) => l.t > fresh.t)
    out.splice(at === -1 ? out.length : at, 0, fresh)
    inserted += 1
  })
  return { lines: out, replaced, inserted, keptLive }
}
