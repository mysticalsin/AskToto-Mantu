import {
  briefIsEmpty,
  composeBrief,
  type BriefEmpty,
  type BriefFact,
  type BriefInput,
  type BriefResult,
  type CoachBrief
} from '@shared/live-coach/brief'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
import type { BrainBriefPort } from './brief-brain-port'
import type { Counterpart, CounterpartSource } from './counterpart'

/** A saved brief may be shown again for this long. A meeting marked confidential in between must not outlive it. */
export const BRIEF_CACHE_FRESH_MS = 60_000

/** A brief that takes longer than this to build is answered from the saved one instead, and the build carries on behind it. */
export const BRIEF_BUILD_MAX_MS = 10_000
/** How old a saved brief may be when it stands in for a build that ran out of time. */
export const BRIEF_STALE_MAX_MS = 24 * 60 * 60_000

export interface BriefCachePort {
  /**
   * The saved brief for a meeting, or null when none is saved, it is older than `freshMs`, or it was saved under another
   * guard. With a `scope`, nothing is read unless that is still the owner in force.
   */
  get(meetingKey: string, freshMs: number, guard: string, scope?: SealedScope): Promise<CoachBrief | null>
  /** With a `scope`, the brief is saved only while that is still the owner in force. */
  put(brief: CoachBrief, guard: string, scope?: SealedScope): Promise<void>
}

export interface BriefServiceDeps {
  brain: BrainBriefPort
  counterpart: CounterpartSource
  /** The organisation's coaching switch. */
  coachingAllowed(): boolean
  /**
   * The five-minute recap, separate from the live coach switch. When this is true the brief can be built while the
   * live coach stays off. Absent means only `coachingAllowed` opens the brief.
   */
  recapAllowed?(): boolean
  /** A call is being recorded: no brief is built or shown then. */
  callLive(): boolean
  store: BriefCachePort
  now(): number
  /**
   * The partition and verified owner in force. It is read once at the start of a build, and the saved brief is read and
   * written only for that scope. Null is no owner: the brief is unavailable.
   */
  scope?(): SealedScope | null
  /** Test seam: the time a build may take before the saved brief answers. */
  buildLimitMs?: number
  /**
   * Cited headlines for this meeting, from company intel. Empty when intel is off or the company is unknown.
   * Absent: the brief's news stays empty.
   */
  news?(meeting: { title: string; startMs: number; endMs?: number; domains?: readonly string[] }): Promise<readonly BriefFact[]>
}

export interface BriefService {
  get(meetingKey?: string): Promise<BriefResult>
  /**
   * Rebuilds the brief. With `cacheOnly` (the timer) a live call does not stop the build: the brief is saved for later
   * but still answered as unavailable, so it is never shown during a call.
   */
  refresh(meetingKey?: string, options?: { cacheOnly?: boolean }): Promise<BriefResult>
  /**
   * Whether this meeting is the one a call recorded now belongs to. It reads only the calendar, never the brain, and
   * answers false whenever the owner, the organisation's switch or the event itself rules the brief out.
   */
  inProgress(meetingKey: string): Promise<boolean>
  /**
   * The same pick as `inProgress`, plus that meeting's calendar end. A key that is not the one under way is still
   * given the end. The live coach times a wrap-up from it only when `inProgress` is true and the recording started
   * before that end. Restricted or none is null.
   */
  inProgressInfo?(meetingKey?: string): Promise<{ inProgress: boolean; plannedEndMs: number | null }>
}

const latestStart = (meetings: readonly Counterpart[]): Counterpart | null =>
  meetings.reduce<Counterpart | null>((a, m) => (a === null || m.startMs > a.startMs ? m : a), null)
const earliestStart = (meetings: readonly Counterpart[]): Counterpart | null =>
  meetings.reduce<Counterpart | null>((a, m) => (a === null || m.startMs < a.startMs ? m : a), null)

const UNAVAILABLE: BriefResult = { kind: 'unavailable' }
const EMPTY: BriefResult = { kind: 'empty' }

/** What the calendar and the notes already say, and nothing invented. A private meeting stays a bare empty. */
function knownEmpty(meeting: Counterpart, company: string | null): BriefEmpty {
  const out: BriefEmpty = { kind: 'empty' }
  const title = meeting.title.trim()
  if (title) out.title = title
  if (Number.isFinite(meeting.startMs)) out.startMs = meeting.startMs
  if (company) out.company = company
  return out
}

/**
 * The pre-call brief for the next meeting on the calendar, built from the brain with no model. Company headlines are
 * added only when company intel returns them. Nothing is read while coaching is off or a call is live. A restricted
 * event (private or confidential) and an unknown meeting are `empty`, and a brain that cannot answer for the verified
 * owner is `unavailable`.
 */
export function createBriefService(deps: BriefServiceDeps): BriefService {
  async function build(
    meetingKey: string | undefined,
    useCache: boolean,
    cacheOnly = false,
    fallback: { read?: () => Promise<CoachBrief | null> } = {}
  ): Promise<BriefResult> {
    if (!deps.coachingAllowed() && deps.recapAllowed?.() !== true) return UNAVAILABLE
    const live = deps.callLive()
    if (live && !cacheOnly) return UNAVAILABLE
    try {
      const nowMs = deps.now()
      // The owner is fixed here: the brief is read and saved for this scope even if the owner changes mid-build.
      const scope = deps.scope ? deps.scope() : undefined
      if (scope === null) return UNAVAILABLE
      const via = scope ? ([scope] as const) : ([] as const)
      const next = await deps.counterpart.next(nowMs, { inProgress: true })
      if (!next || next.restricted) return EMPTY
      if (meetingKey !== undefined && meetingKey !== next.meetingKey) return EMPTY
      // The saved brief is shown only under the owner, recall status and confidential set it was built with.
      const brainGuard = await deps.brain.guard()
      if (brainGuard === null) return UNAVAILABLE
      const guard = scope ? `${scope.partitionId}:${scope.ownerKey}:${brainGuard}` : brainGuard
      // Known from here on: what answers if the read below runs out of time. Same owner and guard, so never another's.
      fallback.read = () => deps.store.get(next.meetingKey, BRIEF_STALE_MAX_MS, guard, ...via).catch(() => null)
      if (useCache) {
        const saved = await deps.store.get(next.meetingKey, BRIEF_CACHE_FRESH_MS, guard, ...via).catch(() => null)
        if (saved) return { kind: 'ready', brief: saved }
      }
      const read = await deps.brain.read({ meetingKey: next.meetingKey, title: next.title, orgs: next.orgs })
      if (read.kind === 'unavailable') return UNAVAILABLE
      let news: readonly BriefFact[] = []
      if (deps.news) {
        try {
          news = await deps.news({ title: next.title, startMs: next.startMs, endMs: next.endMs, domains: next.domains })
        } catch {
          news = []
        }
      }
      const base: BriefInput =
        read.kind === 'ready'
          ? read.input
          : { meetingKey: next.meetingKey, company: null, lastMeeting: null, commitments: [], people: [], objections: [] }
      const brief = composeBrief({ ...base, news }, nowMs)
      if (briefIsEmpty(brief)) return knownEmpty(next, brief.company)
      await deps.store.put(brief, guard, ...via).catch(() => undefined)
      return live ? UNAVAILABLE : { kind: 'ready', brief }
    } catch {
      return UNAVAILABLE
    }
  }
  /** The build, capped: past the limit the saved brief answers (or `unavailable`), and the build finishes behind it. */
  async function capped(meetingKey: string | undefined, useCache: boolean, cacheOnly = false): Promise<BriefResult> {
    const fallback: { read?: () => Promise<CoachBrief | null> } = {}
    const job = build(meetingKey, useCache, cacheOnly, fallback)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), deps.buildLimitMs ?? BRIEF_BUILD_MAX_MS)
    })
    try {
      const first = await Promise.race([job, late])
      if (first !== 'late') return first
      if (cacheOnly || deps.callLive()) return UNAVAILABLE
      const saved = await fallback.read?.()
      return saved ? { kind: 'ready', brief: saved } : UNAVAILABLE
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  async function underWay(): Promise<Counterpart | null> {
    if (!deps.coachingAllowed() || (deps.scope && deps.scope() === null)) return null
    try {
      const nowMs = deps.now()
      const meetings = await deps.counterpart.underWay(nowMs)
      // Back to back: the latest meeting that has started is the one under way. One that has not started yet (inside
      // the early-join window) is only the answer when no earlier meeting is still open.
      const started = meetings.filter((m) => m.startMs <= nowMs)
      const pick = started.length > 0 ? latestStart(started) : earliestStart(meetings)
      return pick !== null && !pick.restricted ? pick : null
    } catch {
      return null
    }
  }
  return {
    get: (k) => capped(k, true),
    refresh: (k, options) => capped(k, false, options?.cacheOnly === true),
    async inProgress(meetingKey) {
      const pick = await underWay()
      return pick !== null && pick.meetingKey === meetingKey
    },
    async inProgressInfo(meetingKey) {
      const pick = await underWay()
      if (!pick) return { inProgress: false, plannedEndMs: null }
      const inProgress = meetingKey === undefined || pick.meetingKey === meetingKey
      return { inProgress, plannedEndMs: pick.endMs ?? null }
    }
  }
}
