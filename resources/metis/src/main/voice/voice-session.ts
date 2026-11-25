/**
 * VoiceSession (V02): main's owner of one hold-to-talk voice turn.
 *
 * The session turns recognizer verdicts from the global hold watcher into a turn: it refuses without opening
 * anything when voice actions must not run (meeting recording, signed out, onboarding, no speech, a panel
 * capture), mints a hardware activation in main (never from a renderer message), tells the renderer to open
 * the microphone for that turn, seals it on release, and ends it on any owner-session revocation. The renderer
 * only renders the state and opens the microphone through the ordinary lease path with its own purpose
 * (`push-to-talk` + `command`); the meeting pipeline is never touched.
 *
 * Invariants:
 * - One turn, one activation: the activation is minted once at `armed` and revoked when the turn ends.
 * - Refusals open no microphone, mint nothing and start no lease.
 * - Every revocation (sign-out, lock, suspend, quit, renderer reset, a meeting starting, disabling the
 *   feature) ends the turn synchronously, whether or not a lease exists yet.
 * - Nothing here sees audio or text. State carries ids, machine reasons and fixed copy only.
 * - No arrow functions in class property initializers (bytecode build); timers are plain fields.
 */
import type { CommandSpeechResult } from '@shared/command-speech'
import type { InputSessionStopReason } from '@shared/input-session'
import {
  VOICE_TURN_MAX_MS,
  voiceReasonCopy,
  type VoiceBegin,
  type VoiceEnd,
  type VoiceReason,
  type VoiceReport,
  type VoiceShortcut,
  type VoiceState,
  type VoiceStateSnapshot
} from '@shared/voice/voice-turn'
import type { ChordRevokeCause, ChordWatcherEvent, ChordWatcherStatus } from './chord-watcher'

export type VoiceAvailability =
  | { ok: true }
  | {
      ok: false
      reason: 'policy_blocked' | 'unsupported_engine' | 'unauthorized' | 'not_installed' | 'model_downloading'
    }
export type VoiceAuditPhase = 'started' | 'refused' | 'cancelled' | 'finished' | 'device_changed'

export interface VoiceSessionDeps {
  /** The effective setting: enabled already resolves the build default and managed policy. */
  settings(): { enabled: boolean }
  /**
   * V01's supervised hold-chord watcher. It reads the same effective setting, so `refresh` starts, re-aims or stops
   * the helper; its verdicts come back through `onChordEvent`.
   */
  chord: { refresh(): void; status(): ChordWatcherStatus }
  gate: {
    signedIn(): boolean
    meetingReserved(): boolean
    onboardingActive(): boolean
    windowVisible(): boolean
    /** An explicit lease that is not a voice turn (the Cmd+Shift+M panel) holds the microphone. */
    explicitLeaseActive(): boolean
    availability(): VoiceAvailability
  }
  activation: {
    /** Mint the hardware activation from main's own window frame. False when main cannot. */
    mint(): boolean
    revoke(): void
  }
  /** Hard-stop the voice turn's lease (a push-to-talk command lease), zeroing any PCM it owns. */
  stopVoiceLease(reason: 'cancelled' | 'renderer-reset'): void
  speech: { prewarm(): Promise<void>; releaseIdle(): Promise<void> }
  /** True while a meeting, a live session or an import is using the speech helper. */
  speechBusyElsewhere(): boolean
  push: {
    begin(payload: VoiceBegin): void
    end(payload: VoiceEnd): void
    state(snapshot: VoiceStateSnapshot): void
  }
  newTurnId(): string
  audit?(phase: VoiceAuditPhase, detail?: { reason?: string }): void
  /**
   * The turn listens in the standalone capture host (its own window), not in the Métis window's renderer. A hidden
   * Métis window is then no reason to refuse, and the audit says which path the turn took. Everything else about the
   * turn (who may start it, one claim per turn, every revocation) is the same on both paths.
   */
  standalone?: boolean
}

type Phase = 'listening' | 'thinking'
interface Turn {
  readonly id: string
  phase: Phase
  capturing: boolean
  /** The recognized text of this turn has been handed to the action pipeline once. */
  claimed: boolean
}

/**
 * The right to act on one turn's recognized text (V03). It is minted once per turn, after speech was recognized
 * and while the turn is still sealed, so the text came from this hardware-activated hold. It stays usable while
 * the action pipeline works, even after the turn itself ended normally, and dies the moment anything revokes the
 * owner session: sign-out, lock, suspend, quit, a renderer reset, a meeting starting, the feature being turned
 * off, or a new hold. Single use: one turn yields at most one action.
 */
export interface VoiceTurnClaim {
  readonly turnId: string
  /** False once the turn was revoked or the claim was used. */
  valid(): boolean
  /** Take the single use. True exactly once, and only while valid. */
  consume(): boolean
}

const START_WATCHDOG_MS = 5_000
const FLASH_MS = 4_000
const IDLE_RELEASE_MS = 10 * 60_000

/** Hard-stop reasons that end a turn, with what the user is told. `null` is silent. */
function reasonForHardStop(reason: InputSessionStopReason): VoiceReason | null {
  switch (reason) {
    case 'screen-locked':
      return 'screen_locked'
    case 'system-suspend':
      return 'system_suspend'
    case 'sign-out':
    case 'auth-revoked':
      return 'session_ended'
    case 'window-hidden':
      return 'window_hidden'
    case 'renderer-reset':
    case 'owner-replaced': // main's own handler for a main-frame navigation
      return 'renderer_reset'
    case 'shutdown':
      return null
    case 'cancelled':
      return 'timeout'
    default:
      return null
  }
}

/** Why the watcher cut a turn off, in the person's terms. `null` is silent. */
function reasonForRevoke(cause: ChordRevokeCause): VoiceReason | null {
  switch (cause) {
    case 'lock':
      return 'screen_locked'
    case 'suspend':
      return 'system_suspend'
    case 'sign-out':
      return 'session_ended'
    case 'meeting-started':
      return 'meeting_started'
    case 'helper-lost':
      return 'not_ready'
    default:
      return null
  }
}

export class VoiceSession {
  #enabled = false
  #turn: Turn | null = null
  #stopping = false
  #state: VoiceState = 'off'
  #reason: VoiceReason | null = null
  #turnIdShown: string | null = null
  #revision = 0
  /** Bumped by every revocation. A claim made under an older epoch is dead. */
  #epoch = 0
  #snapshot: VoiceStateSnapshot
  #capTimer: ReturnType<typeof setTimeout> | null = null
  #watchdog: ReturnType<typeof setTimeout> | null = null
  #flashTimer: ReturnType<typeof setTimeout> | null = null
  #idleTimer: ReturnType<typeof setTimeout> | null = null
  #disposed = false

  constructor(private readonly deps: VoiceSessionDeps) {
    this.#snapshot = this.#build()
  }

  snapshot(): VoiceStateSnapshot {
    return this.#snapshot
  }

  /** Apply the current effective setting: start, re-aim or stop the watcher. Idempotent and synchronous. */
  refresh(): void {
    if (this.#disposed) return
    this.#enabled = this.deps.settings().enabled
    if (!this.#enabled) {
      this.#epoch++
      this.#cancelTurn(null, 'disabled')
      this.deps.chord.refresh()
      this.#clearFlash()
      this.#clearIdle()
      this.#set('off', null)
      return
    }
    this.deps.chord.refresh()
    if (this.#state === 'off') this.#set('idle', null)
    else this.#publish()
  }

  /** The watcher's status changed (helper started, lost, gave up): the snapshot's shortcut field follows. */
  onChordStatus(): void {
    if (!this.#disposed) this.#publish()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#epoch++
    this.#cancelTurn(null, 'disabled')
    this.#clearFlash()
    this.#clearIdle()
    this.#disposed = true
  }

  /** The speech capture finished for the voice lease. The wiring filters out non-voice captures. */
  onSpeechFinished(result: CommandSpeechResult): void {
    const turn = this.#turn
    if (!turn || turn.phase !== 'thinking') return
    if (result.ok) {
      this.#audit('finished')
      this.#endTurn()
      this.#set('idle', null)
      return
    }
    const reason = ((): VoiceReason | null => {
      switch (result.reason) {
        case 'no_speech':
        case 'invalid':
          return 'no_speech'
        case 'recognition_unavailable':
          return 'recognition_unavailable'
        case 'policy_blocked':
          return 'policy_blocked'
        case 'unsupported_engine':
          return 'speech_unavailable'
        default:
          return null
      }
    })()
    this.#audit(reason ? 'finished' : 'cancelled', reason ? { reason } : undefined)
    this.#endTurn()
    if (reason) this.#flash(reason)
    else this.#set('idle', null)
  }

  /**
   * Claim the recognized text of the current sealed turn for the action pipeline. Null unless a hardware-activated
   * turn is waiting on its recognition result and nothing claimed it yet, so text from any other source (the
   * panel, a replay, a second delivery) never becomes a voice action.
   */
  claimTurn(): VoiceTurnClaim | null {
    const turn = this.#turn
    if (this.#disposed || !this.#enabled || !turn || turn.phase !== 'thinking' || turn.claimed) return null
    turn.claimed = true
    const epoch = this.#epoch
    let used = false
    const valid = (): boolean => !used && !this.#disposed && this.#enabled && this.#epoch === epoch
    return {
      turnId: turn.id,
      valid,
      consume: () => {
        if (!valid()) return false
        used = true
        return true
      }
    }
  }

  /**
   * The renderer's report. It can only move the current turn toward failure or, after a device change with speech
   * already captured, on to recognition; a stale turn id is ignored.
   */
  report(report: VoiceReport): void {
    const turn = this.#turn
    if (!turn || turn.id !== report.turnId) return
    if (report.phase === 'capturing') {
      const first = !turn.capturing
      turn.capturing = true
      this.#clearWatchdog()
      // The pill and its sound were waiting for this: the microphone is live.
      if (first && this.#state === 'listening') this.#publish()
      return
    }
    if (report.phase === 'device_changed') {
      // The input device went away after speech was captured: the renderer seals what it has and sends it for
      // recognition, so the turn proceeds exactly as a release would. Nothing is dropped, and a turn that is
      // already thinking (the person let go first) is left alone.
      if (turn.phase !== 'listening') return
      turn.capturing = true
      this.#clearWatchdog()
      this.#audit('device_changed')
      this.#release()
      return
    }
    this.#cancelTurn(report.reason, 'report')
  }

  /** The authority hard-stopped (sign-out, lock, suspend, quit, renderer reset, window hidden, a lease timeout). */
  onHardStop(reason: InputSessionStopReason): void {
    if (this.#stopping) return
    // A hard stop also kills an action that is already past its turn (V03): nothing recognized earlier acts after it.
    this.#epoch++
    if (!this.#turn) return
    this.#cancelTurn(reasonForHardStop(reason), reason)
  }

  /** A meeting reservation was accepted. The authority already revoked any interactive lease. */
  onMeetingReserved(): void {
    if (this.#stopping) return
    this.#epoch++
    if (!this.#turn) return
    this.#cancelTurn('meeting_started', 'meeting')
  }

  /** The renderer crashed, was destroyed or navigated away. */
  onRendererReset(): void {
    this.#epoch++
    if (!this.#turn) return
    this.#cancelTurn('renderer_reset', 'renderer-reset', 'renderer-reset')
  }

  /** A verdict from the watcher. Gating (meeting, onboarding, signed out, locked) already happened there. */
  onChordEvent(event: ChordWatcherEvent): void {
    if (!this.#enabled || this.#disposed) return
    switch (event.type) {
      case 'armed':
      case 'latched':
        this.#begin()
        return
      case 'released':
      case 'latch-ended':
        this.#release()
        return
      case 'aborted':
        if (this.#turn?.phase === 'listening') this.#cancelTurn(null, 'aborted')
        return
      case 'refused':
        // A hold during a meeting: explain, open nothing, touch no capture.
        this.#epoch++
        if (this.#turn) this.#cancelTurn(null, 'superseded')
        this.#audit('refused', { reason: 'meeting_recording' })
        this.#flash('meeting_recording')
        return
      case 'revoked':
        this.#epoch++
        if (this.#turn) this.#cancelTurn(reasonForRevoke(event.cause), `watcher-${event.cause}`)
        return
    }
  }

  #refusal(): VoiceReason | null {
    const { gate } = this.deps
    if (!gate.signedIn()) return 'signed_out'
    if (gate.meetingReserved()) return 'meeting_recording'
    if (gate.onboardingActive()) return 'onboarding_active'
    const availability = gate.availability()
    if (!availability.ok)
      return availability.reason === 'policy_blocked'
        ? 'policy_blocked'
        : availability.reason === 'unauthorized'
          ? 'signed_out'
          : 'speech_unavailable'
    if (gate.explicitLeaseActive()) return 'panel_active'
    if (!this.deps.standalone && !gate.windowVisible()) return 'window_hidden'
    return null
  }

  /**
   * Whether a hold that began now would be accepted. Read at key-down, before the hold is confirmed, to decide whether
   * the microphone may be opened early: it must never open for a turn that would be refused.
   */
  canStart(): boolean {
    return this.#enabled && !this.#disposed && this.#turn === null && this.#refusal() === null
  }

  /** The turn id belongs to the live turn. */
  ownsTurn(turnId: string): boolean {
    return this.#turn?.id === turnId
  }

  /** The person (Escape) abandoned the live turn: nothing is recognized or acted on, and no sentence is shown. */
  abandon(): void {
    if (this.#turn) this.#cancelTurn(null, 'abandoned')
  }

  #begin(): void {
    if (this.#turn?.phase === 'listening') return
    if (this.#turn) this.#cancelTurn(null, 'superseded')
    // A new hold supersedes whatever an earlier turn had in flight.
    this.#epoch++
    this.#clearFlash()
    this.#clearIdle()
    const refusal = this.#refusal()
    if (refusal) {
      this.#audit('refused', { reason: refusal })
      this.#flash(refusal)
      return
    }
    if (!this.deps.activation.mint()) {
      this.#audit('refused', { reason: 'not_ready' })
      this.#flash('not_ready')
      return
    }
    const turn: Turn = { id: this.deps.newTurnId(), phase: 'listening', capturing: false, claimed: false }
    this.#turn = turn
    this.#audit('started', this.deps.standalone ? { reason: 'standalone' } : undefined)
    this.#set('listening', null)
    this.deps.push.begin({ turnId: turn.id, maxMs: VOICE_TURN_MAX_MS })
    this.#capTimer = setTimeout(() => this.#release(), VOICE_TURN_MAX_MS)
    this.#watchdog = setTimeout(() => {
      if (this.#turn === turn && !turn.capturing) this.#cancelTurn('microphone_unavailable', 'no-capture')
    }, START_WATCHDOG_MS)
    void this.deps.speech.prewarm().catch(() => {
      /* recognition reports its own failure when the turn is sealed */
    })
  }

  #release(): void {
    const turn = this.#turn
    if (!turn || turn.phase !== 'listening') return
    turn.phase = 'thinking'
    this.#clearCap()
    this.#set('thinking', null)
    this.deps.push.end({ turnId: turn.id, cancelled: false })
  }

  /**
   * End the turn without recognition. `reason` null is silent (a cancel, quit or toggle). `stopReason` is what the
   * authority hears when a voice lease exists; our own hard stop is not re-entered.
   */
  #cancelTurn(reason: VoiceReason | null, why: string, stopReason: 'cancelled' | 'renderer-reset' = 'cancelled'): void {
    const turn = this.#turn
    if (!turn) return
    if (turn.claimed) this.#epoch++
    this.#audit('cancelled', { reason: reason ?? why })
    this.#stopping = true
    try {
      this.deps.stopVoiceLease(stopReason)
      this.deps.push.end({ turnId: turn.id, cancelled: true })
    } finally {
      this.#stopping = false
    }
    this.#endTurn()
    if (why === 'disabled') return
    if (reason) this.#flash(reason)
    else this.#set('idle', null)
  }

  #endTurn(): void {
    this.#turn = null
    this.#clearCap()
    this.#clearWatchdog()
    this.deps.activation.revoke()
    this.#armIdle()
  }

  #flash(reason: VoiceReason): void {
    this.#clearFlash()
    this.#set('failed', reason)
    this.#flashTimer = setTimeout(() => {
      this.#flashTimer = null
      if (this.#state === 'failed' && !this.#turn) this.#set('idle', null)
    }, FLASH_MS)
    this.#armIdle()
  }

  #armIdle(): void {
    this.#clearIdle()
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = null
      if (this.#turn || this.#disposed) return
      if (this.deps.speechBusyElsewhere()) {
        this.#armIdle()
        return
      }
      void this.deps.speech.releaseIdle().catch(() => {
        /* the next turn restarts the helper */
      })
    }, IDLE_RELEASE_MS)
  }

  #clearCap(): void {
    if (this.#capTimer) clearTimeout(this.#capTimer)
    this.#capTimer = null
  }
  #clearWatchdog(): void {
    if (this.#watchdog) clearTimeout(this.#watchdog)
    this.#watchdog = null
  }
  #clearFlash(): void {
    if (this.#flashTimer) clearTimeout(this.#flashTimer)
    this.#flashTimer = null
  }
  #clearIdle(): void {
    if (this.#idleTimer) clearTimeout(this.#idleTimer)
    this.#idleTimer = null
  }

  #audit(phase: VoiceAuditPhase, detail?: { reason?: string }): void {
    try {
      this.deps.audit?.(phase, detail)
    } catch {
      /* audit is best effort */
    }
  }

  #set(state: VoiceState, reason: VoiceReason | null): void {
    this.#state = state
    this.#reason = reason
    this.#turnIdShown = this.#turn?.id ?? null
    this.#publish()
  }

  #shortcut(): VoiceShortcut {
    if (!this.#enabled) return 'stopped'
    switch (this.deps.chord.status()) {
      case 'running':
      case 'restarting':
        return 'running'
      case 'paused':
        return 'paused'
      case 'inert':
        return 'unavailable'
      default:
        return 'stopped'
    }
  }

  #build(): VoiceStateSnapshot {
    return {
      revision: this.#revision,
      state: this.#state,
      turnId: this.#turnIdShown,
      reason: this.#reason,
      message: this.#reason ? voiceReasonCopy(this.#reason) : null,
      enabled: this.#enabled,
      shortcut: this.#shortcut(),
      ...(this.#state === 'listening' && this.#turn ? { capturing: this.#turn.capturing } : {})
    }
  }

  #publish(): void {
    const next = { ...this.#build(), revision: this.#revision + 1 }
    const prev = this.#snapshot
    const same =
      prev.state === next.state &&
      prev.turnId === next.turnId &&
      prev.reason === next.reason &&
      prev.enabled === next.enabled &&
      prev.shortcut === next.shortcut &&
      prev.capturing === next.capturing
    if (same && this.#revision > 0) return
    this.#revision = next.revision
    this.#snapshot = next
    try {
      this.deps.push.state(next)
    } catch {
      /* the renderer may be gone; the next getState reads the snapshot */
    }
  }
}
