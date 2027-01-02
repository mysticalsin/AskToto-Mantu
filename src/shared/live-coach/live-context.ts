import { COACH_DIGEST_MAX_CHARS } from './analysis'
import { BRIEF_QUESTION, type BriefFact, type CoachBrief } from './brief'
import { coachText } from './copy'
import type { CoachLang } from './language'
import type { CoachState } from './engine'
import type { CoachMeetingContext } from './meeting-context'
import type { CoachCue, CueLine } from './types'

/** At most one context line in this time. */
export const CONTEXT_EVERY_MS = 5 * 60_000
/** Context cue keys all start with this, so they can be told from every other cue. */
export const CONTEXT_KEY_PREFIX = 'context:'
/** A concern in the brief has a question but never a cue, so it has a key only to be marked taken. */
const objectionKey = (index: number): string => `${CONTEXT_KEY_PREFIX}objection:${index}`

/** Below every other cue type (discovery is 10), so a context line never beats a pace, clarity, commitment or close cue. */
const CONTEXT_PRIORITY = 5
const MAX_LINE_CHARS = 90
/** Shorter than this, a fact only counts as said when the words match exactly. */
const MIN_OVERLAP_CHARS = 8

interface OpenCommitment {
  key: string
  by: 'you' | 'them'
  fact: BriefFact
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const words = (text: string): string =>
  oneLine(text)
    .toLowerCase()
    .replace(/[\s.!?,;:]+$/, '')

/** The same promise said again: one wording holds the other. */
function overlaps(said: string, fact: string): boolean {
  if (said === fact) return true
  if (said.length < MIN_OVERLAP_CHARS || fact.length < MIN_OVERLAP_CHARS) return false
  return said.includes(fact) || fact.includes(said)
}

/**
 * The commitments in the brief that nobody has said yet on this call: yours first, then theirs, in brief order. A
 * third person's promise is never one (it is not ours to ask about).
 */
function openCommitments(brief: CoachBrief, state: CoachState): OpenCommitment[] {
  const said = state.captures.filter((c) => c.kind === 'commitment').map((c) => words(c.text))
  const all: OpenCommitment[] = brief.commitments.flatMap(({ by, fact }, i) =>
    by === 'other' ? [] : [{ key: `${CONTEXT_KEY_PREFIX}${i}`, by, fact }]
  )
  return [...all.filter((c) => c.by === 'you'), ...all.filter((c) => c.by === 'them')].filter(
    (c) => !said.some((s) => overlaps(s, words(c.fact.text)))
  )
}

/** Keys of the cues already shown, waiting or on screen: a context line is never made twice. */
function takenKeys(state: CoachState): Set<string> {
  const { visible, queue, seenKeys } = state.arbiter
  return new Set([...seenKeys, ...queue.map((c) => c.key), ...(visible ? [visible.key] : [])])
}

function lineFor({ by, fact }: OpenCommitment, lang?: CoachLang): CueLine {
  const table = coachText(lang).context
  const copy = table[by]
  const room = MAX_LINE_CHARS - copy.why.replace('{text}', '').length
  const text = oneLine(fact.text)
  const shown = text.length > room ? `${text.slice(0, room - 3).trimEnd()}...` : text
  return { chip: table.chip, say: copy.say, why: copy.why.replace('{text}', () => shown) }
}

function nextContext(brief: CoachBrief | null, state: CoachState): { key: string; line: CueLine } | null {
  if (!brief || state.status !== 'on') return null
  const taken = takenKeys(state)
  const pick = openCommitments(brief, state).find((c) => !taken.has(c.key))
  return pick ? { key: pick.key, line: lineFor(pick, state.lang) } : null
}

/**
 * The one line the brief may add during a call: the first open commitment that has not been said or offered, from
 * fixed templates. Null with no brief and while the coach is not on, which is the case without a recorded yes.
 */
export function contextLine(brief: CoachBrief | null, state: CoachState): CueLine | null {
  return nextContext(brief, state)?.line ?? null
}

/**
 * The brief's own question for the first open commitment whose line has not been offered, then for the first concern
 * not yet used. It is the fixed-template question built for that one fact, never new wording and never a search of the
 * question list for the fact's words.
 */
export function contextQuestion(brief: CoachBrief | null, state: CoachState): string | null {
  if (!brief || state.status !== 'on') return null
  const taken = takenKeys(state)
  for (const c of openCommitments(brief, state)) {
    if (taken.has(c.key)) continue
    const question = BRIEF_QUESTION[c.by](c.fact)
    if (brief.questions.includes(question)) return question
  }
  for (const [i, concern] of brief.objections.entries()) {
    if (taken.has(objectionKey(i))) continue
    const question = BRIEF_QUESTION.objection(concern)
    if (brief.questions.includes(question)) return question
  }
  return null
}

/** Every context key the brief could make: one per commitment, then one per concern. */
export function contextKeysOf(brief: CoachBrief | null): string[] {
  if (!brief) return []
  return [
    ...brief.commitments.map((_, i) => `${CONTEXT_KEY_PREFIX}${i}`),
    ...brief.objections.map((_, i) => objectionKey(i))
  ]
}

/**
 * Counts these context keys as offered when the arbiter no longer holds them (turned away, or let go stale in the
 * queue), so the line is not made again and its question moves on. Keys it still holds are left alone.
 */
export function markContextTaken(state: CoachState, keys: Iterable<string>): CoachState {
  const held = takenKeys(state)
  const lost = [...new Set(keys)].filter((k) => !held.has(k))
  if (lost.length === 0) return state
  return { ...state, arbiter: { ...state.arbiter, seenKeys: [...state.arbiter.seenKeys, ...lost] } }
}

/** The context line as a low-priority arbiter cue, or null while the last one is under five minutes old. */
export function contextOffer(
  brief: CoachBrief | null,
  state: CoachState,
  nowMs: number,
  lastOfferedAtMs: number
): CoachCue | null {
  if (nowMs - lastOfferedAtMs < CONTEXT_EVERY_MS) return null
  const next = nextContext(brief, state)
  if (!next) return null
  return {
    id: next.key,
    // The arbiter's own type for an optional nudge, so a person's two Skips mute this line too.
    type: 'discovery',
    key: next.key,
    ...next.line,
    createdAtMs: nowMs,
    evidenceT: null,
    priority: CONTEXT_PRIORITY
  }
}

const OWNER_LABEL = { you: 'You promised', them: 'They promised' } as const

/**
 * The company and the open commitments as short lines of plain data for the model check. Only these two parts of the
 * brief: no people, concerns, news, CRM facts or sources. Whole lines only, within the cap.
 */
export function briefDigest(brief: CoachBrief | null): string | null {
  if (!brief) return null
  const lines = [
    ...(brief.company ? [`Company: ${oneLine(brief.company)}`] : []),
    // A third person's promise is for the screen only: their name is never sent to the model.
    ...brief.commitments.flatMap(({ by, fact }) =>
      by === 'other' ? [] : [`${OWNER_LABEL[by]}: ${oneLine(fact.text)}`]
    )
  ]
  const kept: string[] = []
  let size = 0
  for (const line of lines) {
    const next = size + line.length + (kept.length > 0 ? 1 : 0)
    if (next > COACH_DIGEST_MAX_CHARS) break
    kept.push(line)
    size = next
  }
  return kept.length > 0 ? kept.join('\n') : null
}

/** Strips ASCII control characters, leading `>` quote prefixes on any line, and collapses whitespace cleanly. */
function cleanBriefText(text: string): string {
  const withoutControl = Array.from(text, (ch) => {
    const code = ch.charCodeAt(0)
    if (code === 10 || code === 13) return ch
    if (code < 32 || code === 127) return ' '
    return ch
  }).join('')
  return withoutControl
    .split(/\r?\n/)
    .map((segment) => segment.replace(/^\s*>+\s*/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function contextFactLines(meetingContext: Extract<CoachMeetingContext, { kind: 'ready' }>): {
  company: string
  lines: string[]
} {
  const company = cleanBriefText(meetingContext.company)
  const sections: { label: string; text: string }[] = []

  const people = meetingContext.people
    .map((person) => {
      const name = cleanBriefText(person.name)
      if (!name) return ''
      const role = person.role ? cleanBriefText(person.role) : ''
      return role ? `${name} (${role})` : name
    })
    .filter(Boolean)
  if (people.length > 0) sections.push({ label: 'Account People', text: people.join(', ') })

  const deals = meetingContext.deals
    .map((deal) => {
      const name = cleanBriefText(deal.name)
      if (!name) return ''
      const stage = cleanBriefText(deal.stage)
      return stage ? `${name} (${stage})` : name
    })
    .filter(Boolean)
  if (deals.length > 0) sections.push({ label: 'Open Deals', text: deals.join(', ') })

  const meetings = meetingContext.meetings
    .map((meeting) => {
      const date = cleanBriefText(meeting.date)
      const recap = cleanBriefText(meeting.recap)
      const followUps = meeting.followUps.map(cleanBriefText).filter(Boolean)
      if (!recap && followUps.length === 0) return ''
      const head = date && recap ? `${date}: ${recap}` : recap || date
      return followUps.length > 0 ? `${head}; open follow-ups: ${followUps.join(', ')}` : head
    })
    .filter(Boolean)
  if (meetings.length > 0) sections.push({ label: 'Previous Meetings', text: meetings.join(' | ') })

  const wins = meetingContext.wins
    .map((win) => {
      const text = cleanBriefText(win.text)
      if (!text) return ''
      const source = cleanBriefText(win.source)
      return source ? `${text} (${source})` : text
    })
    .filter(Boolean)
  if (wins.length > 0) sections.push({ label: 'Reference Wins', text: wins.join(' | ') })

  const news = meetingContext.news
    .map((item) => {
      const text = cleanBriefText(item.text)
      if (!text) return ''
      const meta = [cleanBriefText(item.source), item.date ? cleanBriefText(item.date) : ''].filter(Boolean).join(', ')
      return meta ? `${text} (${meta})` : text
    })
    .filter(Boolean)
  if (news.length > 0) sections.push({ label: 'Recent News', text: news.join(' | ') })

  const lines: string[] = []
  if (company) lines.push(`Account: ${company}`)
  for (const [index, section] of sections.slice(0, 6).entries()) {
    lines.push(`[C${index + 1}] (${section.label}) ${section.text}`)
  }
  return { company, lines }
}

/**
 * Composes the bounded plain-data brief sent to the Coach model check: live `CoachMeetingContext` (Account header +
 * `[C1]..[C6]` structured context facts) followed by any non-duplicate lines from `briefDigest(brief)`.
 */
export function composeCoachBrief(
  brief: CoachBrief | null,
  meetingContext: CoachMeetingContext | null,
  maxChars: number = COACH_DIGEST_MAX_CHARS
): string {
  if (maxChars <= 0) return ''
  const contextBlock = meetingContext?.kind === 'ready' ? contextFactLines(meetingContext) : { company: '', lines: [] }
  const accountLower = contextBlock.company.toLowerCase()
  const seen = new Set<string>(contextBlock.lines.map((line) => line.toLowerCase()))

  const digest = briefDigest(brief)
  const extraLines: string[] = []
  if (digest) {
    for (const raw of digest.split('\n')) {
      const line = cleanBriefText(raw)
      if (!line) continue
      const lower = line.toLowerCase()
      if (accountLower && lower === `company: ${accountLower}`) continue
      if (seen.has(lower)) continue
      seen.add(lower)
      extraLines.push(line)
    }
  }

  const kept: string[] = []
  let size = 0
  const appendLine = (line: string, allowTruncate: boolean): void => {
    const sep = kept.length > 0 ? 1 : 0
    const remaining = maxChars - size - sep
    if (remaining <= 0) return
    if (line.length <= remaining) {
      kept.push(line)
      size += sep + line.length
      return
    }
    if (allowTruncate && remaining >= 24) {
      const clipped = `${line.slice(0, remaining - 3).trimEnd()}...`
      kept.push(clipped)
      size += sep + clipped.length
    }
  }

  for (const line of contextBlock.lines) appendLine(line, true)
  for (const line of extraLines) appendLine(line, false)
  return kept.join('\n')
}
