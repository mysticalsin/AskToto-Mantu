/** Read model of the recruiting context, as the Mantu Intelligence Recruiting view receives it. Types only. */
import type { RecruitingEvidenceKind } from './brain-recruiting'

export interface RecruitingEvidenceItem {
  kind: RecruitingEvidenceKind
  statement: string
  competency: string
  quote: string
  /** Meeting date (ISO) the evidence came from. */
  date: string
}

export interface RecruitingQuestionItem {
  question: string
  topic: string
  quality: 'strong' | 'adequate' | 'weak'
  answerQuality: 'strong' | 'adequate' | 'weak' | 'unclear'
  quote: string
  date: string
}

export interface RecruitingInterview {
  /** Meeting basename: lets the caller open or reclassify the meeting. */
  file: string
  date: string
  stage: string
  talkShare?: number
}

export interface RecruitingCandidate {
  id: string
  name: string
  roleId: string
  role: string
  interviews: RecruitingInterview[]
  evidence: RecruitingEvidenceItem[]
  questions: RecruitingQuestionItem[]
  /** Earliest date any of this candidate's data is deleted (ISO), for the retention note. */
  retainUntil?: string
}

export interface RecruitingRole {
  id: string
  role: string
  candidateIds: string[]
}

export interface TopicConsistency {
  topic: string
  askedOf: number
  of: number
}

export interface InterviewerCoaching {
  interviews: number
  questionsAsked: number
  quality: { strong: number; adequate: number; weak: number }
  /** Mean interviewer talk share over interviews that have one, 0..1. */
  talkShareAvg?: number
  /** Interviews where the interviewer spoke more than TALK_SHARE_LIMIT. */
  talkedTooMuch: number
  /** Mean number of distinct topics probed per interview. */
  topicsPerInterview: number
  /** Interviews with at least three questions that probed one topic or none. */
  unstructured: number
  /** Per role with two or more candidates: which topics every candidate got and which only some did. */
  consistency: Array<{ role: string; candidates: number; shared: string[]; uneven: TopicConsistency[] }>
}

export interface RecruitingModel {
  roles: RecruitingRole[]
  candidates: RecruitingCandidate[]
  coaching: InterviewerCoaching
  /** Meetings read, and how many were hidden because their retention date passed. */
  meetings: number
  expired: number
}

export const TALK_SHARE_LIMIT = 0.5
