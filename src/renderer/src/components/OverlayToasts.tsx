import { useEffect, useRef, useState } from 'react'
import type { ObjectionChoice } from '../lib/use-consent-objection'
import { CrashCard } from '../features/feedback/CrashCard'
import { totoMembers } from './voice/use-bridge-state'
import { MeetingOpenErrorToast } from './MeetingOpenErrorToast'
import { NewMeetingToast } from './NewMeetingToast'
import { OperatorGateToast } from './OperatorGateToast'
import { RecoveredDraftToast } from './RecoveredDraftToast'
import { RecordingConsentReminder } from './RecordingConsentReminder'
import { ShortcutFailureToast, useShortcutFailureToast } from './ShortcutFailureToast'
import { UpdateReadyToast } from './UpdateReadyToast'
import { VisibilityToast, type VisibilityToastState } from './VisibilityToast'
import type { UpdateReadyState } from '../lib/update-ready'
import { updateInstallOutcomeMessage } from '../lib/update-install-outcome'
import { isQuietPolicy, type QuietDeferredBatch, type QuietPolicy } from '@shared/quiet-mode-settings'
import { startQuietPolicyPoll } from '../lib/quiet-policy-poll'

/** Contract-tested inventory of the overlay toasts that can arrive without a current owner request. */
export const QUIET_TOAST_COMPONENTS = ['UpdateReadyToast', 'RecoveredDraftToast', 'ShortcutFailureToast'] as const
export const DIRECT_TOAST_COMPONENTS = [
  'NewMeetingToast',
  'VisibilityToast',
  'MeetingOpenErrorToast',
  'OperatorGateToast',
  'RecordingConsentReminder',
  'CrashCard'
] as const

export interface OverlayToastsProps {
  /** The overlay is collapsed to the floating control pill. */
  minimized: boolean
  updateReady: UpdateReadyState
  onDismissUpdate: () => void
  newMeetingToast: boolean
  onDismissNewMeeting: () => void
  recoveredDraftCount: number
  onOpenRecoveredHistory: () => void
  onDismissRecoveredDrafts: () => void
  visibilityToast: VisibilityToastState
  onDismissVisibility: () => void
  openMeetingError: string | null
  onDismissOpenMeetingError: () => void
  operatorGateNotice: string | null
  onDismissOperatorGate: () => void
  /** Start Listen from its start toast: meeting audio turned Ready, or (`true`) microphone only. */
  onListenRightsReady?: (micOnly?: boolean) => void
  micOnlyBarred?: boolean
  /** Recording chrome is showing (the consent reminder only arms while it is). */
  listening: boolean
  /** Renderer phase is still admitting. */
  admitting?: boolean
  /** Main has accepted this session. */
  admitted?: boolean
  /** A microphone or system track is open. */
  capturing?: boolean
  lastConsentReminderAt: number
  requireConsentIndicator: boolean
  /** Mirrors the consent banner's own open state; the caller keeps it for its auto-hide rules. */
  consentReminderOpen: boolean
  onConsentReminderOpenChange: (open: boolean) => void
  onDeclineConsent: () => void
  onCancelConsent: () => void
  onDismissConsent: () => void
  onAckConsentReminder: () => void
  /** Turns the listening reminder off. Absent when the company keeps it on. */
  onTurnOffConsentReminder?: () => void
  /** The shortcut-conflict toast's action: opens Settings on the tab that lists the keyboard shortcuts. */
  onOpenShortcuts: () => void
  /** Failed-start action. Opens Settings on Speech, not Identity. */
  onOpenSpeechSettings?: () => void
  /** Crash card: open the report draft. The card itself never sends. */
  onOpenReport?: () => void
  /** User's Métis language selection for English-first bilingual recording consent notices. */
  consentLanguage?: string | null
  /** True ONLY after recording has fully stopped due to a participant objection. */
  /** An object while the stopped recording still waits to be deleted or kept. */
  consentObjectionStopped?: boolean | ObjectionChoice
  onDismissConsentObjectionStopped?: () => void
  onConsentObjectionStop?: () => void
}

const DICTATION_CAPTURE = new Set(['starting', 'listening', 'thinking', 'inserting'])
const DICTATION_IDLE = new Set(['off', 'idle', 'done', 'failed'])

interface DictationSnap {
  revision?: number
  state?: string | null
}

interface DictationBridge {
  getState(): Promise<DictationSnap | null>
  onState?(cb: (status: DictationSnap) => void): () => void
}

/** A null or unrecognised snapshot stays capturing. Named idle states release the crash offer. */
function dictationCountsAsCapture(snapshot: DictationSnap | null | undefined): boolean {
  const state = snapshot?.state
  if (typeof state !== 'string') return true
  if (DICTATION_CAPTURE.has(state)) return true
  if (DICTATION_IDLE.has(state)) return false
  return true
}

function readDictationBridge(): DictationBridge | null {
  const raw = totoMembers().dictationStatus
  if (!raw || typeof (raw as { getState?: unknown }).getState !== 'function') return null
  return raw as DictationBridge
}

/** Missing bridge is idle. Until the first snapshot, and on a null snapshot, capture stays active. */
function useDictationCapture(): boolean {
  const [active, setActive] = useState(() => readDictationBridge() !== null)
  useEffect(() => {
    const bridge = readDictationBridge()
    if (!bridge) {
      setActive(false)
      return
    }
    let live = true
    let seen = -1
    const apply = (snapshot: DictationSnap | null): void => {
      if (!live) return
      if (!snapshot || typeof snapshot.state !== 'string') {
        if (seen < 0) setActive(true)
        return
      }
      const revision = typeof snapshot.revision === 'number' ? snapshot.revision : seen + 1
      if (revision < seen) return
      seen = revision
      setActive(dictationCountsAsCapture(snapshot))
    }
    const off = typeof bridge.onState === 'function' ? bridge.onState((next) => apply(next)) : () => {}
    void Promise.resolve()
      .then(() => bridge.getState())
      .then((next) => apply(next))
      .catch(() => {
        if (live && seen < 0) setActive(true)
      })
    return () => {
      live = false
      off()
    }
  }, [])
  return active
}

/** Banner inputs for the listen session: phase, admission, and whether a track is open. */
export function consentListenProps(
  listen: { readonly phase: string; readonly admitted: boolean; readonly capturing: boolean },
  listening: boolean
): Pick<OverlayToastsProps, 'listening' | 'admitting' | 'admitted' | 'capturing'> {
  return {
    listening,
    admitting: listen.phase === 'admitting',
    admitted: listen.admitted,
    capturing: listen.capturing
  }
}

/** Every transient toast of the overlay, in one stable wrapper that widens the minimized pill's window. */
export function OverlayToasts(props: OverlayToastsProps): JSX.Element {
  const { updateReady } = props
  const shortcutToast = useShortcutFailureToast()
  const [quietPolicy, setQuietPolicy] = useState<QuietPolicy | null>(null)
  const [deferredBatch, setDeferredBatch] = useState<QuietDeferredBatch | null>(null)
  const offeredWhileQuiet = useRef(false)
  // Restart says why a relaunch did not begin. A second click waits for that call.
  // A result that arrives after this toast has closed is dropped.
  const alive = useRef(true)
  const policyGeneration = useRef(0)
  const installing = useRef(false)
  const [restartNotice, setRestartNotice] = useState<string | null>(null)
  const [crashVisible, setCrashVisible] = useState(false)
  const dictationCapture = useDictationCapture()
  const captureActive = Boolean(props.listening || props.admitting || props.capturing || dictationCapture)
  const downloadingUpdate = useRef(false)
  const downloadForUpdate = (): void => {
    if (downloadingUpdate.current) return
    downloadingUpdate.current = true
    setRestartNotice(null)
    let pending: ReturnType<typeof window.toto.downloadUpdate>
    try {
      pending = window.toto.downloadUpdate()
    } catch {
      downloadingUpdate.current = false
      if (alive.current) setRestartNotice('Could not start the update download.')
      return
    }
    void Promise.resolve(pending)
      .then((res) => {
        if (!alive.current) return
        if (res && !res.started && res.reason) setRestartNotice(res.reason)
      })
      .catch(() => {
        if (alive.current) setRestartNotice('Could not start the update download.')
      })
      .finally(() => {
        downloadingUpdate.current = false
      })
  }
  const restartForUpdate = (): void => {
    if (installing.current) return
    installing.current = true
    setRestartNotice(null)
    const show = (result: Parameters<typeof updateInstallOutcomeMessage>[0]): void => {
      if (alive.current) setRestartNotice(updateInstallOutcomeMessage(result))
    }
    let pending: ReturnType<typeof window.toto.installUpdate>
    try {
      pending = window.toto.installUpdate()
    } catch {
      installing.current = false
      show(null)
      return
    }
    void Promise.resolve(pending)
      .then((result) => show(result))
      .catch(() => show(null))
      .finally(() => {
        installing.current = false
      })
  }
  useEffect(() => {
    alive.current = true
    let live = true
    const apply = (policy: unknown): void => {
      if (!live || !isQuietPolicy(policy)) return
      policyGeneration.current += 1
      setQuietPolicy(policy)
    }
    const refresh = (): void => {
      const ticket = ++policyGeneration.current
      void window.toto
        .getQuietPolicy()
        .then((policy) => {
          if (live && ticket === policyGeneration.current && isQuietPolicy(policy)) setQuietPolicy(policy)
        })
        .catch(() => {})
    }
    const stopPoll = startQuietPolicyPoll(refresh, {
      window,
      document: typeof document === 'undefined' ? undefined : document,
      subscribeSettings: (cb) => window.toto.onSettingsChanged(cb),
      subscribeMeeting: (cb) => {
        const listen = window.toto.onMeetingPhaseChanged
        if (typeof listen !== 'function') return () => {}
        return listen(() => {
          cb()
        })
      }
    })
    const offPolicy = window.toto.onQuietPolicyChanged?.((policy) => apply(policy))
    const offReleased = window.toto.onQuietOutputReleased((batch) => {
      const channels = batch?.channels
      if (!live || !Array.isArray(channels)) return
      if (
        channels.includes('toast') &&
        !channels.some((channel) => channel === 'proactiveSuggestion' || channel === 'autoAnswerCard')
      )
        setDeferredBatch(batch)
    })
    return () => {
      alive.current = false
      live = false
      stopPoll()
      offPolicy?.()
      offReleased()
    }
  }, [])
  const hasUnsolicited = updateReady.open || props.recoveredDraftCount > 0 || !!shortcutToast.message
  // No system tells Métis whether the screen is shared, so `toast` is held on every computer. These notices hold no
  // meeting content and stay in Métis' own window: that doubt alone does not keep them back. A recording does, and so
  // does everything that holds a coach cue: Always, a reported share, Focus.
  const onlyShareUnknown = quietPolicy?.coachCue === 'allow' && !captureActive
  const quiet = quietPolicy?.toast !== 'allow' && !onlyShareUnknown
  useEffect(() => {
    if (!hasUnsolicited) offeredWhileQuiet.current = false
    else if (quiet && !offeredWhileQuiet.current) {
      offeredWhileQuiet.current = true
      void window.toto.quietOutputOffer('toast').catch(() => {})
    }
  }, [hasUnsolicited, quiet])
  const nextQuietToast = !quiet
    ? updateReady.open
      ? 'update'
      : props.recoveredDraftCount > 0
        ? 'recovered'
        : shortcutToast.message
          ? 'shortcut'
          : null
    : null
  useEffect(() => {
    if (deferredBatch && hasUnsolicited) setDeferredBatch(null)
  }, [deferredBatch, hasUnsolicited])
  const toasts = (
    <>
      <UpdateReadyToast
        open={nextQuietToast === 'update'}
        available={updateReady.available}
        version={updateReady.version}
        notes={updateReady.notes}
        percent={updateReady.percent}
        onDownload={downloadForUpdate}
        onRestart={restartForUpdate}
        onDismiss={props.onDismissUpdate}
      />
      <NewMeetingToast open={props.newMeetingToast} onDismiss={props.onDismissNewMeeting} />
      <RecoveredDraftToast
        count={nextQuietToast === 'recovered' ? props.recoveredDraftCount : 0}
        onOpenHistory={props.onOpenRecoveredHistory}
        onDismiss={props.onDismissRecoveredDrafts}
      />
      <VisibilityToast state={props.visibilityToast} onDismiss={props.onDismissVisibility} />
      <MeetingOpenErrorToast message={props.openMeetingError} onDismiss={props.onDismissOpenMeetingError} />
      <OperatorGateToast
        message={props.operatorGateNotice}
        onDismiss={props.onDismissOperatorGate}
        onListenRightsReady={props.onListenRightsReady}
        micOnlyBarred={props.micOnlyBarred}
      />
      <ShortcutFailureToast
        message={nextQuietToast === 'shortcut' ? shortcutToast.message : null}
        onOpenShortcuts={props.onOpenShortcuts}
        onDismiss={shortcutToast.dismiss}
      />
      <RecordingConsentReminder
        listening={props.listening}
        admitting={props.admitting}
        admitted={props.admitted}
        capturing={props.capturing}
        lastReminderAt={props.lastConsentReminderAt}
        requireIndicator={props.requireConsentIndicator}
        onOpenChange={props.onConsentReminderOpenChange}
        onAcknowledge={props.onAckConsentReminder}
        onDecline={props.onDeclineConsent}
        onCancel={props.onCancelConsent}
        onOpenSettings={props.onOpenSpeechSettings}
        onReminderSeen={() => {
          props.onDismissConsent()
          props.onAckConsentReminder()
        }}
        onTurnOff={props.onTurnOffConsentReminder}
        language={props.consentLanguage}
        objectionStopped={Boolean(props.consentObjectionStopped) && !props.minimized}
        onDismissObjectionStopped={props.onDismissConsentObjectionStopped}
        onObjectionStop={props.onConsentObjectionStop}
        objectionChoice={typeof props.consentObjectionStopped === 'object' ? props.consentObjectionStopped : undefined}
      />
      {restartNotice && (
        <div role="status" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
          {restartNotice}
          <button
            type="button"
            onClick={() => setRestartNotice(null)}
            className="no-drag focus-ring ml-3 text-[color:var(--color-accent-2)]"
          >
            Dismiss
          </button>
        </div>
      )}
      <CrashCard captureActive={captureActive} onVisible={setCrashVisible} onOpen={() => props.onOpenReport?.()} />
      {deferredBatch && !quiet && !hasUnsolicited && (
        <div role="status" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
          Métis held background updates while quiet. They are ready now.
          <button
            type="button"
            onClick={() => setDeferredBatch(null)}
            className="no-drag focus-ring ml-3 text-[color:var(--color-accent-2)]"
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  )
  // These toasts render even while minimized (the control pill is a separate, narrower window
  // width). Without this, a toast opening while minimized had to squeeze into the ~200px pill
  // width and the whole layout crushed. Widen the window to fit a toast via the same
  // data-hug-width contract the pill itself uses (useAutoResize picks the FIRST [data-hug-width]
  // match in document order, so this wrapper — rendered before the pill below — wins while a
  // toast is open, and control reverts to the pill's own report the instant the toast closes and
  // this wrapper unmounts).
  //
  // The wrapper element itself stays a single, stable <div> across both states — only its
  // data-hug-width attribute and className toggle. Switching between a bare fragment and a real
  // div here (as this used to do) changes the element type React sees in this slot, so it
  // unmounts and remounts every toast underneath the instant one flips `open`, restarting its
  // fade-in mid-animation. `contents` keeps the non-widened case layout-equivalent to the old
  // bare-fragment render.
  const widen =
    props.minimized &&
    (!!nextQuietToast ||
      !!deferredBatch ||
      !!restartNotice ||
      props.newMeetingToast ||
      props.consentReminderOpen ||
      !!props.visibilityToast ||
      !!props.openMeetingError ||
      !!props.operatorGateNotice ||
      crashVisible)
  return (
    <div
      data-hug-width={widen || undefined}
      className={widen ? 'mx-auto flex w-[500px] flex-col gap-2 px-1.5' : 'contents'}
    >
      {toasts}
    </div>
  )
}
