/**
 * OnboardingScreenSetup.tsx — onboarding's "Meeting audio & screen" row (M2-0429).
 *
 * Shown up front as a primary step, because it is what lets Métis hear the other side of a call, and asked only
 * when the person presses the row's Continue (C26, Apple HIG: never on scene entry). On macOS the
 * row follows the Screen Recording diagnosis, and it is green ONLY when a real loopback self-test produced a
 * live system-audio track: a 'granted' status alone has shown green for builds that could not capture. A
 * relaunch while setup is showing (ours after a grant, or macOS's own "Quit & Reopen") resumes setup, where
 * the self-test then runs.
 */
import { useEffect, useId, useRef, useState } from 'react'
import type { PlatformPermissions } from '@shared/screen-permission'
import { isWindows } from '../lib/keys'
import { runBrowserMeetingAudioTest } from '../lib/meeting-audio-test'
import { MEETING_AUDIO_SCREEN_WHY, runScreenRepair, screenPermissionCopy } from '../lib/screen-permission-copy'
import { RELAUNCH_TITLE, openSettingsTitle, osSettingsWhere } from '../lib/os-settings-copy'

/** The real loopback self-test behind the row (lib/loopback-self-test). A blocked result never ran a hearing check. */
export type LoopbackCheck =
  | 'idle'
  | 'running'
  | 'passed'
  | 'failed'
  | 'blocked-permission'
  | 'blocked-not-armed'
  | 'blocked-unavailable'
type ScreenRowState = 'checking' | 'ready' | 'action' | 'blocked' | 'restart'

function diagnosisState(perms: Pick<PlatformPermissions, 'screenRecording' | 'screenDiagnosis'>): string {
  return perms.screenDiagnosis?.state ?? (perms.screenRecording === 'granted' ? 'granted' : 'not-asked')
}

/** The row's state. Windows needs no grant (desktopCapturer captures without one), so it stays available unless
 *  a real capture probe was refused (Settings › Privacy & security can turn screen capture off for desktop apps). */
export function screenRowStatus(
  perms: Pick<PlatformPermissions, 'screenRecording' | 'screenDiagnosis'> | null | undefined,
  check: LoopbackCheck,
  windows: boolean
): { state: ScreenRowState; detail: string } {
  if (windows) {
    // Windows needs no grant for loopback, so only a real tone test turns this green (never "available" by default).
    if (perms?.screenRecording === 'denied') return { state: 'blocked', detail: 'screen capture is off' }
    if (check === 'passed') return { state: 'ready', detail: 'meeting audio works' }
    if (check === 'failed' || check.startsWith('blocked-')) return { state: 'action', detail: 'meeting audio test failed' }
    return { state: 'checking', detail: 'testing meeting audio…' }
  }
  if (!perms) return { state: 'checking', detail: '' }
  switch (diagnosisState(perms)) {
    case 'granted':
      if (check === 'passed') return { state: 'ready', detail: 'meeting audio works' }
      if (check === 'failed') return { state: 'action', detail: 'meeting audio test failed' }
      if (check === 'blocked-permission')
        return { state: 'action', detail: 'screen recording is not available for this test' }
      if (check === 'blocked-not-armed')
        return { state: 'action', detail: 'the meeting audio test could not start' }
      if (check === 'blocked-unavailable')
        return { state: 'action', detail: 'the meeting audio test could not run' }
      return { state: 'checking', detail: 'testing meeting audio…' }
    case 'needs-relaunch':
      return { state: 'restart', detail: 'granted' }
    case 'denied':
      return { state: 'blocked', detail: 'permission denied' }
    case 'not-effective':
      return { state: 'blocked', detail: 'on in System Settings, but not for this copy of Métis' }
    case 'restricted':
      return { state: 'blocked', detail: 'managed by your organization' }
    default:
      return { state: 'action', detail: 'needs permission' }
  }
}

/** Survives the relaunch a fresh grant needs, so setup resumes where the user left it (then runs the test). */
export const ONBOARDING_RESUME_SETUP_KEY = 'metis.onboarding.resumeSetup'

/** Set while the setup scene is showing (a relaunch from there resumes it) and cleared on every other scene,
 *  so an ordinary relaunch never skips ahead. */
export function markOnboardingResumeSetup(storage: Pick<Storage, 'setItem' | 'removeItem'>, onSetup: boolean): void {
  try {
    if (onSetup) storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    else storage.removeItem(ONBOARDING_RESUME_SETUP_KEY)
  } catch {
    /* storage unavailable: setup simply starts from the beginning */
  }
}

/** True when the previous process was relaunched from the setup scene; the marker is consumed either way. */
export function takeOnboardingResumeSetup(storage: Pick<Storage, 'getItem' | 'removeItem'>): boolean {
  try {
    const pending = storage.getItem(ONBOARDING_RESUME_SETUP_KEY) === '1'
    storage.removeItem(ONBOARDING_RESUME_SETUP_KEY)
    return pending
  } catch {
    return false
  }
}

// Read once per page load: a state initializer can run twice (StrictMode), and the marker is consumed.
let resumeSetupDecision: boolean | null = null
export function resumeSetupAtLoad(): boolean {
  if (resumeSetupDecision === null) {
    try {
      resumeSetupDecision = takeOnboardingResumeSetup(window.localStorage)
    } catch {
      resumeSetupDecision = false
    }
  }
  return resumeSetupDecision
}

/**
 * The row's live state: the latest permission snapshot, the self-test (run once the diagnosis says this build
 * can capture, i.e. after the grant and relaunch), and the row's ask. On macOS main's probe registers this
 * build and raises the Screen Recording prompt only (never the microphone's); the fresh snapshot then drives
 * the row (usually needs-relaunch).
 */
export function useScreenSetup(onSetup: boolean) {
  const [perms, setPerms] = useState<PlatformPermissions | null>(null)
  const [check, setCheck] = useState<LoopbackCheck>('idle')
  const checkRef = useRef<LoopbackCheck>('idle')
  checkRef.current = check
  useEffect(() => {
    try {
      markOnboardingResumeSetup(window.localStorage, onSetup)
    } catch {
      /* storage unavailable */
    }
  }, [onSetup])
  const captureReady = isWindows || (!!perms && diagnosisState(perms) === 'granted')
  useEffect(() => {
    if (!onSetup || !captureReady || check !== 'idle') return
    setCheck('running')
    void runBrowserMeetingAudioTest().then((result) => {
      if (result.state === 'passed') setCheck('passed')
      else if (result.state === 'failed') setCheck('failed')
      else if (result.reason === 'permission') setCheck('blocked-permission')
      else if (result.reason === 'not-armed') setCheck('blocked-not-armed')
      else setCheck('blocked-unavailable')
    })
  }, [onSetup, captureReady, check])
  const request = async (): Promise<void> => {
    // C32 Part D: the exact pane plus the guided helper (drag Métis into the list); the status poll follows.
    await window.toto.openPermissionHelper('screenRecording').catch(() => false)
  }
  return { perms, setPerms, check, checkRef, recheck: () => setCheck('idle'), request }
}

const SETUP_PRIMARY_BUTTON =
  'no-drag focus-ring rounded-full bg-[var(--color-accent)] px-2.5 py-1 text-[11px] font-semibold text-white hover:brightness-110 disabled:opacity-60'
const SETUP_SOFT_BUTTON =
  'no-drag focus-ring rounded-full bg-[var(--color-accent)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-accent-2)] hover:bg-[var(--color-accent)]/25'
const SETUP_LINK_BUTTON =
  'no-drag focus-ring text-[11px] font-medium text-[color:var(--color-accent-2)] hover:underline'

/**
 * The row's why-copy and actions, from the diagnosis. Why-before-prompt, then one "Continue" that raises the
 * system alert while macOS has not asked yet (Apple HIG pre-alert: one button, never "Allow"), Repair (never "open Settings" alone) when the switch already shows on for another copy or build,
 * and a retry when the real self-test heard nothing.
 */
export function ScreenSetupActions({
  perms,
  check,
  onRequest,
  onRecheck,
  windows = isWindows
}: {
  perms: PlatformPermissions | null
  check: LoopbackCheck
  onRequest: () => void
  onRecheck: () => void
  /** The platform the row is for (tests render both on any host). */
  windows?: boolean
}): JSX.Element | null {
  const [repairBusy, setRepairBusy] = useState(false)
  const [repairGuidance, setRepairGuidance] = useState<string | null>(null)
  const whyId = useId()
  if (!perms) return null
  if (windows) {
    if (perms.screenRecording !== 'denied') return null
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <span className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
          Windows is blocking screen capture. {osSettingsWhere('screenRecording', true)}
        </span>
        <button
          type="button"
          onClick={() => void window.toto.openPermissionHelper('screenRecording')}
          className={SETUP_SOFT_BUTTON}
        >
          {openSettingsTitle(true)}
        </button>
      </div>
    )
  }
  const diagnosis = perms.screenDiagnosis
  const state = diagnosisState(perms)
  const note = (text: string): JSX.Element => (
    <span className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">{text}</span>
  )
  if (state === 'granted') {
    if (check !== 'failed' && !check.startsWith('blocked-')) return null
    const hearing =
      check === 'failed'
        ? 'Métis could not hear system audio in the test. Check that sound plays on this Mac, then try again.'
        : check === 'blocked-permission'
          ? 'Screen Recording is not available for this test. Allow it for Métis, then try again.'
          : check === 'blocked-not-armed'
            ? 'The meeting audio test could not start. Sign in if this Mac requires it, then try again.'
            : 'The meeting audio test could not run. Try again.'
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {note(hearing)}
        {check === 'blocked-permission' && !windows && (
          <>
            {note('Turn on Métis, then come back.')}
            <button
              type="button"
              onClick={() => void window.toto.captureRightAsk('meetingAudio').catch(() => undefined)}
              className={SETUP_SOFT_BUTTON}
            >
              {openSettingsTitle(false)}
            </button>
          </>
        )}
        <button type="button" onClick={onRecheck} className={SETUP_SOFT_BUTTON}>
          Try again
        </button>
      </div>
    )
  }
  if (state === 'not-asked') {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <span id={whyId} className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
          {MEETING_AUDIO_SCREEN_WHY}
        </span>
        <button type="button" onClick={onRequest} aria-describedby={whyId} className={SETUP_PRIMARY_BUTTON}>
          Continue
        </button>
      </div>
    )
  }
  const copy = screenPermissionCopy(diagnosis)
  if (!copy) return null
  const repair = (): void => {
    setRepairBusy(true)
    void runScreenRepair().then((result) => {
      // Success relaunches from main, and setup resumes here; only a failure comes back.
      if (!result.ok) setRepairGuidance(result.guidance || null)
      setRepairBusy(false)
    })
  }
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {note(repairGuidance ?? copy.text)}
      <div className="flex flex-wrap items-center gap-2">
        {copy.repair && !repairGuidance && (
          <button type="button" onClick={repair} disabled={repairBusy} className={SETUP_PRIMARY_BUTTON}>
            {repairBusy ? 'Repairing…' : 'Repair'}
          </button>
        )}
        {(copy.openSettings || repairGuidance) && (
          <button
            type="button"
            onClick={() => void window.toto.openPermissionHelper('screenRecording')}
            className={SETUP_SOFT_BUTTON}
          >
            {openSettingsTitle(false)}
          </button>
        )}
        {copy.attest && (
          <button
            type="button"
            onClick={() => void window.toto.attestScreenPermission().catch(() => {})}
            className={SETUP_LINK_BUTTON}
          >
            {RELAUNCH_TITLE}
          </button>
        )}
      </div>
      {diagnosis && diagnosis.duplicates.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {diagnosis.duplicates.map((c) => (
            <li
              key={c.path}
              className="flex items-center justify-between gap-2 text-[11px] text-[color:var(--color-ink-3)]"
            >
              <span className="min-w-0 truncate" title={c.path}>
                {c.path}
                {c.version ? ` (${c.version})` : ''}
              </span>
              <button
                type="button"
                onClick={() => void window.toto.revealAppCopy(c.path).catch(() => {})}
                className={SETUP_LINK_BUTTON}
              >
                Show in Finder
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
