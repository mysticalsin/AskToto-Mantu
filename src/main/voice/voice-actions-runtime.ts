/**
 * Voice actions runtime (V02): the wiring between the voice session and the rest of main.
 *
 * index.ts builds one of these and calls six hooks (refresh, onHardStop, onMeetingReserved, onMeetingReleased,
 * onSpeechFinished, onRendererReset) plus registerIpc and bindWebContents. Everything stays here so index.ts grows by
 * a handful of lines. This module never opens a microphone: it only mints main's own hardware activation and tells the
 * renderer which turn to capture; the renderer then goes through the ordinary lease path with its own purpose.
 */
import { randomUUID } from 'node:crypto'
import { Notification } from 'electron'
import type { ClarifyDropReason } from './clarify-protocol'
import type { CommandMicAvailabilityResult, CommandSpeechResult } from '@shared/command-speech'
import { assertCloudOnlyAllowsEngine, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { IPC } from '@shared/ipc'
import type { InputSessionLease, InputSessionStopReason } from '@shared/input-session'
import { resolveDictationSounds } from '@shared/dictation-options'
import {
  resolveVoiceActionsChord,
  resolveVoiceActionsEnabled,
  voiceChordMask,
  type VoiceActionsSettings
} from '@shared/voice-actions-settings'
import {
  VOICE_ACTIONS_IPC,
  VoiceRecorderSchema,
  VoiceReportSchema,
  type VoiceStateSnapshot
} from '@shared/voice/voice-turn'
import type { CommandMicActivationAuthority, CommandMicActivationFrame } from '../command-mic-activation-authority'
import type { DictationStatus } from '@shared/dictation-status'
import {
  createDictationRuntime,
  holdStandaloneMicSlot,
  releaseStandaloneMicSlot,
  standaloneSlotReleaseEvent,
  standaloneStopApplies,
  type DictationCaptureFailure,
  type DictationCaptureHost,
  type DictationCaptureSink,
  type DictationHostPorts,
  type StandaloneMicSlot
} from '../features/dictation'
import type { InputSessionAuthority } from '../input-session-authority'
import { auditLog } from '../logger'
import { startReferencedInterval } from '../infra/scheduler/timers'
import type { ChordWatcherEvent } from './chord-watcher'
import { createVoiceChordWiring, type VoiceChordWiring } from './chord-wiring'
import { METIS_PACKAGE_PROFILE } from '@shared/package-profile'
import { commandSpeechAvailability, createCoherePresence, createParakeetPresence } from './voice-availability'
import { onSpeechBackupUsableChange, speechBackupAvailability } from '../speech-backup-status'
import { VoiceSession, type VoiceAuditPhase, type VoiceTurnClaim } from './voice-session'
import { voiceHudStatus } from './voice-hud-status'
import { voiceOutcomeNotice } from './voice-outcome-notice'
import type { VoiceTurnOutcome } from './voice-turn-handler'

interface WindowLike {
  isDestroyed(): boolean
  isVisible(): boolean
  webContents: { send(channel: string, payload: unknown): void }
}

interface RendererContentsLike {
  on(event: string, listener: (...args: any[]) => void): unknown
}

export interface VoiceActionsRuntimeDeps {
  /** Defaults to this process's platform. */
  platform?: NodeJS.Platform
  /** The QA-identity build: voice actions are ON by default there and OFF (Preview) in release builds. */
  qaIdentity: boolean
  /** The stored settings; `voiceActions` has the managed policy already overlaid by the store. */
  getSettings(): { voiceActions?: VoiceActionsSettings; uiSounds?: boolean }
  requireAuth(): boolean
  /** The account context the main window's microphone checks compare against, read when the slot is taken. */
  currentContext(): { authSessionGeneration: number; contextRevision: number }
  authority: Pick<InputSessionAuthority, 'activeLease' | 'hasMeetingReservation' | 'hardStop'> &
    Partial<Pick<InputSessionAuthority, 'preemptAmbientProbe' | 'start' | 'stop'>>
  activation: Pick<CommandMicActivationAuthority, 'mintFromHardware' | 'revokeHardware'>
  /** Main's own main-window frame; never a renderer-supplied value. */
  mainFrame(): CommandMicActivationFrame | null
  window(): WindowLike | null | undefined
  /** True only when the Ask bar itself is shown, not a parked 8x2 hairline, a minimized Circle, or Settings. */
  windowShown?(): boolean
  onboardingActive(): boolean
  /** The same availability the activation authority and IPC handlers use (engine-decoupled). */
  availability(): CommandMicAvailabilityResult
  parakeet: { refreshPresence(): Promise<boolean>; ensure(): Promise<void>; release(): Promise<void> }
  /** A live session or an import is using the speech helper (a meeting reservation is checked here too). */
  speechBusy(): boolean
  /** The hold-chord wiring (V01). Defaults to the real one; tests and the QA FIFO source (V08) may replace it. */
  chord?: VoiceChordWiring
  /**
   * What to do with a recognized voice turn (V03): route it to an action, a confirmation or the Ask path. Absent
   * only in tests that do not exercise actions; the recognized text is then dropped, never given to anything else.
   */
  turns?: {
    handle(text: string, claim: VoiceTurnClaim): void
    /** G35: the pending clarifying question is gone (Stop, sign-out, owner switch, a meeting, a renderer reset). */
    dropClarification?(reason: ClarifyDropReason): void
  }
  /**
   * Dictation (G22) shares this runtime's hooks. `ports` is where the operating system binds the focused field and
   * inserts text (G23 on macOS, G24 on Windows). Absent in production until then: a dictation hold is refused as
   * unsupported before the microphone opens.
   */
  dictation?: {
    ports?: DictationHostPorts
    chord?: VoiceChordWiring
    /** Standalone capture: a dictation listens in a window of its own and needs no visible Métis window. */
    capture?: DictationCaptureHost
    /** Conservative wording repair for recognized dictation (vocabulary). May wait for the dictionary read. */
    refine?(text: string): string | Promise<string>
    /** Where dictated words go when they cannot be typed (the person's copy buffer). */
    rescue?: { copy(text: string): boolean }
    /** Loads the custom dictionary before a key goes down. */
    warmDictionary?(): void
  }
  /**
   * Hold-to-talk through the standalone capture host (the same window dictation listens in). With it a voice turn
   * starts as fast as a dictation (the microphone is armed at key-down), needs no visible Métis window and no
   * hardware activation, and the renderer is never asked to open a microphone. The turn holds the shared mic slot
   * until it ends. Without the host the turn opens its microphone in the main window as before.
   */
  voice?: {
    capture?: DictationCaptureHost
  }
  /**
   * Show the Métis window without taking focus, for a question or action asked by voice while it was hidden: the answer
   * and the confirmation card live there, and an action needs the owner window visible. Called once per claimed turn,
   * before the text is handed on. Never `show()`: a spoken question must not steal the keyboard from the app in use.
   */
  revealOwner?(): void
  /**
   * Shows a fixed-copy failure sentence when Metis has no visible window to show it in (hidden, minimized). Defaults to
   * a system notification. A refusal at that moment is never silent.
   */
  notify?(message: string): void
  /** Defaults to the `voice.turn` audit event (phase and machine reason only). */
  audit?(phase: VoiceAuditPhase, detail?: { reason?: string }): void
  newTurnId?(): string
}

export interface VoiceActionsRuntime {
  /** Boot: register the power events and bring the watcher and the session in line with the setting. */
  start(): void
  /** Settings changed (or a poll): re-read the effective setting and re-aim the watcher. Idempotent. */
  refresh(): void
  /** The person signed in: a signed-out watcher may start. */
  onSignedIn(): void
  /** A verdict from the hold watcher (also the entry point a test or the QA FIFO source drives). */
  onChordEvent(event: ChordWatcherEvent): void
  snapshot(): VoiceStateSnapshot
  /** G30: the read-only dictation status the renderer's activity pill shows. */
  dictationStatus(): DictationStatus
  /** True while a dictation turn is open, including before its lease exists. */
  dictationActive(): boolean
  onHardStop(reason: InputSessionStopReason): void
  onMeetingReserved(): void
  /** The meeting reservation ended. */
  onMeetingReleased(): void
  onSpeechFinished(sessionId: string, result: CommandSpeechResult): void
  /**
   * Recognized text from the command capture. True means a voice turn owns it (it was handed to the action pipeline,
   * or dropped because it could not be claimed) and the legacy command panel must not see it. False means it is not
   * a voice turn's text and the caller keeps its own path.
   */
  onTranscript(text: string): boolean
  /** A finished voice turn's outcome: says one fixed sentence when nothing else on screen would. */
  notifyOutcome(outcome: VoiceTurnOutcome, turnId?: string): void
  onRendererReset(): void
  bindWebContents(contents: RendererContentsLike): void
  /** A renderer report (validated here). Applies only to the current turn and only toward failure. */
  report(raw: unknown): { ok: boolean }
  /** The Settings chord recorder opened or closed (validated here). While open, a hold opens no turn. */
  setChordRecorderActive(raw: unknown): { ok: boolean }
  dispose(): void
}

/** Which input-session stops end a pending clarification. A plain end of the hold (`user-stop`) does not: that is how an answer turn finishes. */
const CLARIFY_DROPPING_STOPS: Partial<Record<InputSessionStopReason, ClarifyDropReason>> = {
  'sign-out': 'sign_out',
  'auth-revoked': 'sign_out',
  'owner-replaced': 'owner_switch',
  'window-hidden': 'revoked',
  'system-suspend': 'revoked',
  'screen-locked': 'revoked',
  shutdown: 'revoked',
  'renderer-reset': 'revoked'
}

const PRESENCE_RECHECK_MS = 30_000
/** How often a pending key-down arm is renewed (the arm itself expires after two seconds). */
const KEEP_ARM_MS = 1_000
/** A pending press renews its arm at most this many times (defence in depth); then the microphone is taken back. */
const KEEP_ARM_MAX = 3
/** The same sentence is not shown twice inside this window (a person pressing the key again and again). */
const NOTIFY_DEDUPE_MS = 4_000

function systemNotify(message: string): void {
  try {
    if (!Notification.isSupported()) return
    new Notification({ title: 'Métis', body: message, silent: true }).show()
  } catch {
    /* a notification is best effort */
  }
}
/** A recorder the renderer never closed (a crash) stops pausing the hold after this long. */
const RECORDER_MAX_MS = 120_000

/** The lease only a voice turn can hold: a hardware-activated push-to-talk command capture. */
const isVoiceLease = (lease: InputSessionLease | null): lease is InputSessionLease =>
  lease !== null && lease.source === 'push-to-talk' && lease.purpose === 'command'

const isAmbientProbe = (lease: InputSessionLease | null): boolean =>
  lease !== null && lease.activation === 'ambient' && lease.source === 'application-probe'

export function createVoiceActionsRuntime(deps: VoiceActionsRuntimeDeps): VoiceActionsRuntime {
  const send = (channel: string, payload: unknown): void => {
    const win = deps.window()
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.send(channel, payload)
    } catch {
      /* the renderer may be gone; getState recovers the snapshot */
    }
  }
  const voice = (): VoiceActionsSettings | undefined => deps.getSettings().voiceActions
  const windowShown = (): boolean => {
    if (deps.windowShown) return deps.windowShown()
    const win = deps.window()
    return Boolean(win && !win.isDestroyed() && win.isVisible())
  }
  let lastNotified: { message: string; at: number } | null = null
  const notifyHidden = (message: string): void => {
    const now = Date.now()
    if (lastNotified && lastNotified.message === message && now - lastNotified.at < NOTIFY_DEDUPE_MS) return
    lastNotified = { message, at: now }
    ;(deps.notify ?? systemNotify)(message)
  }
  const platform = deps.platform ?? process.platform
  const capture = deps.voice?.capture ?? null
  // The Settings chord recorder is open until this time. A timestamp, not a timer: nothing to leak or clear.
  let recorderOpenUntil = 0
  const effectiveEnabled = (): boolean => resolveVoiceActionsEnabled(voice(), { qaIdentity: deps.qaIdentity })
  // One effective setting feeds both the session and the watcher: no second default, no second chord vocabulary.
  let voiceArmed = false
  let escapeHeld = false
  // While the press is pending the arm is renewed, so it is dropped only when the hold is confirmed or refused.
  let stopKeepAliveTimer: (() => void) | null = null
  const stopKeepAlive = (): void => {
    stopKeepAliveTimer?.()
    stopKeepAliveTimer = null
  }
  // The turn whose text was claimed with the window hidden and so revealed: its outcome notice is still shown after the
  // window became visible (the window shows an answer, not a failure it never saw). One turn, cleared at the next hold.
  let revealedTurnId: string | null = null
  /** Whether the standalone indicator is currently drawing a voice state (so an idle push hides it, and only then). */
  let hudDrawn = false
  const chord =
    deps.chord ??
    createVoiceChordWiring({
      enabled: effectiveEnabled,
      requireAuth: deps.requireAuth,
      meetingReserved: () => deps.authority.hasMeetingReservation,
      onboardingExclusive: deps.onboardingActive,
      chordRecorderActive: () => Date.now() < recorderOpenUntil,
      platform,
      chordMask: () => voiceChordMask(resolveVoiceActionsChord(voice(), platform)),
      latchEnabled: () => voice()?.doublePressLatch === true,
      qaFifoSource: true,
      onChordEvent: (event) => session.onChordEvent(event),
      // The key is down but not yet a hold: open the microphone now, so the hold's confirmation delay is not added to
      // the microphone's own. Only where a hold would be accepted right now (a refusal never opens a microphone), and a
      // press that never becomes a hold takes it back.
      onPending: (phase) => {
        if (!capture) return
        if (phase === 'cancel') {
          stopKeepAlive()
          if (voiceArmed) capture.disarm?.()
          voiceArmed = false
        } else if (
          session.canStart() &&
          !capture.busy() &&
          !dictation.active() &&
          (deps.authority.activeLease === null || isAmbientProbe(deps.authority.activeLease))
        ) {
          capture.arm?.()
          voiceArmed = true
          stopKeepAlive()
          let renewals = 0
          stopKeepAliveTimer = startReferencedInterval(() => {
            if (renewals >= KEEP_ARM_MAX) {
              stopKeepAlive()
              capture.disarm?.()
              voiceArmed = false
              return
            }
            renewals += 1
            capture.keepArm?.()
          }, KEEP_ARM_MS)
        }
      },
      onStatus: () => session.onChordStatus()
    })
  let micSlot: StandaloneMicSlot | null = null
  let slotOp = false
  const holdMicSlot = (): void => {
    if (!capture || slotOp) return
    slotOp = true
    try {
      const next = holdStandaloneMicSlot(deps.authority, deps.currentContext())
      if (next) micSlot = next
    } finally {
      slotOp = false
    }
  }
  const releaseMicSlot = (announce: boolean): void => {
    const held = micSlot
    micSlot = null
    if (!held || !releaseStandaloneMicSlot(deps.authority, held) || !announce) return
    send(IPC.inputSessionRevoked, standaloneSlotReleaseEvent(held))
  }
  /** The authority already dropped the slot (a hide). Take it back unless this call is inside `start`. */
  const restoreMicSlot = (): void => {
    if (!micSlot || slotOp) return
    if (deps.authority.activeLease?.sessionId === micSlot.sessionId) return
    micSlot = null
    holdMicSlot()
  }
  const session: VoiceSession = new VoiceSession({
    settings: () => ({ enabled: effectiveEnabled() }),
    chord,
    gate: {
      signedIn: () => deps.requireAuth(),
      meetingReserved: () => deps.authority.hasMeetingReservation,
      onboardingActive: () => deps.onboardingActive(),
      windowVisible: () => {
        const win = deps.window()
        return Boolean(win && !win.isDestroyed() && win.isVisible())
      },
      explicitLeaseActive: () => {
        const lease = deps.authority.activeLease
        // A dictation turn counts from its first moment, before its lease exists: two chords never race for one
        // microphone.
        return (lease !== null && lease.activation === 'explicit' && !isVoiceLease(lease)) || dictation.active()
      },
      availability: () => deps.availability()
    },
    // A standalone turn holds the mic slot, not a renderer lease, and no main-window activation. The held chord opens
    // the turn, and the capture host is bound to that turn's id.
    standalone: capture !== null,
    activation: capture
      ? { mint: () => true, revoke: () => undefined }
      : {
          mint: () => {
            const frame = deps.mainFrame()
            return frame !== null && deps.activation.mintFromHardware(frame)
          },
          revoke: () => deps.activation.revokeHardware('hardware')
        },
    stopVoiceLease: (reason) => {
      if (!capture && isVoiceLease(deps.authority.activeLease)) deps.authority.hardStop(reason)
    },
    speech: { prewarm: () => deps.parakeet.ensure(), releaseIdle: () => deps.parakeet.release() },
    speechBusyElsewhere: () => deps.authority.hasMeetingReservation || deps.speechBusy(),
    push: {
      begin: (payload) => {
        voiceArmed = false
        revealedTurnId = null
        stopKeepAlive()
        // A voice turn never keeps the microphone warm afterwards, whatever dictation chose.
        if (capture) {
          holdMicSlot()
          capture.begin({ turnId: payload.turnId, maxMs: payload.maxMs, warm: false })
        } else send(VOICE_ACTIONS_IPC.begin, payload)
      },
      end: (payload) => {
        if (capture) {
          releaseMicSlot(true)
          capture.end(payload)
        } else send(VOICE_ACTIONS_IPC.end, payload)
      },
      state: (snapshot) => {
        send(VOICE_ACTIONS_IPC.state, snapshot)
        // With the Métis window hidden the pill cannot show the turn, so the indicator window does. A shown window keeps
        // its pill, and the indicator is touched only to take down what it drew.
        let drawn = false
        if (capture) {
          // A hold refused after the key-down arm (the state left listening without a turn opening) takes the arm back now.
          if (voiceArmed && snapshot.state !== 'listening') {
            stopKeepAlive()
            capture.disarm?.()
            voiceArmed = false
          }

          const status = voiceHudStatus(snapshot)
          const wanted = !windowShown() && status.state !== 'idle' && status.state !== 'off'
          if (wanted || hudDrawn) capture.show(wanted ? status : { ...status, state: 'idle', message: null })
          hudDrawn = wanted
          drawn = wanted && capture.canShow()
          // A turn with the window shown has no indicator to hold Escape for it: hold the key here so it can be ended.
          // Asserted after the indicator is touched (taking it down releases the key), on every push while it applies, so
          // a window shown mid-turn keeps it. Released only when the indicator is not the one holding it.
          const wantEscape = windowShown() && (snapshot.state === 'listening' || snapshot.state === 'thinking')
          if (wantEscape) {
            capture.escape?.(true)
            escapeHeld = true
          } else if (escapeHeld) {
            escapeHeld = false
            if (!wanted) capture.escape?.(false)
          }
        }
        if (snapshot.state === 'failed' && snapshot.message !== null && !windowShown() && !drawn)
          notifyHidden(snapshot.message)
      }
    },
    newTurnId: deps.newTurnId ?? randomUUID,
    audit: deps.audit ?? ((phase, detail) => auditLog('voice.turn', { phase, ...detail }))
  })
  const dictation = createDictationRuntime({
    platform,
    qaIdentity: deps.qaIdentity,
    getSettings: deps.getSettings,
    requireAuth: deps.requireAuth,
    currentContext: deps.currentContext,
    authority: deps.authority,
    activation: {
      mint: () => {
        const frame = deps.mainFrame()
        return frame !== null && deps.activation.mintFromHardware(frame, 'hardware-dictation')
      },
      revoke: () => deps.activation.revokeHardware('hardware-dictation')
    },
    window: deps.window,
    onboardingActive: deps.onboardingActive,
    availability: deps.availability,
    parakeet: deps.parakeet,
    asrSharedBusy: () => deps.speechBusy() || deps.authority.hasMeetingReservation,
    voiceChordMask: () => voiceChordMask(resolveVoiceActionsChord(voice(), platform)),
    voiceTurnBusy: () => {
      const state = session.snapshot().state
      return state === 'listening' || state === 'thinking'
    },
    chordRecorderActive: () => Date.now() < recorderOpenUntil,
    chord: deps.dictation?.chord,
    ports: deps.dictation?.ports,
    capture: deps.dictation?.capture,
    refine: deps.dictation?.refine,
    rescue: deps.dictation?.rescue,
    warmDictionary: deps.dictation?.warmDictionary,
    notify: notifyHidden,
    newTurnId: deps.newTurnId
  })
  const captureFailureReason = {
    microphone_denied: 'microphone_unavailable',
    microphone_unavailable: 'microphone_unavailable',
    device_missing: 'device_missing',
    device_lost: 'device_lost',
    device_busy: 'device_busy'
  } as const satisfies Record<DictationCaptureFailure, string>
  /**
   * What the standalone host tells the voice session. Every call names a turn and a call for a turn that is not the
   * live one is ignored. Text is handed on exactly once, to the pipeline, with the single-use claim main mints for a
   * turn that is sealed and waiting for its recognition; nothing is sent to the renderer.
   */
  const voiceSink: DictationCaptureSink = {
    capturing: (turnId) => session.report({ turnId, phase: 'capturing' }),
    failed: (turnId, reason) => session.report({ turnId, phase: 'failed', reason: captureFailureReason[reason] }),
    transcript: (turnId, text) => {
      if (!session.ownsTurn(turnId)) return
      const claim = session.claimTurn()
      if (claim) {
        if (!windowShown()) {
          revealedTurnId = claim.turnId
          try {
            deps.revealOwner?.()
          } catch {
            /* the answer still goes to the window; a failed reveal only delays seeing it */
          }
        }
        try {
          deps.turns?.handle(text, claim)
        } catch {
          /* the pipeline reports its own failures; a throw must not reach the capture */
        }
      }
      session.onSpeechFinished({ ok: true })
    },
    nothing: (turnId, reason) => {
      if (session.ownsTurn(turnId)) session.onSpeechFinished({ ok: false, reason })
    },
    // Escape ends a hold-to-talk. A change of the focused app does not: asking a question while switching apps is normal.
    abandon: (why) => {
      if (why === 'escape') session.abandon()
    }
  }
  capture?.attach(voiceSink)
  const configureCapture = (): void =>
    capture?.configure({
      enabled: effectiveEnabled(),
      warmMs: 0,
      cues: resolveDictationSounds(voice()?.dictation, deps.getSettings().uiSounds)
    })
  let presenceCheckedAt = Number.NEGATIVE_INFINITY
  // A renderer that went away cannot have its recorder open any more.
  const onRendererReset = (): void => {
    recorderOpenUntil = 0
    deps.turns?.dropClarification?.('revoked')
    session.onRendererReset()
    dictation.onRendererReset()
  }
  return {
    start() {
      if (Date.now() - presenceCheckedAt >= PRESENCE_RECHECK_MS) {
        presenceCheckedAt = Date.now()
        void deps.parakeet.refreshPresence()
      }
      chord.start()
      session.refresh()
      configureCapture()
      dictation.start()
    },
    refresh() {
      // Settings polls call this often; the model-presence probe touches the disk, so it runs at most every 30 s.
      if (Date.now() - presenceCheckedAt >= PRESENCE_RECHECK_MS) {
        presenceCheckedAt = Date.now()
        void deps.parakeet.refreshPresence()
      }
      session.refresh()
      configureCapture()
      dictation.refresh()
    },
    snapshot: () => session.snapshot(),
    dictationStatus: () => dictation.status(),
    dictationActive: () => dictation.active(),
    onSignedIn() {
      chord.onSignedIn()
      dictation.onSignedIn()
    },
    onChordEvent: (event) => session.onChordEvent(event),
    onHardStop(reason) {
      const dropped = CLARIFY_DROPPING_STOPS[reason]
      if (dropped) deps.turns?.dropClarification?.(dropped)
      chord.onInputSessionStop(reason)
      // The main window hiding or its lease changing cannot end a turn that is not in that window. The slot is
      // already gone when this runs from the authority; take it back so the meter stays dark for the rest of the turn.
      // An owner change must not re-take it: that start is still on the stack and would recurse.
      if (!capture || standaloneStopApplies(reason)) {
        releaseMicSlot(false)
        session.onHardStop(reason)
      } else if (reason !== 'owner-replaced') restoreMicSlot()
      else releaseMicSlot(false)
      dictation.onHardStop(reason)
    },
    onMeetingReserved() {
      deps.turns?.dropClarification?.('meeting')
      session.onMeetingReserved()
      dictation.onMeetingReserved()
    },
    onMeetingReleased: () => dictation.onMeetingReleased(),
    onSpeechFinished(sessionId, result) {
      const lease = deps.authority.activeLease
      if (isVoiceLease(lease) && lease.sessionId === sessionId) {
        if (!capture) session.onSpeechFinished(result)
      } else dictation.onSpeechFinished(sessionId, result)
    },
    onTranscript(text) {
      // A dictation lease's text belongs to dictation: never the voice pipeline, never the command panel.
      if (!isVoiceLease(deps.authority.activeLease)) return dictation.onTranscript(text)
      // The standalone host owns the voice hold: text arriving through a renderer lease is never a voice turn's.
      if (capture) return true
      const claim = session.claimTurn()
      if (claim) {
        try {
          deps.turns?.handle(text, claim)
        } catch {
          /* the pipeline reports its own failures; a throw must not reach the capture */
        }
      }
      return true
    },
    notifyOutcome(outcome, turnId) {
      const message = voiceOutcomeNotice(outcome)
      // A shown window has its own feedback (pill, answer view, card); the notice is for the hidden case, and for
      // the turn revealed from it (its window opened because of this turn and saw nothing of the failure).
      const revealed = turnId !== undefined && turnId === revealedTurnId
      if (revealed) revealedTurnId = null
      if (message && (revealed || !windowShown())) notifyHidden(message)
    },
    onRendererReset,
    bindWebContents(contents) {
      const reset = onRendererReset
      contents.on('render-process-gone', reset)
      contents.on('destroyed', reset)
      contents.on(
        'did-start-navigation',
        (_event: unknown, _url: unknown, isInPlace: unknown, isMainFrame: unknown) => {
          if (isMainFrame === true && isInPlace === false) reset()
        }
      )
    },
    report(raw) {
      const parsed = VoiceReportSchema.safeParse(raw)
      if (!parsed.success) return { ok: false }
      // With a standalone capture the host is the only witness that audio is flowing, so the renderer may still report a
      // failure (toward ending the turn) and nothing else.
      if (!dictation.report(parsed.data) && (!capture || parsed.data.phase === 'failed')) session.report(parsed.data)
      return { ok: true }
    },
    setChordRecorderActive(raw) {
      const parsed = VoiceRecorderSchema.safeParse(raw)
      if (!parsed.success) return { ok: false }
      recorderOpenUntil = parsed.data.active ? Date.now() + RECORDER_MAX_MS : 0
      return { ok: true }
    },
    dispose() {
      stopKeepAlive()
      if (voiceArmed) capture?.disarm?.()
      voiceArmed = false
      chord.stop()
      session.dispose()
      dictation.dispose()
    }
  }
}

/**
 * The command-speech availability main uses everywhere (activation authority, IPC handlers, voice session),
 * engine-decoupled: a non-Parakeet meeting engine no longer disables voice actions when the model is present.
 */
export function createCommandMicAvailability(deps: {
  requireAuth(): boolean
  getSettings(): { enterpriseLive?: Parameters<typeof resolveEnterpriseLiveProfile>[0]; asrEngine: string }
  modelReady(): Promise<boolean>
  cohereReady?: () => Promise<boolean>
}): { availability(): CommandMicAvailabilityResult; refreshPresence(): Promise<boolean> } {
  const presence = createParakeetPresence(deps.modelReady)
  const coherePresence = deps.cohereReady ? createCoherePresence(deps.cohereReady) : null
  // The backup becoming usable (or not) changes what the model probe finds; refresh instead of waiting for a poll.
  onSpeechBackupUsableChange(() => {
    void presence.refresh()
    void coherePresence?.refresh()
  })
  return {
    refreshPresence: async () => {
      const [parakeetOk] = await Promise.all([presence.refresh(), coherePresence?.refresh() ?? Promise.resolve(false)])
      return parakeetOk
    },
    availability() {
      const settings = deps.getSettings()
      return commandSpeechAvailability({
        authenticated: deps.requireAuth(),
        localSpeechAllowed: assertCloudOnlyAllowsEngine(
          resolveEnterpriseLiveProfile(settings.enterpriseLive ?? {}),
          'parakeet'
        ).ok,
        asrEngine: settings.asrEngine,
        parakeetPresent: presence.get(),
        coherePresent: coherePresence?.get(),
        parakeetBackup: METIS_PACKAGE_PROFILE === 'lean' ? speechBackupAvailability() : 'not-applicable'
      })
    }
  }
}
