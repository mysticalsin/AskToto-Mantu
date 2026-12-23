import { confirmAction, type NavigationGuardService } from './navigation-guard'

/**
 * Main asks for 'quit-flush' when the app is quitting with a live meeting. The renderer saves the meeting,
 * then acknowledges so main quits at once instead of waiting out its ceiling. The ack is sent even when the
 * save fails: a failed save is already preserved as a draft, and holding quit would not retry it.
 */
export async function runQuitFlush(flush: () => Promise<void>, acknowledge: () => void): Promise<void> {
  try {
    await flush()
  } catch {
    /* the draft journal already holds the transcript */
  } finally {
    acknowledge()
  }
}

/** How long a quit waits for Stop's drain. Main stops waiting at QUIT_FLUSH_CEILING_MS (2 s). */
export const QUIT_DRAIN_CAP_MS = 2_000

/** Resolves when the stop drain settles, or at the cap if it never does. */
export function drainWithCap(stop: (onDrained: () => void) => void, capMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, capMs)
    stop(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * Asks before the in-app Quit or Log out drops speech that has no text yet. Resolves true when nothing is waiting or
 * the person chose to leave. Main asks the same for a tray or keyboard quit (quit-waiting-speech.ts).
 */
export async function okToLeave(guard: NavigationGuardService): Promise<boolean> {
  const shared = window as { __metisWaitingSpeechSeconds?: number; __metisQuitAccepted?: boolean }
  const seconds = shared.__metisWaitingSpeechSeconds ?? 0
  if (seconds < 1) return true
  const leave = await confirmAction(guard, {
    title: 'Quit before the transcript is finished?',
    message: `About ${seconds} seconds of speech are not transcribed yet and will be lost.`,
    confirmLabel: 'Quit anyway',
    destructive: true
  })
  if (leave) shared.__metisQuitAccepted = true
  return leave
}

let agreedToDrop = false
let askingToDrop = false

/**
 * A new meeting asked for while Stop still waits for a speech model would drop the speech that has no text yet: a second
 * press on End meeting is enough. True when the question took over; `start` runs once if the person agrees and
 * `meeting` still names the meeting the question was about. A press while the question is open asks nothing more.
 */
export function askBeforeDroppingSpeech(
  guard: NavigationGuardService,
  waiting: boolean,
  meeting: { readonly current: number },
  start: () => void
): boolean {
  if (askingToDrop) return true
  if (agreedToDrop || !waiting) return false
  const seconds = (window as { __metisWaitingSpeechSeconds?: number }).__metisWaitingSpeechSeconds ?? 0
  if (seconds < 1) return false
  const asked = meeting.current
  askingToDrop = true
  void confirmAction(guard, {
    title: 'Start a new meeting now?',
    message: `About ${seconds} seconds of the last meeting are not transcribed yet and will be lost.`,
    confirmLabel: 'Start anyway',
    destructive: true,
    // The yes is the click that starts the meeting: the press that asked may be too old, or was End meeting.
    startsMeeting: true
  })
    .catch(() => false)
    .then((agreed) => {
      askingToDrop = false
      if (!agreed || meeting.current !== asked) return
      agreedToDrop = true
      try {
        start()
      } finally {
        agreedToDrop = false
      }
    })
  return true
}
