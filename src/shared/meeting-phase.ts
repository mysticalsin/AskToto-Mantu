import { z } from 'zod'

export const MEETING_PHASES = ['idle', 'admitting', 'capturing', 'paused', 'stopping', 'drained'] as const

export type MeetingPhase = (typeof MEETING_PHASES)[number]

export interface MeetingPhaseEndedBy {
  readonly reason: string
  readonly startedAt: number | null
}

export interface MeetingPhaseSnapshot {
  readonly phase: MeetingPhase
  readonly startedAt: number | null
  readonly generation: number
  readonly endedBy: MeetingPhaseEndedBy | null
}

export const MeetingPhaseSchema = z.enum(MEETING_PHASES)

export const MeetingPhaseTransitionRequestSchema = z.object({
  action: z.enum(['capturing', 'pause', 'resume', 'stopping', 'reset']),
  startedAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable()
})

export type MeetingPhaseTransitionRequest = z.infer<typeof MeetingPhaseTransitionRequestSchema>

const ACTIVE_PHASES: ReadonlySet<MeetingPhase> = new Set(['admitting', 'capturing', 'paused', 'stopping'])

/** Reservation held: listening, Ask fresh-question boundary, tray recording, and power-save. */
export function isMeetingActivePhase(phase: MeetingPhase): boolean {
  return ACTIVE_PHASES.has(phase)
}

export function isMeetingCapturingPhase(phase: MeetingPhase): boolean {
  return phase === 'capturing'
}

const EDGES: Readonly<Record<MeetingPhase, readonly MeetingPhase[]>> = {
  idle: ['admitting'],
  drained: ['admitting', 'idle'],
  admitting: ['capturing', 'stopping', 'drained', 'idle'],
  capturing: ['paused', 'stopping', 'drained', 'idle'],
  paused: ['capturing', 'stopping', 'drained', 'idle'],
  stopping: ['drained', 'idle']
}

/** Admitted edges only. A hard stop may still land on idle from any phase. */
export function canTransitionMeetingPhase(from: MeetingPhase, to: MeetingPhase): boolean {
  return EDGES[from].includes(to)
}
