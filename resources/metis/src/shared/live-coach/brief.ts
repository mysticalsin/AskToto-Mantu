import { z } from 'zod'

/** Main tells the renderer that a brief is ready five minutes before a meeting. The payload holds only the key. */
export const BRIEF_DUE_EVENT = 'live-coach:brief-due'

export const BRIEF_MAX_QUESTIONS = 5
const MAX_COMMITMENTS = 6
const MAX_PEOPLE = 8
const MAX_OBJECTIONS = 4
const MAX_NEWS = 6
const MAX_TEXT_CHARS = 160
const MAX_SOURCE_CHARS = 120

/** Sources that already have an adapter. A slot (Companies House, an exchange, Crunchbase, PitchBook) is never news. */
const NEWS_SOURCE_IDS = new Set(['company-newsroom', 'sec-edgar', 'gdelt-news', 'publisher-feeds', 'wikipedia'])

/** One stated thing with where it came from. A fact without a source is never shown. */
export interface BriefFact {
  text: string
  source: string
  date: string | null
}

/** Whose promise it is: yours, the counterpart's, or another named person's (shown with the name, never asked about). */
export type CommitmentOwner = 'you' | 'them' | 'other'

export interface CoachBrief {
  meetingKey: string
  company: string | null
  refreshedAtMs: number
  lastMeeting: BriefFact | null
  commitments: { by: CommitmentOwner; fact: BriefFact }[]
  people: { name: string; role: string | null }[]
  objections: BriefFact[]
  competitors: string[]
  news: BriefFact[]
  crm: BriefFact[]
  questions: string[]
}

/** An empty brief may name the meeting, its start, and a company the notes already had. It never adds people or news. */
export type BriefEmpty = {
  kind: 'empty'
  title?: string
  startMs?: number
  company?: string
}
export type BriefResult = { kind: 'ready'; brief: CoachBrief } | BriefEmpty | { kind: 'unavailable' }

/** What the brain gives the brief before the rules below are applied. Already limited to the owner and non-confidential. */
export interface BriefInput {
  meetingKey: string
  company: string | null
  lastMeeting: BriefFact | null
  commitments: { by: CommitmentOwner; fact: BriefFact }[]
  people: { name: string; role: string | null }[]
  objections: BriefFact[]
  /** Headlines already fetched for this company. Absent, or empty, leaves news empty. */
  news?: readonly BriefFact[]
}

const MeetingKeySchema = z.string().regex(/^\d{1,16}$/)
export const BriefRequestSchema = z.object({ meetingKey: MeetingKeySchema.optional() }).strict()
export type BriefRequest = z.infer<typeof BriefRequestSchema>

/** Asks whether a held brief is for the meeting under way. The answer is a yes or no, never a fact. */
export const BriefInProgressRequestSchema = z.object({ meetingKey: MeetingKeySchema }).strict()
export const BriefInProgressReplySchema = z
  .object({ inProgress: z.boolean(), plannedEndMs: z.number().nullable().optional() })
  .strict()
export type BriefInProgressReply = z.infer<typeof BriefInProgressReplySchema>

const FactSchema = z
  .object({ text: z.string().max(400), source: z.string().min(1).max(300), date: z.string().max(40).nullable() })
  .strict()

export const CoachBriefSchema = z
  .object({
    meetingKey: MeetingKeySchema,
    company: z.string().max(200).nullable(),
    refreshedAtMs: z.number(),
    lastMeeting: FactSchema.nullable(),
    commitments: z.array(z.object({ by: z.enum(['you', 'them', 'other']), fact: FactSchema }).strict()).max(20),
    people: z.array(z.object({ name: z.string().max(200), role: z.string().max(200).nullable() }).strict()).max(20),
    objections: z.array(FactSchema).max(20),
    competitors: z.array(z.string().max(200)).max(20),
    news: z.array(FactSchema).max(20),
    crm: z.array(FactSchema).max(20),
    questions: z.array(z.string().max(500)).max(BRIEF_MAX_QUESTIONS)
  })
  .strict()

export const BriefResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready'), brief: CoachBriefSchema }).strict(),
  z
    .object({
      kind: z.literal('empty'),
      title: z.string().max(200).optional(),
      startMs: z.number().finite().optional(),
      company: z.string().max(200).optional()
    })
    .strict(),
  z.object({ kind: z.literal('unavailable') }).strict()
])

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

function clip(text: string): string {
  const t = oneLine(text)
  return t.length > MAX_TEXT_CHARS ? `${t.slice(0, MAX_TEXT_CHARS - 3).trimEnd()}...` : t
}

/**
 * Headlines from a company-intel read, copied as they were fetched. A source with no adapter is dropped. Nothing is
 * rewritten: no new headline, executive change or metric.
 */
export function newsFromItems(
  items: readonly { sourceId: string; title: string; sourceName: string; date: string }[]
): BriefFact[] {
  const out: BriefFact[] = []
  for (const item of items) {
    if (!NEWS_SOURCE_IDS.has(item.sourceId)) continue
    const text = item.title
    const source = item.sourceName
    if (!text.trim() || !source.trim()) continue
    out.push({ text, source, date: item.date })
  }
  return out
}

/** Keeps only facts that name their source, with one-line text. */
function sourced(fact: BriefFact | null): BriefFact | null {
  if (!fact) return null
  const source = oneLine(fact.source).slice(0, MAX_SOURCE_CHARS)
  const text = clip(fact.text)
  return source && text ? { text, source, date: fact.date && fact.date.trim() ? fact.date.trim() : null } : null
}

/** `[meeting, date]` after a question, so every question can be checked against its meeting. */
export const citation = (fact: BriefFact): string => `[${fact.source}, ${fact.date ?? 'undated'}]`

/** The fixed question for one fact. The live coach asks for a fact's question by building it again, never by search. */
export const BRIEF_QUESTION = {
  you: (fact: BriefFact): string => `Where do we stand on what you promised: ${fact.text} ${citation(fact)}`,
  them: (fact: BriefFact): string => `Has this arrived yet: ${fact.text} ${citation(fact)}`,
  objection: (fact: BriefFact): string => `Did we settle this concern: ${fact.text} ${citation(fact)}`
} as const

/** Cited headlines, capped, in the order they were given. A headline does not become a question. */
function newsOf(facts: readonly BriefFact[] | undefined): BriefFact[] {
  const out: BriefFact[] = []
  const seen = new Set<string>()
  for (const fact of facts ?? []) {
    const kept = sourced(fact)
    if (!kept) continue
    const key = `${kept.text.toLowerCase()}|${kept.source.toLowerCase()}|${kept.date ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(kept)
    if (out.length >= MAX_NEWS) break
  }
  return out
}

/**
 * Builds the brief from brain facts, plus company headlines when a read supplied them. No model. Facts without a
 * source are dropped, lists are capped, and every question is a fixed template around one cited fact, at most five
 * in all: what you promised, what they promised, then open objections. Headlines are never questions.
 */
export function composeBrief(input: BriefInput, nowMs: number): CoachBrief {
  const commitments = input.commitments
    .flatMap(({ by, fact }) => {
      const kept = sourced(fact)
      return kept ? [{ by, fact: kept }] : []
    })
    .slice(0, MAX_COMMITMENTS)
  const objections = input.objections
    .map(sourced)
    .filter((f): f is BriefFact => f !== null)
    .slice(0, MAX_OBJECTIONS)
  const questions = [
    ...commitments.filter((c) => c.by === 'you').map((c) => BRIEF_QUESTION.you(c.fact)),
    ...commitments.filter((c) => c.by === 'them').map((c) => BRIEF_QUESTION.them(c.fact)),
    ...objections.map(BRIEF_QUESTION.objection)
  ].slice(0, BRIEF_MAX_QUESTIONS)
  return {
    meetingKey: input.meetingKey,
    company: input.company ? clip(input.company) : null,
    refreshedAtMs: nowMs,
    lastMeeting: sourced(input.lastMeeting),
    commitments,
    people: input.people
      .map((p) => ({ name: clip(p.name), role: p.role ? clip(p.role) : null }))
      .filter((p) => p.name)
      .slice(0, MAX_PEOPLE),
    objections,
    competitors: [],
    news: newsOf(input.news),
    crm: [],
    questions
  }
}

/** True when the brief holds nothing worth showing. Headlines count. Competitors and CRM do not. */
export const briefIsEmpty = (b: CoachBrief): boolean =>
  b.lastMeeting === null &&
  b.commitments.length === 0 &&
  b.people.length === 0 &&
  b.objections.length === 0 &&
  b.news.length === 0
