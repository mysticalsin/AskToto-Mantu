/**
 * What the coach window shows once the signed-in session is gone (T1131-039).
 * Pure: main publishes the cleared view by destroying the window, and the coach page applies
 * `clearCoachSession`. A prior owner's answer and a sticky `listening` flag must not survive
 * sign-out, expiry, or an admin revoking the seat.
 */

export interface CoachAnswer {
  text: string
}

export interface CoachLine {
  speaker?: string
  text?: string
  provisional?: boolean
}

export interface CoachFeed {
  listening?: boolean
  mode?: string
  company?: string
  pastMeeting?: string | null
  lines?: readonly CoachLine[]
}

export interface CoachSessionView {
  answer: CoachAnswer | null
  feed: CoachFeed
  hoverOpen: boolean
}

/** Feed that stops regen. `listening` is false, not omitted, so a sticky true cannot linger. */
export function clearedCoachFeed(): CoachFeed {
  return { listening: false, lines: [] }
}

/** Drop the answer, replace the feed, and shut the hover so the regen interval cannot keep firing. */
export function clearCoachSession(_view: CoachSessionView): CoachSessionView {
  return { answer: null, feed: clearedCoachFeed(), hoverOpen: false }
}

/** The coach page asks again only while the hover is open and the feed still says it is listening. */
export function coachRegenActive(view: Pick<CoachSessionView, 'hoverOpen' | 'feed'>): boolean {
  return view.hoverOpen === true && view.feed.listening === true
}

export interface CoachSignOutEffects {
  /** `useAsk().clear` — nulls the answer and cancels an in-flight ask. */
  clearAnswer: () => void
  setFeed: (feed: CoachFeed) => void
  /** Collapse the edge. A shut hover plus `listening: false` stops regen. */
  shut: () => void
}

/**
 * What the coach page runs when the session ends. One effect throwing must not skip the rest:
 * the feed still clears and the hover still shuts.
 */
export function applyCoachSignOut(view: CoachSessionView, effects: CoachSignOutEffects): CoachSessionView {
  const next = clearCoachSession(view)
  try {
    effects.clearAnswer()
  } catch {
    // the ask binding is already gone; the feed and the hover still have to reset
  }
  try {
    effects.setFeed(next.feed)
  } catch {
    // the page may have unmounted; the hover still has to shut
  }
  try {
    effects.shut()
  } catch {
    // main destroys the window on the same session-cleared hook
  }
  return next
}
