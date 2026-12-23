/**
 * A fact corrected later in the same meeting must not be kept in its old form ("on the 5th ... no, the 12th",
 * "I'll send it, actually Sam will", "approved ... on hold after all"). No model: it reads the speaker lines, so it
 * judges the cheap and the step-up reading alike. A clear correction replaces the old value; anything else marks the
 * fact unconfirmed, the same AMBIGUOUS confidence an unproven amount gets, and says so in its text.
 *
 * It only sees dates, weekdays, months, percentages, counts, amounts, takeovers of a promise and reversals.
 */
import type { MeetingExtraction } from '@shared/brain'
import { alignQuote, extractNumerals } from '@shared/grounding'
import { UNCONFIRMED } from '@shared/unconfirmed'
import {
  findCorrections,
  fold,
  mentionsIn,
  MONTHS,
  WEEKDAYS,
  readingSteps,
  type Correction,
  type Mention,
  type Reading
} from './later-mentions'
import type { Steps } from './in-steps'

export { UNCONFIRMED }

/** The later value, written the way the old one was: same language, same capital, an ordinal stays an ordinal. */
function written(next: Mention, old: Mention): string {
  const names = old.kind === 'month' ? MONTHS : old.kind === 'weekday' ? WEEKDAYS : null
  if (names) {
    const language = names[old.key - 1].indexOf(fold(old.raw))
    const word = names[next.key - 1][language] ?? next.raw
    return /^\p{Lu}/u.test(old.raw) ? word[0].toUpperCase() + word.slice(1) : word
  }
  if (!/^\d/.test(old.raw)) return next.raw
  if (old.kind === 'money') {
    const said = extractNumerals(next.raw)[0]?.value
    if (said !== undefined && said * (old.scale ?? 1) === next.key) return next.raw
    const n = next.key / (old.scale ?? 1)
    return /,\d{3}/.test(old.raw) ? n.toLocaleString('en-US') : String(n)
  }
  if (old.kind !== 'day' || !/\D/.test(old.raw)) return String(next.key)
  const n = next.key
  const suffix = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${suffix}`
}

const sameValue = (m: Mention, old: Mention): boolean =>
  m.key === old.key && (m.kind === old.kind || m.kind === 'num') && (!m.noun || !old.noun || m.noun === old.noun)

/** Where a field still says the old value, unless it already says the later one too. */
function stale(field: string, c: Correction): Mention | undefined {
  if (!c.old || !c.next) return undefined
  const found = mentionsIn(field)
  // "grew from 18 to 25" already says it, whatever language the noun is in.
  if (found.some((m) => m.key === c.next!.key)) return undefined
  return found.find((m) => sameValue(m, c.old!))
}

function foldedLines(r: Reading): { folded: string[]; at: Map<string, number> } {
  let memo = seen.get(r)
  if (!memo) seen.set(r, (memo = { folded: r.lines.map(fold), at: new Map() }))
  return memo
}

const contentShared = (r: Reading, a: string, b: string): number => {
  const other = new Set(r.content(b))
  return r.content(a).filter((w) => other.has(w)).length
}

/** Per reading: its folded lines, and where each quote was found. A long meeting has thousands of lines. */
const seen = new WeakMap<Reading, { folded: string[]; at: Map<string, number> }>()

/** Where a quote was said: the first speaker line that holds it, or -1. */
function lineOf(r: Reading, quote: string): number {
  if (!quote) return -1
  const memo = foldedLines(r)
  let found = memo.at.get(quote)
  if (found !== undefined) return found
  // The exact words first. Aligning is slow, so only lines holding most of the quote's words are aligned:
  // a match needs 85 percent of them.
  const wanted = fold(quote)
  found = memo.folded.findIndex((l) => l.includes(wanted))
  if (found < 0) {
    const words = wanted.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    const near = (line: string): boolean => words.filter((w) => line.includes(w)).length >= words.length * 0.7
    found = memo.folded.findIndex((l, i) => near(l) && !!alignQuote(quote, r.lines[i]))
  }
  memo.at.set(quote, found)
  return found
}

/** The fact and the correction are about the same thing: its quote is one of the two statements, or its words are. */
function linked(r: Reading, c: Correction, text: string, quote: string): boolean {
  const at = lineOf(r, quote)
  // The correction's own line may repeat words first said earlier, so it counts when it holds them exactly.
  return (
    (at >= 0 && (at === c.oldLine || at === c.line || foldedLines(r).folded[c.line].includes(fold(quote)))) ||
    contentShared(r, text, c.oldText) >= 2
  )
}

interface Fact {
  text: string
  quote: string
  due: string
  by?: string
  unconfirmed: boolean
}

function takenBack(r: Reading, fact: Fact): boolean {
  if (!fact.quote || !r.reversals.length) return false
  const at = lineOf(r, fact.quote)
  const about = `${fact.text} ${fact.quote}`
  return r.reversals.some((v) => {
    if (at < 0 || at > v.line || r.isReversal(about)) return false
    // The words actually spoken, not the model's paraphrase of them: a word it added must not tie the two together.
    const shared = contentShared(r, fact.quote, v.text)
    if (shared >= 2) return true
    return r.isApproval(about) && (shared >= 1 || (v.line - at <= 3 && r.content(v.text).length <= 1))
  })
}

function settleFact(r: Reading, fact: Fact): Fact {
  let out = fact
  for (const c of r.corrections) {
    if (!linked(r, c, out.text, out.quote)) continue
    const inText = stale(out.text, c)
    const inDue = stale(out.due, c)
    if (!inText && !inDue) continue
    if (!c.certain) return { ...out, unconfirmed: true }
    const put = (field: string, m: Mention | undefined): string =>
      m ? field.slice(0, m.start) + written(c.next!, m) + field.slice(m.end) : field
    out = { ...out, text: put(out.text, inText), due: put(out.due, inDue), quote: r.lines[c.line] }
  }
  if (out.by !== undefined && r.takeovers.length) {
    const at = lineOf(r, out.quote)
    for (const t of r.takeovers) {
      if (at < 0 || at > t.line || t.line - at > 2 || !r.isFirstPerson(r.lines[at])) continue
      const owner = fold(out.by ?? '')
      if (owner.split(' ').includes(fold(t.name).split(' ')[0])) continue
      if (t.object.length && !t.object.some((w) => r.content(`${out.text} ${out.quote}`).includes(w))) continue
      const known = r.names.filter((n) => fold(n).split(' ').includes(fold(t.name).split(' ')[0]))
      out = known.length === 1 ? { ...out, by: known[0] } : { ...out, unconfirmed: true }
    }
  }
  return takenBack(r, out) ? { ...out, unconfirmed: true } : out
}

const marked = (text: string): string => (text.endsWith(UNCONFIRMED) ? text : text + UNCONFIRMED)

function* settleStatements<T extends { statement: string; quote: string; confidence: string }>(
  r: Reading,
  items: T[]
): Steps<T[]> {
  const out: T[] = []
  for (const s of items) {
    yield
    out.push(settleStatement(r, s))
  }
  return out
}

function settleStatement<T extends { statement: string; quote: string; confidence: string }>(r: Reading, s: T): T {
  if (s.statement.endsWith(UNCONFIRMED)) return s
  const f = settleFact(r, { text: s.statement, quote: s.quote, due: '', unconfirmed: false })
  if (f.unconfirmed) return { ...s, statement: marked(f.text), confidence: 'AMBIGUOUS' }
  return f.text === s.statement ? s : { ...s, statement: f.text, quote: f.quote }
}

const NUMERIC_KINDS: Record<string, Mention['kind'][]> = {
  amount: ['money', 'num'],
  percent: ['percent'],
  date: ['day'],
  headcount: ['count', 'num']
}

/** The correction that replaces this bare number of the given kind, if any. */
function supersededNumber(r: Reading, value: number, kinds: Mention['kind'][], quote: string): Correction | undefined {
  return r.corrections.find(
    (c) =>
      c.old &&
      c.next &&
      c.old.key === value &&
      c.next.key !== value &&
      kinds.includes(c.old.kind) &&
      linked(r, c, quote, quote)
  )
}

/** True when a stated value (a close date, a deal amount) was corrected later in the meeting. */
export function correctedLater(value: string | number, quote: string, preparedText: string): boolean {
  const r = findCorrections(preparedText)
  if (typeof value === 'number') return !!supersededNumber(r, value, ['money', 'num'], quote)
  return r.corrections.some((c) => linked(r, c, quote, quote) && !!stale(value, c))
}

/** The reading with every fact that a later statement contradicts replaced or marked unconfirmed. */
export function* settleLater(x: MeetingExtraction, preparedText: string): Steps<MeetingExtraction> {
  const r = yield* readingSteps(
    preparedText,
    x.people.map((p) => p.name)
  )
  if (!r.corrections.length && !r.takeovers.length && !r.reversals.length) return x
  const settleCommitment = (c: MeetingExtraction['commitments'][number]): typeof c => {
    if (c.text.endsWith(UNCONFIRMED)) return c
    const f = settleFact(r, {
      text: c.text,
      quote: c.quote,
      due: c.due_hint,
      by: c.by,
      unconfirmed: false
    })
    const next = { ...c, text: f.text, quote: f.quote, due_hint: f.due, by: f.by ?? c.by }
    return f.unconfirmed ? { ...next, text: marked(next.text), confidence: 'AMBIGUOUS' as const } : next
  }
  const commitments: MeetingExtraction['commitments'] = []
  for (const c of x.commitments) {
    yield
    commitments.push(settleCommitment(c))
  }
  const settleNumber = (n: MeetingExtraction['numeric_facts'][number]): typeof n => {
    const c = supersededNumber(r, n.value, NUMERIC_KINDS[n.kind] ?? [], n.quote)
    if (!c) return n
    if (!c.certain) return { ...n, confidence: 'AMBIGUOUS' as const }
    return { ...n, value: c.next!.key, quote: r.lines[c.line] }
  }
  const numeric_facts: MeetingExtraction['numeric_facts'] = []
  for (const n of x.numeric_facts) {
    yield
    numeric_facts.push(settleNumber(n))
  }
  let deal = x.deal
  const amount = deal?.amount
  const c = amount && supersededNumber(r, amount.value, ['money', 'num'], amount.quote)
  if (deal && amount && c?.certain)
    deal = { ...deal, amount: { ...amount, value: c.next!.key, quote: r.lines[c.line] } }
  return {
    ...x,
    deal,
    commitments,
    numeric_facts,
    signals: yield* settleStatements(r, x.signals),
    missed_signals: yield* settleStatements(r, x.missed_signals)
  }
}
