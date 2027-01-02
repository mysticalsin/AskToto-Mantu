/**
 * The phase of the meeting on screen, from the first Start to the moment the user leaves its Review.
 *
 * Stop does not end a meeting at once: the audio drains for up to a few seconds before listening turns false. In
 * that window the user can leave Review (Escape, a hotkey, a typed question), reset, or start a new meeting. What
 * must happen when the drain ends depends on which of those happened, so it is one explicit state here instead of
 * several refs in the component.
 *
 * The summary belongs to the meeting, not to the screen: leaving Review during the drain does not cancel it, and a
 * New meeting asked then waits for the drain instead of taking it over.
 *
 * `recap` says who owns the drain's end:
 * - `armed`: the user is still in Review. Save the transcript, then request the recap.
 * - `unseen`: the user left Review. The same, without what only that page would show (the cold call coaching).
 * - `handed-off`: a reset of a running meeting (which keeps its id), or quit, saves it from its own stop callback. A reset
 *   during a Stop's drain only leaves the page.
 *
 * `keep` brings back a meeting an objection stopped and the person then kept: it is owed what any Stop is owed.
 *
 * `epoch` is a generation: it moves on every meeting boundary (start, Stop, hand-off). A screen ask records it
 * before awaiting the capture and drops its result when it moved, so it never lands in a recap or another meeting.
 */
export type RecapIntent = 'armed' | 'unseen' | 'handed-off'

export type MeetingSession = { epoch: number } & (
  | { phase: 'idle' }
  | { phase: 'live' }
  | { phase: 'stopping'; recap: RecapIntent }
  | { phase: 'review' }
  | { phase: 'retired' }
)

export type MeetingSessionEvent =
  | 'start' // a fresh session begins
  | 'stop' // the Stop click
  | 'leave' // the view moved off Review
  | 'hand-off' // reset, New meeting or quit takes over the save
  | 'drained' // listening turned false
  | 'keep' // a meeting stopped by a heard objection is kept after all

export const IDLE_SESSION: MeetingSession = { phase: 'idle', epoch: 0 }

/** What the end of the drain must do for the transcript. */
export type DrainAction = 'recap' | 'recap-unseen' | 'none'

export function meetingSessionNext(session: MeetingSession, event: MeetingSessionEvent): MeetingSession {
  const { epoch } = session
  switch (event) {
    case 'start':
      return { phase: 'live', epoch: epoch + 1 }
    case 'stop':
      return session.phase === 'idle' || session.phase === 'live'
        ? { phase: 'stopping', recap: 'armed', epoch: epoch + 1 }
        : session
    case 'leave':
      if (session.phase === 'stopping' && session.recap === 'armed') {
        return { phase: 'stopping', recap: 'unseen', epoch }
      }
      return session.phase === 'review' ? { phase: 'retired', epoch } : session
    case 'hand-off':
      if (session.phase === 'stopping') return { phase: 'stopping', recap: 'handed-off', epoch: epoch + 1 }
      if (session.phase === 'review') return { phase: 'retired', epoch: epoch + 1 }
      return session.phase === 'live'
        ? { phase: 'stopping', recap: 'handed-off', epoch: epoch + 1 }
        : { ...session, epoch: epoch + 1 } // idle or retired: nothing to hand off, but a boundary all the same
    case 'keep':
      return { phase: 'stopping', recap: 'armed', epoch: epoch + 1 }
    case 'drained':
      if (session.phase !== 'stopping') return session
      return session.recap === 'armed' ? { phase: 'review', epoch } : { phase: 'retired', epoch }
  }
}

export function drainAction(session: MeetingSession): DrainAction {
  if (session.phase !== 'stopping') return 'none'
  return session.recap === 'armed' ? 'recap' : session.recap === 'unseen' ? 'recap-unseen' : 'none'
}

/** Steps a ref holding the session and returns the new session. */
export function advanceMeetingSession(ref: { current: MeetingSession }, event: MeetingSessionEvent): MeetingSession {
  ref.current = meetingSessionNext(ref.current, event)
  return ref.current
}

/** A Stop is draining: Start must wait, a second Stop is ignored. */
export function stopInProgress(session: MeetingSession): boolean {
  return session.phase === 'stopping'
}

/** Whether a Stop may begin now (never twice for the same meeting). */
export function canStop(session: MeetingSession): boolean {
  return session.phase === 'idle' || session.phase === 'live'
}
