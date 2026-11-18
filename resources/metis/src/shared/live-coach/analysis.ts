import { z } from 'zod'
import type { TranscriptLine } from '../transcript-line'
import type { CaptureItem, ChecklistItem } from './types'

export const LIVE_COACH_IPC = { analyze: 'live-coach:analyze' } as const
export const COACH_WINDOW_MAX_LINES = 80
export const COACH_WINDOW_MAX_CHARS = 3000
export const COACH_MIN_INTERVAL_MS = 15_000

export interface CoachSentLine {
  speaker: 'you' | 'them'
  text: string
  t: number
}

export interface CoachAnalyzeRequest {
  meetingStartedAt: number
  lines: CoachSentLine[]
  open: ChecklistItem[]
}

export interface CoachModelOutput {
  checklist: { item: ChecklistItem; quote: string }[]
  captures: { kind: CaptureItem['kind']; text: string; quote: string; by: 'you' | 'them' | null }[]
}

export type CoachAnalyzeResult = { kind: 'ok'; output: CoachModelOutput } | { kind: 'unavailable' } | { kind: 'failed' }

export const CoachAnalyzeRequestSchema = z.custom<CoachAnalyzeRequest>(() => true)
export const CoachModelOutputSchema = z.custom<CoachModelOutput>(() => true)
export const CoachAnalyzeResultSchema = z.custom<CoachAnalyzeResult>(() => true)

export interface VerifiedAnalysis {
  checklist: { item: ChecklistItem; t: number; quote: string }[]
  captures: CaptureItem[]
}

export function verifyAnalysis(_output: CoachModelOutput, _sent: readonly CoachSentLine[]): VerifiedAnalysis {
  return { checklist: [], captures: [] }
}

export function coachWindow(_lines: readonly TranscriptLine[], _sinceT: number): CoachSentLine[] {
  return []
}

export function nextAnalysisDue(_i: {
  nowMs: number
  lastAtMs: number
  inFlight: boolean
  newFinalLines: number
  failures: number
  pausedUntilMs: number
}): boolean {
  return false
}
