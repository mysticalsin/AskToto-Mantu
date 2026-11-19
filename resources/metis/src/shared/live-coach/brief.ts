import { z } from 'zod'

/** Main tells the renderer that a brief is ready ten minutes before a meeting. The payload holds only the key. */
export const BRIEF_DUE_EVENT = 'live-coach:brief-due'

export const BRIEF_MAX_QUESTIONS = 5

/** One stated thing with where it came from. A fact without a source is never shown. */
export interface BriefFact {
  text: string
  source: string
  date: string | null
}

export interface CoachBrief {
  meetingKey: string
  company: string | null
  refreshedAtMs: number
  lastMeeting: BriefFact | null
  commitments: { by: 'you' | 'them'; fact: BriefFact }[]
  people: { name: string; role: string | null }[]
  objections: BriefFact[]
  competitors: string[]
  news: BriefFact[]
  crm: BriefFact[]
  questions: string[]
}

export type BriefResult = { kind: 'ready'; brief: CoachBrief } | { kind: 'empty' } | { kind: 'unavailable' }

/** What the brain gives the brief before the rules are applied. */
export interface BriefInput {
  meetingKey: string
  company: string | null
  lastMeeting: BriefFact | null
  commitments: { by: 'you' | 'them'; fact: BriefFact }[]
  people: { name: string; role: string | null }[]
  objections: BriefFact[]
}

export const BriefRequestSchema = z.object({ meetingKey: z.string().optional() }).passthrough()
export type BriefRequest = z.infer<typeof BriefRequestSchema>

export const CoachBriefSchema = z.any()

export const BriefResultSchema = z.any()

/** Seam: the brief is not built yet. */
export function composeBrief(input: BriefInput, nowMs: number): CoachBrief {
  return {
    meetingKey: input.meetingKey,
    company: null,
    refreshedAtMs: nowMs,
    lastMeeting: null,
    commitments: [],
    people: [],
    objections: [],
    competitors: [],
    news: [],
    crm: [],
    questions: []
  }
}

export const citation = (_fact: BriefFact): string => ''

/** True when the brief holds nothing worth showing. */
export const briefIsEmpty = (_b: CoachBrief): boolean => true
