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
 * A live line's `t` is when it was written, which can be long after its audio on a slow computer. A line therefore
 * belongs first to the window that holds its words (careful-align.ts); only a line whose words are in no window is
 * placed by time, after taking off the delay its neighbours show.
 */
import { carefulTokens, findLineWords, MAX_WRITE_LAG_MS, type CarefulToken } from './careful-align'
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

/** Live decode plus commit delay when nothing shows a longer one. */
const COMMIT_LAG_MS = 4_000
/** How late the other channel may have written the same words. */
const ECHO_LAG_MS = 60_000

function repeatsOtherChannel(
  lines: readonly TranscriptLine[],
  window: CarefulWindow,
  speaker: TranscriptLine['speaker']
): boolean {
  const from = window.startMs - COMMIT_LAG_MS
  const to = window.endMs + ECHO_LAG_MS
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

  // Every careful word in order, with each window's token range.
  const tokens: CarefulToken[] = []
  const first: number[] = []
  const windowOf: number[] = []
  usable.forEach((w, wi) => {
    first.push(tokens.length)
    for (const token of carefulTokens(w.text)) {
      tokens.push(token)
      windowOf.push(wi)
    }
  })
  first.push(tokens.length)

  const channel = lines.flatMap((line, index) => (line.speaker === options.speaker && !line.provisional ? [index] : []))
  const home = new Map<number, number>()
  const lag = new Map<number, number>()
  const placedByWords = new Map<number, number[]>()
  const heard = new Set<number>()
  let next = 0
  let low = 0
  let high = 0
  for (const index of channel) {
    const { t, text } = lines[index]
    while (high < usable.length && usable[high].startMs <= t + 1_000) high++
    while (low < usable.length && usable[low].endMs + MAX_WRITE_LAG_MS < t) low++
    const match = findLineWords(text, tokens, { low: first[low], high: first[high], next })
    if (!match) continue
    const votes = new Map<number, number>()
    for (const token of match.at) {
      heard.add(token)
      votes.set(windowOf[token], (votes.get(windowOf[token]) ?? 0) + 1)
    }
    const [wi] = [...votes].reduce((a, b) => (b[1] > a[1] ? b : a))
    const last = match.at[match.at.length - 1]
    home.set(index, wi)
    placedByWords.set(index, match.at)
    lag.set(index, Math.max(0, t - usable[windowOf[last]].endMs))
    next = last + 1
  }

  // A line that runs across two windows takes its own words with it, so none is written twice. One shared word at
  // a boundary stays where the careful pass put it, unless that window has no line of its own to carry it.
  const spokenFor = new Set(home.values())
  const cut = [...first]
  for (const [index, at] of placedByWords) {
    const wi = home.get(index) as number
    const before = at.filter((token) => token < first[wi])
    const after = at.filter((token) => token >= first[wi + 1])
    if (before.length > 1 || (before.length === 1 && !spokenFor.has(windowOf[before[0]]))) {
      cut[wi] = Math.min(cut[wi], before[0])
    }
    if (after.length > 1 || (after.length === 1 && !spokenFor.has(windowOf[after[0]]))) {
      cut[wi + 1] = Math.max(cut[wi + 1], after[after.length - 1] + 1)
    }
  }
  for (let i = 1; i < cut.length; i++) cut[i] = Math.max(cut[i], cut[i - 1])

  // A line the words did not place (misheard, or too short) goes by time, into a window that still has room for it.
  const room = usable.map((_, wi) => {
    let free = 0
    for (let token = cut[wi]; token < cut[wi + 1]; token++) if (!heard.has(token)) free++
    return free
  })
  const delays = channel.map((index) => lag.get(index))
  channel.forEach((index, position) => {
    const line = lines[index]
    if (home.has(index) || line.speech) return
    const delay =
      delays
        .slice(0, position)
        .reverse()
        .find((d) => d !== undefined) ?? delays.slice(position).find((d) => d !== undefined)
    const spokenBy = line.t - (delay ?? 0)
    let best = -1
    let bestGap = Infinity
    usable.forEach((w, wi) => {
      if (spokenBy < w.startMs || spokenBy > w.endMs + COMMIT_LAG_MS) return
      const gap = Math.abs(spokenBy - w.endMs)
      if (gap < bestGap) {
        best = wi
        bestGap = gap
      }
    })
    const words = wordCount(line.text)
    if (best < 0 || room[best] * 2 < Math.min(words, cut[best + 1] - cut[best])) return
    home.set(index, best)
    room[best] = Math.max(0, room[best] - words)
  })

  const textOf = (wi: number, skip?: ReadonlySet<number>): string =>
    tokens
      .slice(cut[wi], cut[wi + 1])
      .flatMap((token, i) => (skip?.has(cut[wi] + i) ? [] : [token.raw]))
      .join(' ')

  const rewritten = new Map<number, TranscriptLine>()
  const removed = new Set<number>()
  let replaced = 0
  let keptLive = 0
  usable.forEach((_, wi) => {
    const members = channel.filter((index) => home.get(index) === wi && !lines[index].speech)
    if (members.length === 0) return
    const text = textOf(wi)
    const liveWords = members.reduce((n, index) => n + wordCount(lines[index].text), 0)
    if (!text || (liveWords >= MIN_WORDS_TO_COMPARE && wordCount(text) < MIN_WORD_RATIO * liveWords)) {
      keptLive += 1
      return
    }
    const [head, ...rest] = members
    rewritten.set(head, { ...lines[head], text })
    for (const index of rest) removed.add(index)
    replaced += members.length
  })

  const out: TranscriptLine[] = []
  const placed: number[] = [] // the window of each output line, -1 when it has none on this channel
  lines.forEach((line, index) => {
    if (removed.has(index)) return
    out.push(rewritten.get(index) ?? line)
    placed.push(home.get(index) ?? -1)
  })

  let inserted = 0
  const covered = new Set(home.values())
  usable.forEach((w, wi) => {
    if (covered.has(wi)) return // live lines hold it, whether or not it replaced them
    const text = textOf(wi, heard)
    if (!text) return
    // After the lines of earlier windows and before those of later ones, whatever their written times say.
    const after = placed.reduce((end, p, i) => (p >= 0 && p < wi ? i + 1 : end), 0)
    const before = placed.findIndex((p) => p > wi)
    const end = before === -1 ? out.length : Math.max(after, before)
    let at = after
    while (at < end && out[at].t <= w.startMs) at++
    // Saved clocks must never go back: the reader takes that for the next day.
    const t = Math.min(Math.max(w.startMs, out[at - 1]?.t ?? w.startMs), out[at]?.t ?? Infinity)
    out.splice(at, 0, { speaker: options.speaker, text, t })
    placed.splice(at, 0, wi)
    inserted += 1
  })
  return { lines: out, replaced, inserted, keptLive }
}
