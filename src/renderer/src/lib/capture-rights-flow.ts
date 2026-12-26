/**
 * capture-rights-flow.ts: the non-visual half of the one guided permissions flow, shared by onboarding,
 * Settings and the inline fix in Listen and Capture.
 *
 *  - createRightsWatch: re-check when Métis regains focus, and every 2 s while a System Settings pane is open,
 *    so a switch flipped over there shows here without the person coming back to click anything.
 *  - runRightFix: what each row's single button does.
 */
import type { AskResult, CaptureRightFix, CaptureRightKind } from '@shared/capture-rights'

export const RIGHTS_POLL_MS = 2000
/** After Allow raises the system prompt: look every second for a minute, so a grant shows the moment it lands. */
export const ASK_POLL_MS = 1000
export const ASK_POLL_WINDOW_MS = 60_000
/** The pane-open poll stops after five minutes; coming back to the app re-checks on focus anyway. */
export const PANE_POLL_WINDOW_MS = 5 * 60_000
/** Equals ONBOARDING_RESUME_SETUP_KEY (OnboardingScreenSetup): kept here so this module imports no component. */
const RESUME_SETUP_KEY = 'metis.onboarding.resumeSetup'

export interface RightsWatchDeps {
  /** Re-read the rights. Resolves true when nothing is left to wait for (stops the poll). */
  refresh: () => Promise<boolean>
  /** Subscribe to the window regaining focus; returns the unsubscribe. */
  onFocus: (cb: () => void) => () => void
}

export function createRightsWatch(deps: RightsWatchDeps) {
  let unsubscribe: (() => void) | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let deadline = 0
  const stopPoll = (): void => {
    if (timer !== null) clearInterval(timer)
    timer = null
  }
  const check = (): void => {
    void deps.refresh().then((settled) => {
      if (settled || Date.now() >= deadline) stopPoll()
    }, () => undefined)
  }
  return {
    start(): void {
      unsubscribe ??= deps.onFocus(check)
    },
    /** A pane was opened: poll until the rights settle. */
    paneOpened(): void {
      if (unsubscribe === null || timer !== null) return
      deadline = Date.now() + PANE_POLL_WINDOW_MS
      timer = setInterval(check, RIGHTS_POLL_MS)
    },
    /** The system prompt was raised: poll every second for a minute, or until the rights settle. */
    asked(): void {
      if (unsubscribe === null) return
      stopPoll()
      deadline = Date.now() + ASK_POLL_WINDOW_MS
      timer = setInterval(check, ASK_POLL_MS)
    },
    stop(): void {
      stopPoll()
      unsubscribe?.()
      unsubscribe = null
    }
  }
}

export interface RightFixApi {
  captureRightAsk(kind: CaptureRightKind): Promise<AskResult>
  repairScreenPermission(): Promise<unknown>
  relaunch(): Promise<unknown>
}

/** Do what one row's button says. `paneOpened` tells the caller to start the 2 s poll. */
export async function runRightFix(
  fix: CaptureRightFix,
  kind: CaptureRightKind,
  api: RightFixApi,
  opts: { resumeOnboarding?: boolean; storage?: Pick<Storage, 'setItem' | 'removeItem'> } = {}
): Promise<{ paneOpened: boolean; prompted: boolean }> {
  switch (fix) {
    case 'ask':
    case 'open-settings': {
      const result = await api.captureRightAsk(kind).catch((): AskResult => ({ outcome: 'none' }))
      return { paneOpened: result.outcome === 'opened-settings', prompted: result.outcome === 'prompted' }
    }
    case 'reopen':
      // Relaunch from setup resumes setup where the person was (the marker is consumed on the next start).
      if (opts.resumeOnboarding && opts.storage) {
        try {
          opts.storage.setItem(RESUME_SETUP_KEY, '1')
        } catch {
          /* storage unavailable: setup simply starts from the beginning */
        }
      }
      await api.relaunch().catch(() => undefined)
      return { paneOpened: false, prompted: false }
    case 'repair':
      await api.repairScreenPermission().catch(() => undefined)
      return { paneOpened: false, prompted: false }
    default:
      return { paneOpened: false, prompted: false }
  }
}

/** Shown on a meeting-audio test while Listen is on. The tone must not play over a live meeting. */
export const STOP_MEETING_TO_TEST = 'Stop the meeting to test'
/** How often Settings re-reads the bar while it is open. The click itself does not wait for this. */
export const MEETING_LIVE_POLL_MS = 1000

type ListeningSetter = (on: boolean, startedAt?: number) => Promise<boolean>

let admittedMeeting = false
const meetingLiveListeners = new Set<(on: boolean) => void>()
const wrappedListening = new WeakSet<ListeningSetter>()
const frozenListening = new WeakSet<ListeningSetter>()

function domMeetingLive(): boolean {
  const doc = globalThis.document
  if (!doc || typeof doc.querySelector !== 'function') return false
  try {
    return Boolean(
      doc.querySelector('[data-bar-listening="true"]') || doc.querySelector('[aria-label="Meeting controls"]')
    )
  } catch {
    return false
  }
}

/** True while Listen is admitted, or the bar / right-edge dock still shows a live meeting. */
export function meetingIsLive(): boolean {
  return admittedMeeting || domMeetingLive()
}

export function setMeetingLive(on: boolean): void {
  if (admittedMeeting === on) return
  admittedMeeting = on
  for (const listener of [...meetingLiveListeners]) listener(on)
}

export function subscribeMeetingLive(listener: (on: boolean) => void): () => void {
  meetingLiveListeners.add(listener)
  return () => {
    meetingLiveListeners.delete(listener)
  }
}

/**
 * Remember Listen's admission. The preload bridge is frozen in the packaged app, so a failed wrap leaves the
 * DOM read (`data-bar-listening`, the right-edge "Meeting controls") as the source Settings can see.
 */
export function bindMeetingLiveWatch(
  read: () => { setListeningState?: ListeningSetter } | null | undefined
): void {
  let host: { setListeningState?: ListeningSetter } | null | undefined
  try {
    host = read()
  } catch {
    return
  }
  const current = host?.setListeningState
  if (!current || wrappedListening.has(current) || frozenListening.has(current)) return
  const wrapped: ListeningSetter = async (on, startedAt) => {
    const ok = await current(on, startedAt)
    if (on) {
      if (ok !== false) setMeetingLive(true)
    } else if (ok !== false) setMeetingLive(false)
    return ok
  }
  try {
    host!.setListeningState = wrapped
  } catch {
    frozenListening.add(current)
    return
  }
  if (host!.setListeningState !== wrapped) {
    frozenListening.add(current)
    return
  }
  wrappedListening.add(wrapped)
}
