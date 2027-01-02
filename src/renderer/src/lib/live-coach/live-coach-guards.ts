import { meetingKeyOf, type ConsentState } from '@shared/live-coach/consent'
import type { CoachState } from '@shared/live-coach/engine'
import { CONTEXT_KEY_PREFIX } from '@shared/live-coach/live-context'
import { CHECKLIST_ITEMS, type CoachActionProposal } from '@shared/live-coach/types'
import { confirmCueAction, type PushFn } from './cue-action'

/** What the screen shows. A tick that changes none of it must not re-render the overlay. */
export function shown(s: CoachState): string {
  const checks = CHECKLIST_ITEMS.map((item) => s.checklist[item]).join()
  const share = s.youShare === null ? -1 : Math.round(s.youShare * 100)
  const f = s.arbiter.feedback
  return [
    s.status,
    s.arbiter.visible?.id ?? '',
    s.arbiter.visible?.say ?? '',
    s.arbiter.visible?.why ?? '',
    s.arbiter.visible?.citation ?? '',
    // The next question is derived from the cues already offered, so a new offered key changes the screen.
    s.arbiter.seenKeys.length,
    // So is a context line waiting in the queue: it takes its question out of the running while it waits.
    s.arbiter.queue.filter((c) => c.key.startsWith(CONTEXT_KEY_PREFIX)).length,
    s.arbiter.queue.length,
    s.arbiter.pausedAtMs ?? '',
    s.farSideHeard,
    checks,
    s.captures.length,
    share,
    f.done,
    f.notUseful,
    f.timedOut,
    s.modelAvailable,
    s.modelAttempted,
    s.scripted,
    s.lang,
    s.brief ? `${s.brief.meetingKey}@${s.brief.refreshedAtMs}` : ''
  ].join('|')
}

/** How long an asking or failed action notice stays before it clears itself. */
export const ACTION_NOTICE_MS = 4_000

export type ActionNotice = 'asking' | 'failed' | null

export interface NoticeClock {
  timer: ReturnType<typeof setTimeout> | null
}

export function clearNoticeClock(clock: NoticeClock): void {
  if (clock.timer) clearTimeout(clock.timer)
  clock.timer = null
}

/** Show a notice for this cue, and take it down after the hold. A changed cue does nothing. */
export function armActionNotice(
  clock: NoticeClock,
  next: ActionNotice,
  stillThisCue: () => boolean,
  set: (notice: ActionNotice) => void
): void {
  if (!stillThisCue()) return
  clearNoticeClock(clock)
  set(next)
  if (next === null) return
  clock.timer = setTimeout(() => {
    clock.timer = null
    if (stillThisCue()) set(null)
  }, ACTION_NOTICE_MS)
}

export function resetActionNotice(clock: NoticeClock, set: (notice: ActionNotice) => void): void {
  clearNoticeClock(clock)
  set(null)
}

/**
 * One click on the visible cue's action. A second click while it is out does nothing. Failure leaves the failed
 * notice; success clears it and marks the cue done.
 */
export function requestCueAction(input: {
  cue: { id: string; action?: CoachActionProposal } | null | undefined
  asking: boolean
  clock: NoticeClock
  still: () => boolean
  setAsking: (asking: boolean) => void
  setNotice: (notice: ActionNotice) => void
  push: PushFn
  onSent: () => void
}): void {
  const cue = input.cue
  if (!cue?.action || input.asking) return
  input.setAsking(true)
  armActionNotice(input.clock, 'asking', input.still, input.setNotice)
  const finish = (sent: boolean): void => {
    if (!input.still()) return
    input.setAsking(false)
    if (sent) {
      armActionNotice(input.clock, null, input.still, input.setNotice)
      input.onSent()
    } else armActionNotice(input.clock, 'failed', input.still, input.setNotice)
  }
  void confirmCueAction(cue, input.push).then(finish, () => finish(false))
}

/**
 * Quiet stays on until a read says cues are allowed. A rejection, or a policy with no allow, never opens them.
 * `coachCue === 'allow'` is the only yes.
 */
export function quietFromPolicy(policy: { coachCue?: string } | null | undefined, failed: boolean): boolean {
  if (failed || policy == null) return true
  return policy.coachCue !== 'allow'
}

export interface CalendarEndDetail {
  inProgress: boolean
  plannedEndMs?: number | null
}

/**
 * The calendar end used to time the wrap-up, or null.
 * The recording key must be that meeting (`inProgress`) and the recording must have started before the end.
 * Main matches a recording started around the calendar start. One started well away from it inherits no end.
 * The raw start is compared with the end: truncating it must not pull a late start back inside.
 */
export function calendarWrapUpEnd(recordingStartMs: number, detail: CalendarEndDetail): number | null {
  const end = detail.plannedEndMs ?? null
  if (detail.inProgress !== true || end === null || !Number.isFinite(end)) return null
  if (!Number.isFinite(recordingStartMs) || recordingStartMs <= 0 || recordingStartMs >= end) return null
  if (Math.trunc(recordingStartMs) <= 0) return null
  return end
}

/** While consent is still open, a late recording start replaces the one pinned when Listen began. */
export function resyncedRecordingStart(current: number, incoming: number, consent: ConsentState | 'loading'): number {
  const waiting = consent === 'loading' || consent === 'unset'
  if (incoming > 0 && incoming !== current && waiting) return incoming
  return current
}

/**
 * Fail closed until the quiet policy answers, and keep a calendar end only for this recording's own meeting.
 * Returns the quiet reader the tick calls again.
 */
export function bindCallClock(input: {
  live: () => boolean
  runId: number
  currentRun: () => number
  recordingStartMs: number
  readPolicy: () => Promise<{ coachCue?: string }>
  readEnd: ((key: string) => Promise<CalendarEndDetail>) | undefined
  setQuiet: (quiet: boolean) => void
  setEnd: (end: number | null) => void
}): () => void {
  input.setQuiet(true)
  let generation = 0
  const readQuiet = (): void => {
    const mine = ++generation
    const apply = (failed: boolean, policy: { coachCue?: string } | null = null): void => {
      if (mine !== generation || !input.live()) return
      input.setQuiet(quietFromPolicy(policy, failed))
    }
    let pending: Promise<{ coachCue?: string }>
    try {
      pending = input.readPolicy()
    } catch {
      apply(true)
      return
    }
    void Promise.resolve(pending).then(
      (policy) => apply(false, policy),
      () => apply(true)
    )
  }
  readQuiet()
  const started = input.recordingStartMs
  const readEnd = input.readEnd
  if (readEnd) {
    const keep = (): boolean => input.live() && input.currentRun() === input.runId
    let pendingEnd: Promise<CalendarEndDetail>
    try {
      pendingEnd = readEnd(meetingKeyOf(started))
    } catch {
      if (keep()) input.setEnd(null)
      return readQuiet
    }
    void Promise.resolve(pendingEnd).then(
      (detail) => {
        if (keep()) input.setEnd(calendarWrapUpEnd(started, detail))
      },
      () => {
        if (keep()) input.setEnd(null)
      }
    )
  }
  return readQuiet
}
