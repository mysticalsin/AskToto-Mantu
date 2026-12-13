/**
 * DictationSession (G22): main's owner of one dictation turn, from held chord to typed insertion.
 * Gates activation, binds the focused field through DictationTargetGuard before opening the mic,
 * runs the pure text pipeline on release, re-verifies the target twice before dispatching, and keeps
 * undelivered drafts (`priorDrafts` + encrypted segment journal). Stop is idempotent; no text is logged.
 * No arrow functions in class property initializers (bytecode build); timers are plain fields.
 */
import type { CommandSpeechResult } from '@shared/command-speech'
import type { InputSessionStopReason } from '@shared/input-session'
import type { DictationShortcut } from '@shared/dictation-status'
import type { VoiceBegin, VoiceReport } from '@shared/voice/voice-turn'
import { VOICE_TURN_MAX_MS } from '@shared/voice/voice-turn'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import {
  DictationTargetGuard,
  type DictationInsertRequest,
  type DictationLease,
  type DictationMode,
  type DictationTarget,
  type PriorDraft
} from '../desktop-contract'
import { DICTATION_ACTOR, DictationSessionContext } from './dictation-context'
import { stripRecognizerMarkers } from './dictation-gate'
import type { DictationMemorySink } from './dictation-memory'
import { runDictationPipeline, type DictationRevisions } from './dictation-pipeline'
import type {
  BoundTarget,
  DictationHostPorts,
  DictationInsertionResult,
  DictationTargetObservation
} from './dictation-ports'
import {
  assistOnAudioFrame,
  assistOnDelivered,
  assistOnListening,
  assistOnTurnEnded,
  assistPipelineOptions,
  createAssistTurnContext,
  type AssistTurnContext,
  type DictationAssistPorts
} from './dictation-assist-hooks'
import type { AudioHealthMetrics } from './audio-health'
import {
  isRescuable,
  reasonForGuardError,
  reasonForHardStop,
  reasonForRevoke,
  reasonForTarget,
  reasonForUnavailable,
  type DictationReason
} from './dictation-reasons'

export type DictationUiState = 'off' | 'idle' | 'starting' | 'listening' | 'thinking' | 'inserting' | 'done' | 'failed'

export type { DictationReason } from './dictation-reasons'

export interface DictationSnapshot {
  readonly revision: number
  readonly state: DictationUiState
  readonly turnId: string | null
  readonly reason: DictationReason | null
  readonly enabled: boolean
  /** Whether the dictation key can do anything right now (see DICTATION_SHORTCUT_STATES). */
  readonly shortcut: DictationShortcut
  /** Optional app name when macOS Secure Event Input blocks dictation. */
  readonly secureInputApp?: string | null
}

export type DictationAuditPhase = 'started' | 'refused' | 'cancelled' | 'finished'

export interface DictationSessionDeps {
  /**
   * The effective setting: `enabled` already resolves the build default, the chord and the managed policy.
   * `language` is `auto` (or absent) or a language tag; a tag wins over detection (G25).
   */
  settings(): { enabled: boolean; language?: string }
  /** The wording-preserving repair run on recognized text before cleanup (vocabulary). Optional. May be async. */
  refine?(text: string): string | Promise<string>
  /** The key watcher's state as the person needs it. Absent (a test), the key counts as running when enabled. */
  shortcut?(): DictationShortcut
  gate: {
    signedIn(): boolean
    meetingReserved(): boolean
    onboardingActive(): boolean
    windowVisible(): boolean
    /** Any lease holds the microphone, or a voice turn is about to. A dictation never preempts and never queues. */
    captureBusy(): boolean
    availability():
      | { ok: true }
      | {
          ok: false
          reason: 'policy_blocked' | 'unsupported_engine' | 'unauthorized' | 'not_installed' | 'model_downloading'
        }
  }
  activation: {
    /** Mint the dictation hardware activation from main's own window frame. False when main cannot. */
    mint(): boolean
    revoke(): void
  }
  /** Hard-stop the dictation lease (a push-to-talk dictation capture), zeroing any PCM it owns. */
  stopLease(reason: 'cancelled' | 'renderer-reset'): void
  speech: { prewarm(): Promise<void> }
  ports: DictationHostPorts
  push: {
    begin(payload: VoiceBegin & { purpose: 'dictation' }): void
    end(payload: { turnId: string; cancelled: boolean }): void
  }
  newTurnId(): string
  now(): number
  audit?(phase: DictationAuditPhase, detail?: { reason?: string }): void
  /** Called synchronously for each draft kept after a dictation ended without a verified insertion. */
  onDraftPreserved?(draft: PriorDraft): void
  /** The snapshot changed (G30): main pushes the renderer-facing status from it. Must not throw into the session. */
  onSnapshot?(snapshot: DictationSnapshot): void
  /** Encrypted segment journal (G26). Every call is contained; absent behaves as before. */
  memory?: DictationMemorySink
  /** Rescue port when recognized words cannot be typed; never called for secure/uncertain writes. */
  rescue?: { copy(text: string): boolean }
  /** Optional assist ports (media auto-pause, audio health, smart spacing, surface polish, clip recovery, insights). */
  assist?: DictationAssistPorts
  /** Called once a target is bound for a turn (carries optional caretRect for Caret Dot placement). */
  onTargetBound?(bound: BoundTarget): void
  /** Called when direct insertion fell back to rescue copy (`copied_instead`). */
  onCopiedInstead?(): void
}

type Phase = 'starting' | 'listening' | 'thinking' | 'inserting'
interface Turn {
  readonly id: string
  readonly mode: DictationMode
  /** The language setting when the key went down. A change while the turn is open does not retarget it. */
  readonly language: string | undefined
  phase: Phase
  capturing: boolean
  /** The recognized text of this turn was taken once. A second delivery is dropped. */
  claimed: boolean
  /** A stop arrived while the target was still being bound: nothing was opened, so nothing is sealed. */
  stopRequested: boolean
  lease: DictationLease | null
  assistCtx: AssistTurnContext | null
}

/** Guard operation ids (`dictation:N`, reset each launch) remembered for the drafts it keeps after their turn ended. */
const OPERATION_MEMORY = 32
const START_WATCHDOG_MS = 5_000
const FLASH_MS = 4_000

export class DictationSession {
  #enabled = false
  #turn: Turn | null = null
  readonly #revisions = new Map<string, DictationRevisions>()
  #stopping = false
  #state: DictationUiState = 'off'
  #reason: DictationReason | null = null
  #secureInputApp: string | null = null
  #turnIdShown: string | null = null
  #revision = 0
  #snapshot: DictationSnapshot
  #capTimer: ReturnType<typeof setTimeout> | null = null
  #watchdog: ReturnType<typeof setTimeout> | null = null
  #flashTimer: ReturnType<typeof setTimeout> | null = null
  #disposed = false
  readonly #turnOfOperation = new Map<string, string>()
  readonly #context: DictationSessionContext
  readonly #guard: DictationTargetGuard

  constructor(private readonly deps: DictationSessionDeps) {
    this.#context = new DictationSessionContext(() => this.#enabled && !this.deps.gate.meetingReserved())
    this.#guard = new DictationTargetGuard(this.#context, {
      now: () => this.deps.now(),
      onDraftPreserved: (draft) => {
        const turnId = this.#turnOfOperation.get(draft.operationId)
        if (turnId !== undefined) this.#journal((sink) => sink.draftPreserved(turnId, draft))
        deps.onDraftPreserved?.(draft)
      }
    })
    this.#snapshot = this.#build()
  }

  snapshot(): DictationSnapshot {
    return this.#snapshot
  }

  /** A turn is starting, listening, being recognized or being inserted. */
  active(): boolean {
    return this.#turn !== null
  }

  ownsTurn(turnId: string): boolean {
    return this.#turn?.id === turnId
  }

  /** Drafts kept from dictations that ended without a verified insertion, oldest first. Never inserts anything. */
  priorDrafts(): readonly PriorDraft[] {
    return this.#guard.priorDrafts({ actor: DICTATION_ACTOR })
  }

  /** The raw and corrected texts of a recent turn (this launch only, in memory), or null for a dropped or unknown turn. */
  revisionsOf(turnId: string): DictationRevisions | null {
    return this.#revisions.get(turnId) ?? null
  }

  /** Feed a 16kHz PCM frame into the optional AudioHealthMonitor while a turn is listening. */
  onAudioFrame(samples: Float32Array): AudioHealthMetrics | null {
    if (this.#disposed || this.#turn?.phase !== 'listening') return null
    return assistOnAudioFrame(this.deps.assist, samples)
  }

  /** The key watcher changed state (started, held back, lost, gave up): push a fresh status. */
  onShortcutChange(): void {
    if (!this.#disposed) this.#set(this.#state, this.#reason)
  }

  /** Apply the current effective setting. Idempotent and synchronous. */
  refresh(): void {
    if (this.#disposed) return
    this.#enabled = this.deps.settings().enabled
    if (!this.#enabled) {
      this.#context.revoke('disabled')
      this.#cancelTurn(null, 'disabled')
      this.#clearFlash()
      this.#set('off', null)
      return
    }
    if (this.#state === 'off') this.#set('idle', null)
  }

  dispose(): void {
    if (this.#disposed) return
    this.#context.revoke('dispose')
    this.#cancelTurn(null, 'disabled')
    this.#clearFlash()
    this.#disposed = true
    this.#revisions.clear()
    this.#guard.dispose()
  }

  /** A verdict from the dictation watcher. Gating by meeting, onboarding and sign-in already ran there too. */
  onChordEvent(event: ChordWatcherEvent): void {
    if (!this.#enabled || this.#disposed) return
    switch (event.type) {
      case 'armed':
        this.#begin('hold')
        return
      case 'latched':
        this.#begin('handsfree')
        return
      case 'released':
      case 'latch-ended':
        this.#stop()
        return
      case 'aborted':
        if (this.#turn?.phase === 'starting' || this.#turn?.phase === 'listening') this.#cancelTurn(null, 'aborted')
        return
      case 'refused':
        // A hold during a meeting: explain, open nothing, touch no capture.
        this.#context.revoke('meeting-refused')
        if (this.#turn) this.#cancelTurn(null, 'superseded')
        this.#audit('refused', { reason: 'meeting_recording' })
        this.#flash('meeting_recording')
        return
      case 'revoked':
        this.#context.revoke(`watcher-${event.cause}`)
        if (this.#turn) this.#cancelTurn(reasonForRevoke(event.cause), `watcher-${event.cause}`)
        return
    }
  }

  /** The chord was released (or the latch ended). Idempotent: with no listening turn it does nothing. */
  stop(): void {
    this.#stop()
  }

  /** The authority hard-stopped (sign-out, lock, suspend, quit, renderer reset, window hidden, a lease timeout). */
  onHardStop(reason: InputSessionStopReason): void {
    if (this.#stopping) return
    this.#context.revoke(reason)
    if (!this.#turn) return
    this.#cancelTurn(reasonForHardStop(reason), reason)
  }

  /** A meeting reservation was accepted. The authority already revoked any interactive lease. */
  onMeetingReserved(): void {
    if (this.#stopping) return
    this.#context.revoke('meeting')
    if (!this.#turn) return
    this.#cancelTurn('meeting_started', 'meeting')
  }

  /** The renderer crashed, was destroyed or navigated away. */
  onRendererReset(): void {
    this.#context.revoke('renderer-reset')
    if (!this.#turn) return
    this.#cancelTurn('renderer_reset', 'renderer-reset', 'renderer-reset')
  }

  /**
   * The person pressed Escape (`user`) or the focused app changed under a dictation that was still listening or
   * being recognized (`focus`). Nothing is typed. Escape is silent; a focus change says why. Once the words are on
   * their way into the field (inserting) it does nothing: a write in flight cannot be recalled.
   */
  cancel(why: 'user' | 'focus'): void {
    const turn = this.#turn
    if (!turn || turn.phase === 'inserting') return
    this.#cancelTurn(why === 'focus' ? 'target_changed' : null, why === 'focus' ? 'focus-lost' : 'user-cancel')
  }

  /** A standalone capture could not open or broke (microphone permission, device). A stale turn id is ignored. */
  captureFailed(turnId: string, reason: DictationReason): void {
    const turn = this.#turn
    if (!turn || turn.id !== turnId || turn.phase === 'inserting') return
    this.#cancelTurn(reason, 'capture-failed')
  }

  /** The renderer's report. It can only move the current turn toward failure; a stale turn id is ignored. */
  report(report: VoiceReport): void {
    const turn = this.#turn
    if (!turn || turn.id !== report.turnId) return
    if (report.phase === 'capturing') {
      turn.capturing = true
      this.#clearWatchdog()
      return
    }
    // G18: the input device changed after speech was captured. The renderer seals and sends what it heard, so the
    // turn is not failed here; the transcript (or a capture failure) still arrives on its own path.
    if (report.phase === 'device_changed') return
    switch (report.reason) {
      case 'device_missing':
      case 'device_lost':
      case 'device_busy':
        this.#cancelTurn(report.reason, 'report')
        return
      case 'policy_blocked':
        this.#cancelTurn('policy_blocked', 'report')
        return
      case 'speech_unavailable':
        this.#cancelTurn('speech_unavailable', 'report')
        return
      case 'recognition_unavailable':
        this.#cancelTurn('recognition_unavailable', 'report')
        return
      case 'no_speech':
        this.#cancelTurn('no_speech', 'report')
        return
      default:
        this.#cancelTurn('microphone_unavailable', 'report')
    }
  }

  /** The speech capture finished for the dictation lease. A success is delivered through `onTranscript`. */
  onSpeechFinished(result: CommandSpeechResult): void {
    const turn = this.#turn
    if (!turn || turn.phase !== 'thinking' || turn.claimed || result.ok) return
    const reason = ((): DictationReason | null => {
      switch (result.reason) {
        case 'no_speech':
        case 'invalid':
          return 'no_speech'
        case 'recognition_unavailable':
          return 'recognition_unavailable'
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
   * The recognized text of the sealed turn. It becomes the guard's draft and, when the field is still the bound
   * one, goes to the insertion port exactly once. Dropped unless a hardware-activated turn is waiting for it.
   */
  onTranscript(text: string): void {
    const turn = this.#turn
    if (this.#disposed || !this.#enabled || !turn || turn.phase !== 'thinking' || turn.claimed || !turn.lease) return
    turn.claimed = true
    const refine = this.deps.refine
    if (!refine) {
      this.#commit(turn, text)
      return
    }
    let pending: string | Promise<string>
    try {
      pending = refine(stripRecognizerMarkers(text))
    } catch {
      this.#commit(turn, text)
      return
    }
    if (typeof pending === 'string') {
      this.#commit(turn, text, pending)
      return
    }
    // Stay in `thinking` until the dictionary answers, so Escape during the read inserts nothing.
    void pending.then(
      (refined) => this.#commitIfWaiting(turn, text, refined),
      () => this.#commitIfWaiting(turn, text)
    )
  }

  #commitIfWaiting(turn: Turn, text: string, refined?: string): void {
    if (this.#disposed || this.#turn !== turn || turn.phase !== 'thinking') return
    this.#commit(turn, text, typeof refined === 'string' ? refined : undefined)
  }

  /** G25: silence and wrappers are dropped. Raw (revision 1) and corrected (revision 2) stay side by side. */
  #commit(turn: Turn, text: string, refined?: string): void {
    const lease = turn.lease
    if (!lease) return
    turn.phase = 'inserting'
    this.#set('inserting', null)
    const piped = runDictationPipeline(text, {
      language: turn.language,
      refine: refined === undefined ? undefined : () => refined,
      ...assistPipelineOptions(this.deps.assist, turn.assistCtx)
    })
    if (piped.kind === 'text') {
      this.#revisions.set(turn.id, piped.revisions)
      if (this.#revisions.size > OPERATION_MEMORY) this.#revisions.delete(this.#revisions.keys().next().value as string)
    }
    // Journaled before any insertion is attempted, so an interruption from here on loses nothing. What is inserted
    // and recovered is the corrected text; the journal keeps the raw text beside it. A dropped capture keeps its raw
    // text only (the reviewed G25 slice: a nonempty rejected capture is never lost).
    this.#journal((sink) =>
      piped.kind === 'text' ? sink.segmentRecognized(turn.id, piped.text, text) : sink.segmentRecognized(turn.id, text)
    )
    void this.#deliver(turn, lease, text, piped)
  }

  #refusal(): DictationReason | null {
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
    if (gate.captureBusy()) return 'capture_busy'
    if (!gate.windowVisible()) return 'window_hidden'
    return null
  }

  #begin(mode: DictationMode): void {
    const current = this.#turn
    if (current) {
      // A duplicate arm while starting or listening is the same hold. While recognizing or inserting, a new hold
      // is refused and the turn in flight keeps going.
      if (current.phase === 'thinking' || current.phase === 'inserting') this.#audit('refused', { reason: 'busy' })
      return
    }
    this.#clearFlash()
    const refusal = this.#refusal()
    if (refusal) {
      this.#audit('refused', { reason: refusal })
      this.#flash(refusal)
      return
    }
    const turn: Turn = {
      id: this.deps.newTurnId(),
      mode,
      language: this.deps.settings().language,
      phase: 'starting',
      capturing: false,
      claimed: false,
      stopRequested: false,
      lease: null,
      assistCtx: null
    }
    this.#turn = turn
    this.#set('starting', null)
    void this.#start(turn)
  }

  async #observe(): Promise<DictationTargetObservation> {
    try {
      return await this.deps.ports.target.captureTarget()
    } catch {
      // A broken adapter is "not ready", never a guess about the focused field.
      return { kind: 'unavailable', reason: 'unsupported' }
    }
  }

  async #start(turn: Turn): Promise<void> {
    const observation = await this.#observe()
    // Revoked, aborted or superseded while the target was being observed: the late answer is discarded.
    if (this.#turn !== turn) return
    if (turn.stopRequested) {
      this.#cancelTurn(null, 'stopped-before-start')
      return
    }
    if (observation.kind !== 'target') {
      this.#refuse(reasonForUnavailable(observation.reason), observation.secureInputApp)
      return
    }
    const targetReason = reasonForTarget(observation.target)
    if (targetReason) {
      this.#refuse(targetReason)
      return
    }
    try {
      const prior = this.#guard.inspect()
      if (prior?.state === 'dispatched') this.#guard.cancel()
      const current = this.#guard.inspect()
      if (current?.state === 'uncertain') {
        this.#guard.reconcile({
          actor: DICTATION_ACTOR,
          operationId: current.operationId,
          outcome: 'no_effect',
          evidenceId: 'session:rearmed'
        })
      }
      turn.lease = this.#guard.begin({
        actor: DICTATION_ACTOR,
        target: observation.target,
        activation: 'dictation-shortcut',
        mode: turn.mode
      })
    } catch (error) {
      this.#refuse(reasonForGuardError(error))
      return
    }
    this.#turnOfOperation.set(turn.lease.id, turn.id)
    if (this.#turnOfOperation.size > OPERATION_MEMORY) {
      this.#turnOfOperation.delete(this.#turnOfOperation.keys().next().value as string)
    }
    if (!this.deps.activation.mint()) {
      this.#abandonDraft()
      this.#refuse('not_ready')
      return
    }
    turn.phase = 'listening'
    turn.assistCtx = createAssistTurnContext(
      turn.id,
      this.deps.now(),
      observation.target,
      turn.language,
      observation.surrounding
    )
    this.deps.onTargetBound?.(observation)
    assistOnListening(this.deps.assist, turn.assistCtx)
    this.#audit('started')
    this.#set('listening', null)
    this.deps.push.begin({ turnId: turn.id, maxMs: VOICE_TURN_MAX_MS, purpose: 'dictation' })
    this.#capTimer = setTimeout(() => this.#stop(), VOICE_TURN_MAX_MS)
    this.#watchdog = setTimeout(() => {
      if (this.#turn === turn && !turn.capturing) this.#cancelTurn('microphone_unavailable', 'no-capture')
    }, START_WATCHDOG_MS)
    void this.deps.speech.prewarm().catch(() => {
      /* recognition reports its own failure when the turn is sealed */
    })
  }

  #stop(): void {
    const turn = this.#turn
    if (!turn) return
    if (turn.phase === 'starting') {
      // Released before the target was bound: there is no capture to seal. `#start` ends the turn quietly.
      turn.stopRequested = true
      return
    }
    if (turn.phase !== 'listening') return
    turn.phase = 'thinking'
    this.#clearCap()
    this.#set('thinking', null)
    this.deps.push.end({ turnId: turn.id, cancelled: false })
  }

  async #deliver(
    turn: Turn,
    lease: DictationLease,
    raw: string,
    piped: ReturnType<typeof runDictationPipeline>
  ): Promise<void> {
    const actor = DICTATION_ACTOR
    const settleFailure = (reason: DictationReason, nothingWritten = true): void => {
      if (this.#turn !== turn) return
      const final =
        nothingWritten && piped.kind === 'text' && isRescuable(reason) && this.#rescue(piped.text)
          ? 'copied_instead'
          : reason
      if (final === 'copied_instead') this.deps.onCopiedInstead?.()
      this.#audit('finished', { reason: final })
      this.#endTurn()
      this.#flash(final)
    }
    try {
      this.#guard.revise(lease, { actor, revision: 1, text: raw })
    } catch (error) {
      this.#abandonDraft()
      settleFailure(reasonForGuardError(error))
      return
    }

    if (piped.kind === 'dropped') {
      this.#abandonDraft()
      settleFailure('no_speech')
      return
    }
    try {
      this.#guard.revise(lease, { actor, revision: 2, text: piped.text })
    } catch (error) {
      this.#abandonDraft()
      settleFailure(reasonForGuardError(error))
      return
    }

    const first = await this.#observe()
    if (this.#turn !== turn) return
    const firstReason = this.#unusable(first)
    if (firstReason) {
      this.#abandonDraft()
      settleFailure(firstReason)
      return
    }
    let request: DictationInsertRequest
    try {
      request = this.#guard.prepare(lease, { actor, currentTarget: (first as { target: DictationTarget }).target })
    } catch (error) {
      this.#abandonDraft()
      settleFailure(reasonForGuardError(error))
      return
    }

    // The guard's one-use dispatch handoff re-checks the field once more, as close to the write as main can.
    const second = await this.#observe()
    if (this.#turn !== turn) return
    const secondReason = this.#unusable(second)
    if (secondReason) {
      this.#abandonDraft()
      settleFailure(secondReason)
      return
    }
    try {
      this.#guard.takeForDispatch(request, { actor, currentTarget: (second as { target: DictationTarget }).target })
    } catch (error) {
      this.#abandonDraft()
      settleFailure(reasonForGuardError(error))
      return
    }

    let result: DictationInsertionResult
    try {
      result = await this.deps.ports.insertion.insert(request)
    } catch {
      // The adapter may or may not have written: that is uncertain, and it is never retried.
      result = { outcome: 'uncertain', evidenceId: 'insertion:adapter-threw' }
    }
    // Revoked while the adapter was working: the turn already ended and the guard holds the outcome as uncertain.
    if (this.#turn !== turn) return

    let verified = false
    try {
      if (result.outcome === 'verified') {
        verified =
          this.#guard.settle(request, {
            actor,
            outcome: 'verified',
            receipt: result.receipt,
            evidenceId: result.evidenceId
          }).state === 'verified'
      } else if (result.outcome === 'unsupported') {
        this.#guard.settle(request, { actor, outcome: 'no_effect', evidenceId: 'insertion:unsupported' })
      } else {
        this.#guard.settle(request, { actor, outcome: result.outcome, evidenceId: result.evidenceId })
      }
    } catch {
      try {
        this.#guard.settle(request, { actor, outcome: 'uncertain', evidenceId: 'insertion:unsettled' })
      } catch {
        /* the guard keeps the record; nothing more can be said about the field */
      }
    }
    if (verified) {
      this.#journal((sink) => sink.inserted(turn.id, piped.text))
      assistOnDelivered(this.deps.assist, turn.assistCtx, piped.text, this.deps.now())
      this.#audit('finished')
      this.#endTurn()
      this.#flash(null, 'done')
      return
    }
    // A refusal that wrote nothing can hand the words over; a refused password field never does.
    const nothingWritten =
      (result.outcome === 'unsupported' || result.outcome === 'no_effect') &&
      !('evidenceId' in result && /secure_field/.test(result.evidenceId))
    settleFailure(result.outcome === 'unsupported' ? 'insertion_unsupported' : 'insertion_failed', nothingWritten)
  }

  /** Hand the cleaned words to the rescue port. True only when it took them; a throw is a refusal. */
  #rescue(text: string): boolean {
    try {
      return this.deps.rescue?.copy(text) === true
    } catch {
      return false
    }
  }

  /** The observation cannot be used for an insertion: unavailable, secure or not editable. */
  #unusable(observation: DictationTargetObservation): DictationReason | null {
    if (observation.kind === 'unavailable') return reasonForUnavailable(observation.reason)
    return reasonForTarget(observation.target)
  }

  /** Interrupt the guard's current dictation so it can never insert. The draft stays kept inside the guard. */
  #abandonDraft(): void {
    try {
      this.#guard.cancel()
    } catch {
      /* a disposed guard has nothing left to interrupt */
    }
  }

  /** The turn never opened a microphone: say why, mint nothing further, free the slot. */
  #refuse(reason: DictationReason, secureInputApp?: string | null): void {
    this.#audit('refused', { reason })
    this.#endTurn()
    this.#flash(reason, 'failed', secureInputApp)
  }

  /**
   * End the turn without recognition. `reason` null is silent (a cancel, quit or toggle). `stopReason` is what the
   * authority hears when a dictation lease exists; our own hard stop is not re-entered.
   */
  #cancelTurn(
    reason: DictationReason | null,
    why: string,
    stopReason: 'cancelled' | 'renderer-reset' = 'cancelled'
  ): void {
    const turn = this.#turn
    if (!turn) return
    this.#audit('cancelled', { reason: reason ?? why })
    if (turn.phase !== 'starting') {
      // Nothing was begun in the renderer while the target was still being bound, so there is nothing to end.
      this.#stopping = true
      try {
        this.deps.stopLease(stopReason)
        this.deps.push.end({ turnId: turn.id, cancelled: true })
      } finally {
        this.#stopping = false
      }
    }
    this.#abandonDraft()
    this.#endTurn()
    if (why === 'disabled') return
    if (reason) this.#flash(reason)
    else this.#set('idle', null)
  }

  #endTurn(): void {
    const ended = this.#turn
    this.#turn = null
    if (ended) {
      this.#journal((sink) => sink.turnEnded(ended.id))
      assistOnTurnEnded(this.deps.assist)
    }
    this.#clearCap()
    this.#clearWatchdog()
    this.deps.activation.revoke()
  }

  #flash(reason: DictationReason | null, state: 'failed' | 'done' = 'failed', secureInputApp?: string | null): void {
    this.#clearFlash()
    this.#set(state, reason, secureInputApp ?? null)
    this.#flashTimer = setTimeout(() => {
      this.#flashTimer = null
      if ((this.#state === 'failed' || this.#state === 'done') && !this.#turn) this.#set('idle', null)
    }, FLASH_MS)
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

  /** Tell the journal; whatever it does, the dictation goes on. */
  #journal(call: (sink: DictationMemorySink) => void): void {
    const sink = this.deps.memory
    if (!sink) return
    try {
      call(sink)
    } catch {
      /* the journal is best effort for the session; it reports its own refusals */
    }
  }

  #audit(phase: DictationAuditPhase, detail?: { reason?: string }): void {
    try {
      this.deps.audit?.(phase, detail)
    } catch {
      /* audit is best effort */
    }
  }

  #set(state: DictationUiState, reason: DictationReason | null, secureInputApp: string | null = null): void {
    this.#state = state
    this.#reason = reason
    this.#secureInputApp = reason === 'secure_field' && secureInputApp ? secureInputApp : null
    this.#turnIdShown = this.#turn?.id ?? null
    this.#snapshot = this.#build()
    try {
      this.deps.onSnapshot?.(this.#snapshot)
    } catch {
      /* a failed push must not disturb the session */
    }
  }

  #build(): DictationSnapshot {
    this.#revision += 1
    return {
      revision: this.#revision,
      state: this.#state,
      turnId: this.#turnIdShown,
      reason: this.#reason,
      enabled: this.#enabled,
      shortcut: this.#enabled ? (this.deps.shortcut?.() ?? 'running') : 'off',
      ...(this.#secureInputApp ? { secureInputApp: this.#secureInputApp } : {})
    }
  }
}
