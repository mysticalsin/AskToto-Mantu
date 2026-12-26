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
 * placed by time, after taking off the delay its neighbours show. One version of a sentence is saved, never two, and
 * words never move to another speaker. The merge runs in the app's main process, so it pauses often.
 */
import { type Breathe, carefulTokens, findLineWords, MAX_WRITE_LAG_MS, type CarefulToken } from './careful-align'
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
/** Longest stretch of work before the event loop gets a turn, and the most lines handled without one. */
const SLICE_MS = 12
const LINES_PER_SLICE = 50
/** With no delay known, a line this long that time alone placed must share some words with its window. */
const TIMED_MIN_WORDS = 4
const TIMED_MIN_SHARE = 0.15
/** Unplaced live words that are enough to mean a careful window may already be on screen. */
const BLOCKING_WORDS = 3

function createSlicer(pause: () => Promise<void>): { breathe: Breathe; step: Breathe } {
  let since = performance.now()
  let steps = 0
  const rest = (): Promise<void> =>
    pause().then(() => {
      since = performance.now()
      steps = 0
    })
  const breathe: Breathe = () => (performance.now() - since < SLICE_MS ? null : rest())
  return { breathe, step: () => (++steps < LINES_PER_SLICE ? breathe() : rest()) }
}

const tidy = (windows: readonly CarefulWindow[]): CarefulWindow[] =>
  windows
    .map((w) => ({ ...w, text: w.text.trim() }))
    .filter((w) => w.text !== '' && w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs)

/**
 * The same words already stored on the other channel. A line written within a few seconds counts as is. A later one
 * counts only when the other channel's own audio holds these words at this time, which shows it was written late:
 * someone reading a sentence back afterwards is a second utterance and stays.
 */
async function repeatsOtherChannel(
  lines: readonly TranscriptLine[],
  window: CarefulWindow,
  speaker: TranscriptLine['speaker'],
  otherWindows: readonly CarefulWindow[],
  breathe: Breathe
): Promise<boolean> {
  const from = window.startMs - COMMIT_LAG_MS
  const soon = window.endMs + COMMIT_LAG_MS
  const echoes = (line: TranscriptLine): boolean =>
    line.speaker !== speaker && !line.provisional && line.text !== '' && isLoopbackBleed(line.text, window.text)
  if (lines.some((line) => line.t >= from && line.t <= soon && echoes(line))) return true
  const tokens = otherWindows.filter((w) => w.endMs >= from && w.startMs <= soon).flatMap((w) => carefulTokens(w.text))
  if (tokens.length === 0) return false
  const range = { low: 0, high: tokens.length, next: 0, anywhere: true }
  const there = await findLineWords(window.text, tokens, range, breathe)
  if (there === null || there === 'too-costly') return false
  return lines.some((line) => line.t > soon && line.t <= window.endMs + MAX_WRITE_LAG_MS && echoes(line))
}

/** Lines of one window in order, cut wherever the speaker's name or its state changes. */
function speakerRuns(lines: readonly TranscriptLine[], members: readonly number[]): number[][] {
  const runs: number[][] = []
  let previous: string | undefined
  for (const index of members) {
    const key = JSON.stringify([lines[index].name ?? '', lines[index].nameState ?? ''])
    if (key === previous) runs[runs.length - 1].push(index)
    else runs.push([index])
    previous = key
  }
  return runs
}

/**
 * Where each speaker's words start and end among the careful tokens, or null when that is unsure. A boundary is
 * sure only when the last word of one speaker and the first word of the next are matched, side by side.
 */
function runBounds(
  runs: readonly number[][],
  lines: readonly TranscriptLine[],
  tokens: readonly CarefulToken[],
  placedByWords: ReadonlyMap<number, number[]>,
  from: number,
  to: number
): number[] | null {
  const bounds = [from]
  for (let r = 1; r < runs.length; r++) {
    const before = runs[r - 1][runs[r - 1].length - 1]
    const after = runs[r][0]
    const end = placedByWords.get(before)?.at(-1)
    const start = placedByWords.get(after)?.[0]
    if (end === undefined || start !== end + 1 || start <= bounds[r - 1] || start >= to) return null
    if (tokens[end].norm !== carefulTokens(lines[before].text).at(-1)?.norm) return null
    if (tokens[start].norm !== carefulTokens(lines[after].text)[0]?.norm) return null
    bounds.push(start)
  }
  bounds.push(to)
  return bounds
}

export async function mergeCarefulWindows(
  lines: readonly TranscriptLine[],
  windows: readonly CarefulWindow[],
  options: {
    speaker: TranscriptLine['speaker']
    /** The other channel's careful windows, when it was recorded too. */
    otherWindows?: readonly CarefulWindow[]
    pause?: () => Promise<void>
  }
): Promise<CarefulMerge> {
  const { breathe, step } = createSlicer(options.pause ?? (() => new Promise<void>((done) => setTimeout(done, 0))))
  const other = tidy(options.otherWindows ?? [])
  const unheard = async (list: readonly CarefulWindow[]): Promise<CarefulWindow[]> => {
    const kept: CarefulWindow[] = []
    for (const w of list) {
      const wait = step()
      if (wait) await wait
      if (!(await repeatsOtherChannel(lines, w, options.speaker, other, breathe))) kept.push(w)
    }
    return kept
  }
  // Stitch after the raw check. A previous-window tail can hide an echo the raw text did not match.
  const usable = await unheard(dedupeCarefulWindowTexts(await unheard(tidy(windows))))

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
  const costly = new Set<number>()
  let next = 0
  let low = 0
  let high = 0
  for (const index of channel) {
    const { t, text } = lines[index]
    while (high < usable.length && usable[high].startMs <= t + 1_000) high++
    while (low < usable.length && usable[low].endMs + MAX_WRITE_LAG_MS < t) low++
    const wait = step()
    if (wait) await wait
    const match = await findLineWords(text, tokens, { low: first[low], high: first[high], next }, breathe)
    if (match === 'too-costly') costly.add(index)
    if (match === null || match === 'too-costly') continue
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
  // The delay of the nearest earlier line the words placed, else of the nearest later one.
  const delays = channel.map((index) => lag.get(index))
  for (let i = 1; i < delays.length; i++) delays[i] ??= delays[i - 1]
  for (let i = delays.length - 2; i >= 0; i--) delays[i] ??= delays[i + 1]
  const keepLive = new Set<number>()
  // With no line of the channel matched there is no delay to go by: note what time alone moved where.
  const onTimeAlone = new Map<number, string[]>()
  for (const [position, index] of channel.entries()) {
    const line = lines[index]
    if (home.has(index) || line.speech) continue
    const wait = step()
    if (wait) await wait
    const spokenBy = line.t - (delays[position] ?? 0)
    // A line written at the very start of a window is one an earlier pass added for it.
    let best = usable.findIndex((w) => w.startMs === line.t)
    let bestGap = best < 0 ? Infinity : -1
    usable.forEach((w, wi) => {
      if (spokenBy < w.startMs || spokenBy > w.endMs + COMMIT_LAG_MS) return
      const gap = Math.abs(spokenBy - w.endMs)
      if (gap < bestGap) {
        best = wi
        bestGap = gap
      }
    })
    const words = wordCount(line.text)
    if (best < 0 || room[best] * 2 < Math.min(words, cut[best + 1] - cut[best])) continue
    home.set(index, best)
    if (delays[position] === undefined) onTimeAlone.set(best, [...(onTimeAlone.get(best) ?? []), line.text])
    room[best] = Math.max(0, room[best] - words)
    // Its words were never searched to the end, so nothing is rewritten around it.
    if (costly.has(index)) keepLive.add(best)
  }
  // Lines that share next to nothing with the window (another language, other speech) are not rewritten by it.
  for (const [wi, texts] of onTimeAlone) {
    // A short line shares no word with its rewrite often enough to say nothing.
    const words = texts.map(carefulTokens).flatMap((line) => (line.length < TIMED_MIN_WORDS ? [] : line))
    const there = new Set(tokens.slice(cut[wi], cut[wi + 1]).map((token) => token.norm))
    if (words.filter((word) => there.has(word.norm)).length < words.length * TIMED_MIN_SHARE) keepLive.add(wi)
  }

  const textOf = (wi: number, skip?: ReadonlySet<number>): string =>
    tokens
      .slice(cut[wi], cut[wi + 1])
      .flatMap((token, i) => (skip?.has(cut[wi] + i) ? [] : [token.raw]))
      .join(' ')

  const rewritten = new Map<number, TranscriptLine>()
  const removed = new Set<number>()
  let replaced = 0
  let keptLive = 0
  const membersOf = usable.map((): number[] => [])
  for (const index of channel) {
    const wi = home.get(index)
    if (wi !== undefined && !lines[index].speech) membersOf[wi].push(index)
  }
  for (const [wi, members] of membersOf.entries()) {
    if (members.length === 0) continue
    const runs = speakerRuns(lines, members)
    const bounds =
      runs.length === 1 ? [cut[wi], cut[wi + 1]] : runBounds(runs, lines, tokens, placedByWords, cut[wi], cut[wi + 1])
    if (!bounds || keepLive.has(wi)) {
      keptLive += 1
      continue
    }
    for (const [r, run] of runs.entries()) {
      const slice = tokens.slice(bounds[r], bounds[r + 1])
      const text = slice.map((token) => token.raw).join(' ')
      const liveWords = run.reduce((n, index) => n + wordCount(lines[index].text), 0)
      if (!text || (liveWords >= MIN_WORDS_TO_COMPARE && slice.length < MIN_WORD_RATIO * liveWords)) {
        keptLive += 1
        continue
      }
      const [head, ...rest] = run
      rewritten.set(head, { ...lines[head], text })
      for (const index of rest) removed.add(index)
      replaced += run.length
    }
  }

  // A live line that was placed nowhere may hold what a window says. It can only belong to a window between those of
  // its neighbours that the words placed, and only to one that had started when it was written.
  const ceilings: number[] = []
  for (let i = channel.length - 1, ceiling = Infinity; i >= 0; i--) {
    ceilings[i] = ceiling
    if (placedByWords.has(channel[i])) ceiling = home.get(channel[i]) as number
  }
  const unplaced: { from: number; to: number; t: number; words: number }[] = []
  for (let i = 0, floor = 0; i < channel.length; i++) {
    const index = channel[i]
    if (placedByWords.has(index)) floor = home.get(index) as number
    else if (!home.has(index))
      unplaced.push({ from: floor, to: ceilings[i], t: lines[index].t, words: wordCount(lines[index].text) })
  }
  const alreadyThere = (wi: number, words: number): boolean => {
    let held = 0
    for (const line of unplaced) {
      if (wi >= line.from && wi <= line.to && usable[wi].startMs <= line.t + 1_000) held += line.words
    }
    return held >= Math.max(BLOCKING_WORDS, Math.ceil(words / 2))
  }

  const out: TranscriptLine[] = []
  const placed: number[] = [] // the window of each output line, -1 when it has none on this channel
  lines.forEach((line, index) => {
    if (removed.has(index)) return
    out.push(rewritten.get(index) ?? line)
    placed.push(home.get(index) ?? -1)
  })

  let inserted = 0
  const covered = new Set(home.values())
  for (const [wi, w] of usable.entries()) {
    if (covered.has(wi)) continue // live lines hold it, whether or not it replaced them
    const wait = step()
    if (wait) await wait
    const text = textOf(wi, heard)
    if (!text || alreadyThere(wi, wordCount(text))) continue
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
  }
  return { lines: out, replaced, inserted, keptLive }
}
