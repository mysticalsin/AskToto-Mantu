import { briefIsEmpty, composeBrief, type BriefResult, type CoachBrief } from '@shared/live-coach/brief'
import type { BrainBriefPort } from './brief-brain-port'
import type { CounterpartSource } from './counterpart'

/** A saved brief may be shown again for this long. A meeting marked confidential in between must not outlive it. */
export const BRIEF_CACHE_FRESH_MS = 60_000

export interface BriefCachePort {
  /** The saved brief for a meeting, or null when none is saved, it is older than `freshMs`, or it was saved under another guard. */
  get(meetingKey: string, freshMs: number, guard: string): Promise<CoachBrief | null>
  put(brief: CoachBrief, guard: string): Promise<void>
}

export interface BriefServiceDeps {
  brain: BrainBriefPort
  counterpart: CounterpartSource
  /** The organisation's coaching switch. */
  coachingAllowed(): boolean
  /** A call is being recorded: no brief is built or shown then. */
  callLive(): boolean
  store: BriefCachePort
  now(): number
}

export interface BriefService {
  get(meetingKey?: string): Promise<BriefResult>
  refresh(meetingKey?: string): Promise<BriefResult>
}

const UNAVAILABLE: BriefResult = { kind: 'unavailable' }
const EMPTY: BriefResult = { kind: 'empty' }

/**
 * The pre-call brief for the next meeting on the calendar, built from the brain with no model. Nothing is read while
 * coaching is off or a call is live. A restricted event (private or confidential) and an unknown meeting are `empty`,
 * and a brain that cannot answer for the verified owner is `unavailable`.
 */
export function createBriefService(deps: BriefServiceDeps): BriefService {
  async function build(meetingKey: string | undefined, useCache: boolean): Promise<BriefResult> {
    if (!deps.coachingAllowed() || deps.callLive()) return UNAVAILABLE
    try {
      const nowMs = deps.now()
      const next = await deps.counterpart.next(nowMs, { inProgress: true })
      if (!next || next.restricted) return EMPTY
      if (meetingKey !== undefined && meetingKey !== next.meetingKey) return EMPTY
      // The saved brief is shown only under the recall status and confidential set it was built with.
      const guard = await deps.brain.guard()
      if (guard === null) return UNAVAILABLE
      if (useCache) {
        const saved = await deps.store.get(next.meetingKey, BRIEF_CACHE_FRESH_MS, guard).catch(() => null)
        if (saved) return { kind: 'ready', brief: saved }
      }
      const read = await deps.brain.read({ meetingKey: next.meetingKey, title: next.title, orgs: next.orgs })
      if (read.kind !== 'ready') return read.kind === 'empty' ? EMPTY : UNAVAILABLE
      const brief = composeBrief(read.input, nowMs)
      if (briefIsEmpty(brief)) return EMPTY
      await deps.store.put(brief, guard).catch(() => undefined)
      return { kind: 'ready', brief }
    } catch {
      return UNAVAILABLE
    }
  }
  return { get: (k) => build(k, true), refresh: (k) => build(k, false) }
}
