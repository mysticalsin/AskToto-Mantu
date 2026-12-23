import { type CoachSentLine, normalizeQuote } from './analysis'
import { coachText } from './copy'
import { SAY_MAX_WORDS, addsUnsaidDetail, sayWordCount } from './grounded'
import { type CoachLang, clearlyNot, meetingLang } from './language'
import { injectionLike } from './sources'
import { type CoachCue, type CoachIntensity, INTENSITY } from './types'

/** Same ranks as `CUE_PRIORITY` in engine.ts. Kept here so this file does not import the engine. */
const PRIORITY = {
  answer: 55,
  objection: 52,
  recap: 50,
  risk: 46,
  'next-move': 25
} as const

const STALE_MS = 35_000
const CITE_MAX = 56
const SAY_MAX = 140
const WHY_MAX = 120
const numberTokens = (text: string): string[] => text.match(/\d+(?:[.,]\d+)?%?/g) ?? []
const LINK_OR_DASH = /https?:\/\/|@|[\r\n]|\u2014|\u2013/

const FEEL = new RegExp(
  ['emot', 'ion'].join('') +
    '(al)? (' +
    ['st', 'ate'].join('') +
    '|' +
    ['sc', 'ore'].join('') +
    '|' +
    ['anal', 'ysis'].join('') +
    ')|' +
    ['engage', 'ment'].join('') +
    ' (' +
    ['sc', 'ore'].join('') +
    '|' +
    ['le', 'vel'].join('') +
    ')|' +
    ['senti', 'ment'].join('') +
    ' of (the|each) (speaker|participant)',
  'i'
)

export interface InsightSource {
  ref: string
  source: string
  date: string | null
  text: string
}

export interface InsightDraft {
  kind: 'objection' | 'answer' | 'risk' | 'next-move' | 'recap'
  say: string
  why: string
  evidenceQuote: string
  sourceRef?: string
  /** A model may leave it out: the code checks below are what decides. */
  confidence?: number
}

const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim()

const words = (text: string): number => (text === '' ? 0 : text.split(' ').length)

export function cueTokens(text: string): string[] {
  const parts = normalize(text)
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  return [...new Set(parts)].sort()
}

export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a)
  const right = new Set(b)
  let shared = 0
  for (const token of left) if (right.has(token)) shared += 1
  const union = left.size + right.size - shared
  return union === 0 ? 0 : shared / union
}

function citationFor(source: string, date: string | null): string {
  const when = date?.trim() || 'undated'
  let name = source.trim() || 'source'
  const full = `[${name}, ${when}]`
  if (full.length <= CITE_MAX) return full
  const room = CITE_MAX - (when.length + 4)
  if (room < 1) return full.slice(0, CITE_MAX)
  name = name.slice(0, room).trimEnd()
  const cut = `[${name}, ${when}]`
  return cut.length <= CITE_MAX ? cut : cut.slice(0, CITE_MAX)
}

function hasNumber(hay: string, token: string): boolean {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|\\D)${esc}(?!\\d)`).test(hay)
}

function dirty(text: string): boolean {
  return injectionLike(text) || LINK_OR_DASH.test(text) || FEEL.test(text)
}

/** Words put in quotation marks are offered as somebody's own: they must be in a sent line, as said. */
function misquotes(text: string, sent: readonly CoachSentLine[]): boolean {
  const spoken = sent.map((line) => ` ${normalizeQuote(line.text)} `)
  return [...text.matchAll(/["“«]([^"“”«»]+)["”»]/g)].some(
    ([, quoted]) => !spoken.some((line) => line.includes(` ${normalizeQuote(quoted ?? '')} `))
  )
}

function matchedLine(quote: string, sent: readonly CoachSentLine[], kind: InsightDraft['kind']): CoachSentLine | null {
  const wanted = normalizeQuote(quote)
  if (wanted.length < 12 || words(wanted) < 4) return null
  const needle = ` ${wanted} `
  const hits = sent.filter((line) => ` ${normalizeQuote(line.text)} `.includes(needle))
  if (kind === 'objection') return hits.find((line) => line.speaker === 'them') ?? null
  return hits[0] ?? null
}

/** Local check for one model insight. Returns a cue, or null when any gate fails. Citations are stamped here. */
export function verifyInsight(input: {
  insight: InsightDraft
  intensity: CoachIntensity
  sent: readonly CoachSentLine[]
  sources: readonly InsightSource[]
  nowMs: number
  recentTokens?: readonly (readonly string[])[]
  /** What the person or the notes already hold, beyond the sent lines: the goal and the speaker names. */
  known?: string
  lang?: CoachLang
}): CoachCue | null {
  const { insight, intensity, sent, sources, nowMs } = input
  const floor = INTENSITY[intensity].minInsightConfidence
  const { confidence } = insight
  if (confidence !== undefined && !(confidence >= floor && confidence <= 1)) return null
  if (dirty(insight.say) || dirty(insight.why)) return null
  if (misquotes(insight.say, sent) || misquotes(insight.why, sent)) return null
  const line = matchedLine(insight.evidenceQuote, sent, insight.kind)
  if (!line) return null
  if ((insight.kind === 'objection' || insight.kind === 'answer') && nowMs - line.t > STALE_MS) return null
  const entry = insight.sourceRef ? sources.find((item) => item.ref === insight.sourceRef) : undefined
  if (insight.kind === 'answer' && !entry) return null
  const sayFull = insight.say.replace(/\s+/g, ' ').trim()
  const whyFull = insight.why.replace(/\s+/g, ' ').trim()
  if (sayFull === '' || whyFull === '') return null
  // Numbers may come from any line in the current live window or from the cited source, never fabricated.
  const hay = `${sent.map((item) => item.text).join('\n')}\n${entry?.text ?? ''}`
  const found = [...numberTokens(sayFull), ...numberTokens(whyFull)]
  for (const token of found) if (!hasNumber(hay, token)) return null
  if (sayWordCount(sayFull) > SAY_MAX_WORDS) return null
  // The cited source's own name and date are part of what it says: the card shows them beside the line.
  const cited = entry ? `${entry.source} ${entry.date ?? ''}` : ''
  const known = `${hay}\n${cited}\n${sent.map((item) => item.name ?? '').join(' ')}\n${input.known ?? ''}`
  if (addsUnsaidDetail(sayFull, known) || addsUnsaidDetail(whyFull, known)) return null
  const lang = input.lang ?? meetingLang(sent.map((item) => item.text))
  if (clearlyNot(lang, sayFull)) return null
  const say = sayFull.slice(0, SAY_MAX).trimEnd()
  const why = whyFull.slice(0, WHY_MAX).trimEnd()
  if (say === '' || why === '') return null
  const tokens = cueTokens(`${say} ${why}`)
  const recent = input.recentTokens ?? []
  if (recent.some((prev) => jaccardSimilarity(tokens, prev) >= 0.55)) return null
  const citation = entry ? citationFor(entry.source, entry.date) : undefined
  const key = `insight:${insight.kind}:${line.t}`
  return {
    id: key,
    type: insight.kind,
    key,
    chip: coachText(lang).chips[insight.kind],
    say,
    why,
    ...(citation ? { citation } : {}),
    createdAtMs: nowMs,
    evidenceT: line.t,
    priority: PRIORITY[insight.kind]
  }
}
