/**
 * Dictation runtime (G22): the wiring between the dictation session and the rest of main.
 *
 * The voice actions runtime builds one of these from its own deps and calls the same hooks it calls on the voice
 * session (start, refresh, sign-in, hard stop, meeting, renderer reset, speech finished, transcript, report,
 * dispose), so index.ts gains nothing. Dictation has its own chord on its own supervised watcher (the V01 recognizer
 * and helper, a second instance), its own hardware activation kind, its own lease purpose and never the meeting
 * pipeline. This module never opens a microphone: it mints main's own activation and tells the renderer which turn
 * to capture.
 */
import { randomUUID } from 'node:crypto'
import type { CommandMicAvailabilityResult, CommandSpeechResult } from '@shared/command-speech'
import { IPC } from '@shared/ipc'
import type { InputSessionLease, InputSessionStopReason } from '@shared/input-session'
import { applyCustomSpokenRules } from '@shared/inverse-text-normalisation'
import { DEFAULT_DICTATION_SETTINGS, resolveDictationAllowPaste, resolveDictationChordMask, resolveDictationEnabled, resolveDictationKeepWarm, resolveDictationLatch, resolveDictationSounds, resolveDictationToggle } from '@shared/dictation-options'
import { resolveDictationPasteApps } from '@shared/dictation-app-rules'
import { HUD_ARM_AUDIO_MS, HUD_MAX_TURN_MS, HUD_SAMPLE_RATE, HUD_WARM_MS, type AudioHealthWarning, type DictationHudPresentation } from '@shared/dictation-hud'
import type { VoiceActionsSettings } from '@shared/voice-actions-settings'
import { VOICE_ACTIONS_IPC, type VoiceReport } from '@shared/voice/voice-turn'
import type { InputSessionAuthority } from '../../input-session-authority'
import { auditLog } from '../../logger'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import { createVoiceChordWiring, type VoiceChordWiring } from '../../voice/chord-wiring'
import { createMacDictationPorts } from './dictation-insert-mac'
import { createWinDictationPorts } from './dictation-insert-win'
import { stopWinAxHelper, warmWinAxHelper } from '../../win-ax-helper'
import type { DictationCaptureHost, DictationCaptureSink } from './dictation-capture-port'
import { adaptChordEvent } from './dictation-gesture'
import { holdStandaloneMicSlot, releaseStandaloneMicSlot, standaloneSlotReleaseEvent, standaloneStopApplies, type StandaloneMicSlot } from './dictation-standalone'
import { noteDictationKeyDown } from './dictation-dictionary'
import { onCorrectionLearned } from './dictation-dictionary-changed'
import { currentDictationMemory } from './dictation-memory-registry'
import type { DictationMemory, DictationMemorySink } from './dictation-memory'
import { encodePcm16Wav } from './dictation-pcm-wav'
import type { DictationAssistPorts } from './dictation-assist-hooks'
import { currentDictationAssist, type DictationAssistBundle } from './dictation-assist-registry'
import { LivePreviewTranscript } from './live-preview-transcript'
import { createContactsNameIndex, type ContactsNameIndex } from './smart-lists'
import type { SurroundingContext } from './smart-spacing'
import { SpeculativeStreamCoordinator, type SpeculativeDecoder } from './speculative-stream'
import { polishWithFactGuard, type FactGuardedLlmInvoker } from './fact-guarded-polish'
import { registerPendingKnownTerms } from './dictation-pipeline'
import { boostDomainVocabulary } from './vocab-boost'
import { UNSUPPORTED_DICTATION_PORTS, type DictationHostPorts } from './dictation-ports'
import { DICTATION_STATUS_IPC, type DictationShortcut, type DictationStatus } from '@shared/dictation-status'
import { toDictationStatus } from './dictation-status'
import { DictationSession, type DictationAuditPhase, type DictationSnapshot } from './dictation-session'
import { DICTATION_MODEL_RELEASE_MS, dictationReleaseDelayMs, dictationReleaseRetryMs } from './dictation-model-release'

interface WindowLike {
  isDestroyed(): boolean
  isVisible(): boolean
  webContents: { send(channel: string, payload: unknown): void }
}

export interface DictationRuntimeDeps {
  platform?: NodeJS.Platform
  qaIdentity: boolean
  getSettings(): { voiceActions?: VoiceActionsSettings; uiSounds?: boolean }
  requireAuth(): boolean
  authority: Pick<InputSessionAuthority, 'activeLease' | 'hasMeetingReservation' | 'hardStop'> &
    Partial<Pick<InputSessionAuthority, 'preemptAmbientProbe' | 'start' | 'stop'>>
  activation: { mint(): boolean; revoke(): void }
  window(): WindowLike | null | undefined
  onboardingActive(): boolean
  availability(): CommandMicAvailabilityResult
  parakeet: { ensure(): Promise<void>; release?: () => Promise<void>; transcribe?: (pcm: Float32Array) => Promise<string> }
  polishLlm?: FactGuardedLlmInvoker
  brainEntities?: () => readonly string[]
  asrSharedBusy?: () => boolean
  voiceChordMask(): number
  voiceTurnBusy(): boolean
  chordRecorderActive(): boolean
  chord?: VoiceChordWiring
  ports?: DictationHostPorts
  capture?: DictationCaptureHost
  refine?(text: string): string | Promise<string>
  rescue?: { copy(text: string): boolean }
  onBegin?(): void
  notify?(message: string): void
  memory?(): DictationMemory | null
  assist?(): DictationAssistBundle | null
  contactsIndex?: ContactsNameIndex
  now?(): number
  newTurnId?(): string
  audit?(phase: DictationAuditPhase, detail?: { reason?: string }): void
  warmDictionary?(): void
}

export interface DictationRuntime {
  start(): void
  refresh(): void
  onSignedIn(): void
  onHardStop(reason: InputSessionStopReason): void
  onMeetingReserved(): void
  onRendererReset(): void
  onSpeechFinished(sessionId: string, result: CommandSpeechResult): void
  /** True when a dictation lease owns this text (so the voice pipeline and the command panel must not see it). */
  onTranscript(text: string): boolean
  /** True when the report belonged to the dictation turn. */
  report(report: VoiceReport): boolean
  /** A dictation turn is starting, listening, being recognized or inserted. */
  active(): boolean
  snapshot(): DictationSnapshot
  /** The renderer-facing status (G30): fixed copy only, no turn id, no speech or field text. */
  status(): DictationStatus
  dispose(): void
}

/** The lease only a dictation can hold: a hardware-activated push-to-talk dictation capture. */
const isDictationLease = (lease: InputSessionLease | null): lease is InputSessionLease =>
  lease !== null && lease.source === 'push-to-talk' && lease.purpose === 'dictation'

const isAmbientProbe = (lease: InputSessionLease | null): boolean =>
  lease !== null && lease.activation === 'ambient' && lease.source === 'application-probe'

export function createDictationRuntime(deps: DictationRuntimeDeps): DictationRuntime {
  const platform = deps.platform ?? process.platform
  const dictation = (): VoiceActionsSettings['dictation'] | undefined => deps.getSettings().voiceActions?.dictation
  const chordMask = (): number =>
    resolveDictationChordMask(deps.getSettings().voiceActions, platform, deps.voiceChordMask())
  // One effective setting feeds both the session and the watcher. A chord that clashes with the voice hold (or has
  // no keys on this platform) switches dictation off rather than running a helper that could never match.
  const effectiveEnabled = (): boolean =>
    resolveDictationEnabled(dictation(), { qaIdentity: deps.qaIdentity }) && chordMask() !== 0
  const send = (channel: string, payload: unknown): void => {
    const win = deps.window()
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.send(channel, payload)
    } catch {
      /* the renderer may be gone; the turn's own watchdog ends it */
    }
  }
  const capture = deps.capture ?? null
  // The HUD drops a key-down arm after two seconds. Renew it while the hold is still becoming a turn (the focused
  // field can take longer than that to bind), and stop the moment the turn opens or the hold is refused.
  const KEEP_ARM_MS = 1_000
  const KEEP_ARM_MAX = 3
  const STARTING_ARM_MAX = 15
  let dictationArmed = false
  /** True once this key-down became a turn, so a later idle (cancel) is not the idle from before the hold. */
  let holdEngaged = false
  let keepAlive: ReturnType<typeof setTimeout>[] = []
  const stopKeepAlive = (): void => {
    for (const timer of keepAlive) clearTimeout(timer)
    keepAlive = []
  }
  const releaseArm = (): void => {
    stopKeepAlive()
    holdEngaged = false
    if (!dictationArmed) return
    dictationArmed = false
    capture?.disarm?.()
  }
  const armForKeyDown = (): void => {
    noteDictationKeyDown()
    if (!capture) return
    capture.arm?.()
    dictationArmed = true
    holdEngaged = false
    stopKeepAlive()
    // One wait per second, decided when it fires. Idle gives up sooner than a turn that is still starting.
    const tick = (step: number): void => {
      const state = session.snapshot().state
      const holding = state === 'starting' || state === 'listening'
      if (step > (holding ? STARTING_ARM_MAX : KEEP_ARM_MAX)) {
        releaseArm()
        return
      }
      capture.keepArm?.()
    }
    for (let step = 1; step <= STARTING_ARM_MAX + 1; step++) {
      keepAlive.push(setTimeout(() => tick(step), KEEP_ARM_MS * step))
    }
  }
  const windowVisible = (): boolean => {
    const win = deps.window()
    return Boolean(win && !win.isDestroyed() && win.isVisible())
  }
  const gestureMode = (): 'hold' | 'toggle' => (resolveDictationToggle(dictation()) ? 'toggle' : 'hold')
  // The persistent Windows insertion helper (win-ax-server.ts) lives and dies with the dictation watcher.
  const ownsWinInsertHelper = platform === 'win32' && deps.ports === undefined
  const warmInsertHelper = (): void => {
    if (ownsWinInsertHelper && effectiveEnabled()) warmWinAxHelper()
  }
  const chord =
    deps.chord ??
    createVoiceChordWiring({
      enabled: effectiveEnabled,
      requireAuth: deps.requireAuth,
      meetingReserved: () => deps.authority.hasMeetingReservation,
      onboardingExclusive: deps.onboardingActive,
      chordRecorderActive: deps.chordRecorderActive,
      platform,
      chordMask,
      latchEnabled: () => resolveDictationLatch(dictation()),
      onChordEvent: (event: ChordWatcherEvent) => {
        const adapted = adaptChordEvent(gestureMode(), session.active(), event)
        if (adapted) session.onChordEvent(adapted)
      },
      // The key is down but not yet a hold: start opening the microphone so the hold's confirmation delay is not added
      // to the microphone's own. Only where a dictation could start right now; a press that never becomes a hold
      // disarms it (and the host lets go by itself if nothing follows).
      onPending: (phase) => {
        if (!capture) return
        if (phase === 'cancel') releaseArm()
        else if (
          effectiveEnabled() &&
          !session.active() &&
          !capture.busy() &&
          !deps.voiceTurnBusy() &&
          (deps.authority.activeLease === null || isAmbientProbe(deps.authority.activeLease))
        ) {
          armForKeyDown()
        }
      },
      onStatus: () => session.onShortcutChange(),
      audit: (event, data) => auditLog(event, { ...data, chord: 'dictation' })
    })
  let micSlot: StandaloneMicSlot | null = null
  let slotOp = false
  const holdMicSlot = (previous: StandaloneMicSlot | null = null): void => {
    if (!capture || slotOp) return
    slotOp = true
    try {
      const next = holdStandaloneMicSlot(deps.authority, previous)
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
    const previous = micSlot
    micSlot = null
    holdMicSlot(previous)
  }
  const memory = deps.memory ?? currentDictationMemory
  const assistBundle = deps.assist ?? currentDictationAssist
  const contactsIndex = deps.contactsIndex ?? createContactsNameIndex()
  const speculativeStream = new SpeculativeStreamCoordinator()
  const livePreview = new LivePreviewTranscript()
  const HOTMIC_SPEECH_RMS = 0.025
  const HOTMIC_SILENCE_RMS = 0.012
  const HOTMIC_MIN_SPEECH_SAMPLES = Math.round(0.4 * HUD_SAMPLE_RATE)
  const HOTMIC_PAUSE_SILENCE_SAMPLES = Math.round(1.2 * HUD_SAMPLE_RATE)
  let hotMicSpeechSamples = 0
  let hotMicSilenceSamples = 0
  const prefixParts: string[] = []
  let prefixSec = 0
  const speculativeDecoder: SpeculativeDecoder | null = deps.parakeet.transcribe
    ? {
        decodePrefixChunk: async (chunk) => {
          const text = (await deps.parakeet.transcribe!(chunk)).trim()
          const start = prefixSec
          prefixSec += chunk.length / HUD_SAMPLE_RATE
          if (!text) return
          prefixParts.push(text)
          const snap = livePreview.update(start, [{ text, start, end: prefixSec }])
          if (dictation()?.livePillPreview !== false && snap.text) capture?.sendPreview?.(snap.text)
        },
        decodeTailAndFinalize: async (tailPcm) => {
          const tail = tailPcm.length > 0 ? (await deps.parakeet.transcribe!(tailPcm)).trim() : ''
          return [...prefixParts, tail].filter(Boolean).join(' ')
        },
        reset: () => {
          prefixParts.length = 0
          prefixSec = 0
        }
      }
    : null
  const syncSpeculativeDecoder = (): void => {
    speculativeStream.attachDecoder(dictation()?.fastStreamingPreDecode !== false ? speculativeDecoder : null)
  }
  syncSpeculativeDecoder()
  const MAX_RECOVERY_SAMPLES = Math.floor(((HUD_MAX_TURN_MS + HUD_ARM_AUDIO_MS) / 1000) * HUD_SAMPLE_RATE)
  let turnPcmChunks: Float32Array[] = []
  let turnPcmSamples = 0
  let lastWarningKind: AudioHealthWarning['kind'] | null = null
  let boundSurrounding: SurroundingContext | null = null
  const clearTurnAudio = (): void => {
    for (const chunk of turnPcmChunks) chunk.fill(0)
    turnPcmChunks = []
    turnPcmSamples = 0
    hotMicSpeechSamples = 0
    hotMicSilenceSamples = 0
    speculativeStream.reset()
    livePreview.reset()
  }
  const frameRms = (samples: Float32Array): number => {
    let sum = 0
    for (let i = 0; i < samples.length; i += 1) sum += (samples[i] as number) * (samples[i] as number)
    return Math.sqrt(sum / samples.length)
  }
  const stepHotMicEndpoint = (samples: Float32Array): void => {
    if (dictation()?.continuousHotMic !== true || session.snapshot().state !== 'listening' || samples.length === 0) return
    const rms = frameRms(samples)
    if (rms >= HOTMIC_SPEECH_RMS) {
      hotMicSpeechSamples += samples.length
      hotMicSilenceSamples = 0
    } else if (hotMicSpeechSamples >= HOTMIC_MIN_SPEECH_SAMPLES && rms <= HOTMIC_SILENCE_RMS) {
      hotMicSilenceSamples += samples.length
      if (hotMicSilenceSamples >= HOTMIC_PAUSE_SILENCE_SAMPLES) {
        hotMicSpeechSamples = 0
        hotMicSilenceSamples = 0
        session.stop()
      }
    }
  }
  const applyPostRefine = (value: string): string | Promise<string> => {
    const d = dictation()
    let out = value
    const known: string[] = []
    if (d?.customSpokenRules?.length) {
      out = applyCustomSpokenRules(out, d.customSpokenRules)
      for (const r of d.customSpokenRules) if (r.enabled !== false) known.push(r.written)
    }
    const entities = deps.brainEntities?.()
    if (entities && entities.length > 0) {
      out = boostDomainVocabulary(out, { brainEntities: entities })
      known.push(...entities)
    }
    if (known.length > 0) registerPendingKnownTerms(known)
    if (d?.factGuardedPolish === true && deps.polishLlm) return polishWithFactGuard(out, 'polished', deps.polishLlm)
    return out
  }
  const refineTurn = (rawText: string): string | Promise<string> => {
    const base = deps.refine ? deps.refine(rawText) : rawText
    return typeof base === 'string' ? applyPostRefine(base) : base.then((next) => applyPostRefine(next))
  }
  const appendTurnAudio = (samples: Float32Array): void => {
    if (samples.length === 0 || turnPcmSamples >= MAX_RECOVERY_SAMPLES) return
    const room = MAX_RECOVERY_SAMPLES - turnPcmSamples
    const slice = samples.length <= room ? new Float32Array(samples) : new Float32Array(samples.subarray(0, room))
    turnPcmChunks.push(slice)
    turnPcmSamples += slice.length
  }
  const takeTurnWav = (): Uint8Array | undefined => {
    if (turnPcmChunks.length === 0) return undefined
    const wav = encodePcm16Wav(turnPcmChunks, HUD_SAMPLE_RATE)
    clearTurnAudio()
    return wav.byteLength > 0 ? wav : undefined
  }
  const hudWarningFor = (warning: 'clipping' | 'noisy' | 'silent' | null): AudioHealthWarning | null => {
    if (warning === 'clipping') return { kind: 'clipping', message: 'Mic is clipping' }
    if (warning === 'noisy') return { kind: 'low-snr', message: 'Noisy room detected' }
    if (warning === 'silent') return { kind: 'low-snr', message: 'Mic is very quiet' }
    return null
  }
  const assistPorts: DictationAssistPorts = {
    mediaAutoPause: {
      pauseIfPlaying: () =>
        assistBundle()?.mediaAutoPause.pauseIfPlaying() ?? Promise.resolve({ paused: false, targets: [] }),
      resumeIfPaused: () =>
        assistBundle()?.mediaAutoPause.resumeIfPaused() ?? Promise.resolve({ resumed: false, targets: [] })
    },
    audioHealth: {
      analyzeFrame: (samples) =>
        assistBundle()?.audioHealth.analyzeFrame(samples) ?? { peak: 0, truePeakDb: -120, rmsDb: -120, clipRatio: 0, noiseFloorDb: -70, snrDb: 0, silentMs: 0, warning: null },
      reset: () => {
        lastWarningKind = null
        assistBundle()?.audioHealth.reset()
        capture?.sendAudioWarning?.(null)
      }
    },
    onAudioHealth: (metrics) => {
      if (!assistBundle()) return
      const mapped = hudWarningFor(metrics.warning)
      const nextKind = mapped?.kind ?? null
      if (nextKind === lastWarningKind) return
      lastWarningKind = nextKind
      capture?.sendAudioWarning?.(mapped)
    },
    voiceInsights: { recordUtterance: (record) => assistBundle()?.voiceInsights.recordUtterance(record) ?? Promise.resolve(false) },
    clipRecovery: {
      beginCapture: (id, meta, audioBuffer) => assistBundle()?.clipRecovery.beginCapture(id, meta, audioBuffer) ?? Promise.resolve({ ok: false }),
      completeCapture: (id, details) => assistBundle()?.clipRecovery.completeCapture(id, details) ?? Promise.resolve({ ok: false })
    },
    readTurnAudio: () => (dictation()?.clipRecovery !== false ? takeTurnWav() : undefined),
    readSurrounding: () => boundSurrounding ?? assistBundle()?.ports.readSurrounding?.() ?? null,
    contactsIndex,
    readSettings: () => {
      const d = dictation()
      if (!d) return undefined
      const { mediaAutoPause, audioHealthAlerts, smartSpacing, polishLevels, emailSignOff, smartLinks, voiceSnippets, clipRecovery, voiceInsights, autoLists } = d
      return { mediaAutoPause, audioHealthAlerts, smartSpacing, polishLevels, emailSignOff, smartLinks, voiceSnippets, clipRecovery, voiceInsights, autoLists }
    }
  }
  let whisperTimer: ReturnType<typeof setTimeout> | null = null
  const clearWhisperTimer = (): void => {
    if (!whisperTimer) return
    clearTimeout(whisperTimer)
    whisperTimer = null
  }
  const stopCorrectionWhisper = onCorrectionLearned((pair) => {
    if (!effectiveEnabled() || dictation()?.memoryWhisper === false) return
    clearWhisperTimer()
    capture?.sendWhisper?.({ heard: pair.heard, written: pair.written, undoId: pair.undoId ?? null })
    whisperTimer = setTimeout(() => {
      whisperTimer = null
      capture?.sendWhisper?.(null)
    }, 5_000)
    whisperTimer.unref?.()
  })
  let pasteHintActive = false
  let warmed = false
  let modelTicket = 0
  let releaseTail: Promise<void> = Promise.resolve()
  let releaseTimer: ReturnType<typeof setTimeout> | null = null
  const clearModelRelease = (): void => {
    if (!releaseTimer) return
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
  const releaseInputs = (state: string) => ({
    warmed,
    meetingOrImportBusy: deps.asrSharedBusy?.() === true,
    voiceBusy: deps.voiceTurnBusy(),
    state
  })
  const memorySink: DictationMemorySink = {
    segmentRecognized: (turnId, text, raw) => memory()?.sink.segmentRecognized(turnId, text, raw),
    draftPreserved: (turnId, draft) => memory()?.sink.draftPreserved(turnId, draft),
    inserted: (turnId, text) => memory()?.sink.inserted(turnId, text),
    turnEnded: (turnId) => memory()?.sink.turnEnded(turnId)
  }
  const session: DictationSession = new DictationSession({
    settings: () => ({ enabled: effectiveEnabled(), language: dictation()?.language }),
    refine: refineTurn,
    shortcut: (): DictationShortcut => {
      switch (chord.status()) {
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
    },
    gate: {
      signedIn: () => deps.requireAuth(),
      meetingReserved: () => deps.authority.hasMeetingReservation,
      onboardingActive: () => deps.onboardingActive(),
      // Standalone capture does not depend on the Métis window being shown, nor on a lease of the main window.
      windowVisible: capture ? () => true : windowVisible,
      captureBusy: () =>
        capture !== null
          ? capture.busy() ||
            deps.voiceTurnBusy() ||
            (deps.authority.activeLease !== null && !isAmbientProbe(deps.authority.activeLease))
          : deps.authority.activeLease !== null || deps.voiceTurnBusy(),
      availability: () => deps.availability()
    },
    activation: capture ? { mint: () => true, revoke: () => undefined } : deps.activation,
    stopLease: (reason) => {
      if (!capture && isDictationLease(deps.authority.activeLease)) deps.authority.hardStop(reason)
    },
    speech: {
      prewarm: () => {
        warmed = true
        modelTicket += 1
        clearModelRelease()
        const ticket = modelTicket
        return releaseTail.then(() => {
          if (ticket !== modelTicket || !warmed) return
          return deps.parakeet.ensure()
        })
      }
    },
    ports:
      deps.ports ??
      (platform === 'darwin'
        ? createMacDictationPorts({
            platform,
            now: deps.now,
            allowPaste: () => resolveDictationAllowPaste(dictation()),
            pasteApps: () => resolveDictationPasteApps(dictation()),
            audit: (detail) => auditLog('dictation.insert', { ...detail })
          })
        : platform === 'win32'
          ? createWinDictationPorts({
              platform,
              now: deps.now,
              allowPaste: () => resolveDictationAllowPaste(dictation()),
              pasteApps: () => resolveDictationPasteApps(dictation()),
              audit: (detail) => auditLog('dictation.insert', { ...detail, platform })
            })
          : UNSUPPORTED_DICTATION_PORTS),
    memory: memorySink,
    assist: assistPorts,
    onTargetBound: (bound) => {
      clearTurnAudio()
      boundSurrounding = bound.surrounding ?? null
      if (pasteHintActive) {
        pasteHintActive = false
        capture?.sendPasteHint?.(null)
      }
      capture?.setCaretAnchor?.(bound.caretRect ?? null)
    },
    onCopiedInstead: () => {
      if (dictation()?.pasteRecoveryHint === false) return
      pasteHintActive = true
      capture?.sendPasteHint?.({ shortcut: platform === 'darwin' ? 'Cmd+V' : 'Ctrl+V' })
    },
    rescue: deps.rescue ? { copy: (text) => resolveDictationAllowPaste(dictation()) && deps.rescue?.copy(text) === true } : undefined,
    onSnapshot: (snapshot) => {
      if (snapshot.state === 'idle' || snapshot.state === 'off' || snapshot.state === 'done' || snapshot.state === 'failed') {
        clearTurnAudio()
        boundSurrounding = null
        if (lastWarningKind !== null) {
          lastWarningKind = null
          capture?.sendAudioWarning?.(null)
        }
        if (pasteHintActive && (snapshot.state === 'idle' || snapshot.state === 'off')) {
          pasteHintActive = false
          capture?.sendPasteHint?.(null)
        }
      }
      // A refusal or a cancel takes the key-down arm back. Starting and listening still need it. Idle before the
      // hold engages is the key-down itself, so that idle must not close the microphone.
      if (snapshot.state === 'starting' || snapshot.state === 'listening') holdEngaged = true
      const keyDownIdle = snapshot.state === 'idle' && !holdEngaged
      const keepArm = snapshot.state === 'starting' || snapshot.state === 'listening' || keyDownIdle
      if (dictationArmed && !keepArm) releaseArm()
      const baseStatus = toDictationStatus(snapshot)
      const status = capture ? { ...baseStatus, standaloneHud: true } : baseStatus
      send(DICTATION_STATUS_IPC.state, status)
      capture?.show(status)
      // With a standalone indicator the failure is shown there. A notification stands in only when it cannot be.
      const shown = capture ? capture.canShow() : windowVisible()
      if (status.state === 'failed' && status.message !== null && !shown) deps.notify?.(status.message)
      scheduleModelRelease(snapshot.state)
    },
    push: {
      begin: (payload) => {
        dictationArmed = false
        stopKeepAlive()
        deps.onBegin?.()
        if (capture) {
          holdMicSlot()
          capture.begin({ turnId: payload.turnId, maxMs: payload.maxMs })
        } else send(VOICE_ACTIONS_IPC.begin, payload)
      },
      end: (payload) => {
        if (capture) {
          releaseMicSlot(true)
          capture.end(payload)
        } else send(VOICE_ACTIONS_IPC.end, payload)
      }
    },
    newTurnId: deps.newTurnId ?? randomUUID,
    now: deps.now ?? Date.now,
    audit: deps.audit ?? ((phase, detail) => auditLog('dictation.turn', { phase, ...detail }))
  })
  async function unloadRecognizer(ticket: number): Promise<void> {
    if (ticket !== modelTicket) return
    if (dictationReleaseDelayMs(releaseInputs(session.snapshot().state)) === null) return
    warmed = false
    await deps.parakeet.release?.()
  }
  function onModelReleaseDue(): void {
    releaseTimer = null
    const inputs = releaseInputs(session.snapshot().state)
    if (dictationReleaseRetryMs(inputs) !== null) {
      armModelRelease()
      return
    }
    if (dictationReleaseDelayMs(inputs) === null) return
    const ticket = modelTicket
    releaseTail = releaseTail
      .catch(() => undefined)
      .then(() => unloadRecognizer(ticket))
      .catch(() => undefined)
  }
  function armModelRelease(): void {
    if (releaseTimer) return
    const timer = setTimeout(onModelReleaseDue, DICTATION_MODEL_RELEASE_MS)
    releaseTimer = timer
    timer.unref?.()
  }
  function scheduleModelRelease(state: string): void {
    const inputs = releaseInputs(state)
    if (dictationReleaseDelayMs(inputs) === null && dictationReleaseRetryMs(inputs) === null) {
      clearModelRelease()
    } else {
      armModelRelease()
    }
    if (state === 'idle' || state === 'done' || state === 'failed' || state === 'off') deps.warmDictionary?.()
  }
  const sink: DictationCaptureSink = {
    capturing: (turnId) => session.report({ turnId, phase: 'capturing' }),
    failed: (turnId, reason) => session.captureFailed(turnId, reason),
    transcript: (turnId, text) => {
      if (session.ownsTurn(turnId)) session.onTranscript(text)
    },
    nothing: (turnId, reason) => {
      if (session.ownsTurn(turnId)) session.onSpeechFinished({ ok: false, reason })
    },
    abandon: (why) => session.cancel(why === 'escape' ? 'user' : 'focus'),
    onAudioFrame: (samples) => {
      session.onAudioFrame(samples)
      if (dictation()?.fastStreamingPreDecode !== false) speculativeStream.push(samples)
      if (dictation()?.clipRecovery !== false) appendTurnAudio(samples)
      stepHotMicEndpoint(samples)
    },
    onHudAction: (action, id) => {
      if (action === 'undo-whisper') {
        clearWhisperTimer()
        capture?.sendWhisper?.(null)
        if (id) void memory()?.dictionaryRemove({ id }).catch(() => undefined)
      }
    }
  }
  capture?.attach(sink)
  const buildPresentation = (): DictationHudPresentation => {
    const d = dictation()
    return {
      style: d?.hudStyle ?? DEFAULT_DICTATION_SETTINGS.hudStyle,
      pillLayout: d?.hudPillLayout ?? DEFAULT_DICTATION_SETTINGS.hudPillLayout,
      glassTint: d?.hudGlassTint ?? DEFAULT_DICTATION_SETTINGS.hudGlassTint,
      glassSize: d?.hudGlassSize ?? DEFAULT_DICTATION_SETTINGS.hudGlassSize,
      glassIdleOpacity: d?.hudGlassIdleOpacity ?? DEFAULT_DICTATION_SETTINGS.hudGlassIdleOpacity,
      edgeSide: d?.hudEdgeSide ?? DEFAULT_DICTATION_SETTINGS.hudEdgeSide,
      handsFree: resolveDictationLatch(d),
      livePillPreview: d?.livePillPreview !== false
    }
  }
  let lastIndicatorKey: string | null = null
  let lastMeetingDockPref: boolean | null = null
  let lastNotchEarsPref: boolean | null = null
  let meetingPresenceTimer: ReturnType<typeof setTimeout> | null = null
  let meetingStartedAt: number | null = null
  const clearMeetingPresence = (hideSurface = true): void => {
    if (meetingPresenceTimer !== null) clearTimeout(meetingPresenceTimer)
    meetingPresenceTimer = null
    meetingStartedAt = null
    if (hideSurface) {
      capture?.sendMeetingDock?.(null)
      capture?.sendNotchEars?.(null)
    }
  }
  const syncMeetingPresence = (): void => {
    const d = dictation()
    const earsOn = d?.meetingNotchEars === true
    const dockOn = d?.meetingEdgeDock === true
    if (!deps.authority.hasMeetingReservation || (!earsOn && !dockOn)) {
      clearMeetingPresence(true)
      return
    }
    const nowFn = deps.now ?? Date.now
    meetingStartedAt ??= nowFn()
    const elapsedSec = Math.max(0, Math.floor((nowFn() - meetingStartedAt) / 1000))
    capture?.sendNotchEars?.(earsOn ? { active: true, elapsedSec, micLabel: 'Mic', paused: false, systemAudio: true } : null)
    capture?.sendMeetingDock?.(dockOn && !earsOn ? { active: true, paused: false, elapsedSec, speaker: 'idle', level: 0.25 } : null)
  }
  const previewMeetingSurface = (kind: 'dock' | 'ears'): void => {
    if (session.active() || capture?.busy() || deps.voiceTurnBusy() || deps.authority.hasMeetingReservation) return
    clearMeetingPresence(true)
    if (kind === 'ears') capture?.sendNotchEars?.({ active: true, elapsedSec: 12, micLabel: 'Mic', paused: false, systemAudio: true })
    else capture?.sendMeetingDock?.({ active: true, paused: false, elapsedSec: 12, speaker: 'me', level: 0.62 })
    meetingPresenceTimer = setTimeout(() => {
      meetingPresenceTimer = null
      if (!deps.authority.hasMeetingReservation) clearMeetingPresence(true)
    }, 2_200)
    meetingPresenceTimer.unref?.()
  }

  const indicatorKey = (p: DictationHudPresentation, displayId: string | null): string =>
    [p.style, p.pillLayout, p.glassTint, p.glassSize, p.glassIdleOpacity, p.edgeSide, displayId ?? ''].join('|')

  const configureCapture = (previewOnStyleChange = false): void => {
    syncSpeculativeDecoder()
    const d = dictation()
    const presentation = buildPresentation()
    const displayId = d?.hudDisplayId ?? null
    const nextKey = indicatorKey(presentation, displayId)
    const dockPref = d?.meetingEdgeDock === true
    const earsPref = d?.meetingNotchEars === true
    const styleChanged = lastIndicatorKey !== null && nextKey !== lastIndicatorKey
    const dockTurnedOn = lastMeetingDockPref === false && dockPref
    const earsTurnedOn = lastNotchEarsPref === false && earsPref
    lastIndicatorKey = nextKey
    lastMeetingDockPref = dockPref
    lastNotchEarsPref = earsPref
    capture?.configure({
      enabled: effectiveEnabled(),
      warmMs: resolveDictationKeepWarm(d) && effectiveEnabled() ? HUD_WARM_MS : 0,
      cues: resolveDictationSounds(d, deps.getSettings().uiSounds),
      presentation,
      displayId,
      menuBarActivityGlyph: d?.menuBarActivityGlyph !== false,
      meetingEdgeDock: dockPref
    })
    if (deps.authority.hasMeetingReservation) {
      syncMeetingPresence()
    } else if (previewOnStyleChange && effectiveEnabled()) {
      if (earsTurnedOn) previewMeetingSurface('ears')
      else if (dockTurnedOn) previewMeetingSurface('dock')
      else if (styleChanged && !session.active() && !capture?.busy() && !deps.voiceTurnBusy()) {
        capture?.previewIndicator?.(2_200)
      }
    }
  }
  return {
    start() {
      chord.start()
      session.refresh()
      configureCapture(false)
      warmInsertHelper()
      deps.warmDictionary?.()
    },
    refresh() {
      // The watcher reads the same effective setting, so refresh starts, re-aims or stops its helper.
      session.refresh()
      chord.refresh()
      configureCapture(true)
      warmInsertHelper()
      deps.warmDictionary?.()
    },
    onSignedIn: () => chord.onSignedIn(),
    onHardStop(reason) {
      chord.onInputSessionStop(reason)
      // The main window hiding, a renderer reset or a lease change cannot end a capture that is not in that window.
      // The slot is already gone when this runs from the authority; take it back for the rest of the turn.
      // An owner change must not re-take it: that start is still on the stack and would recurse.
      if (!capture || standaloneStopApplies(reason)) {
        releaseMicSlot(false)
        session.onHardStop(reason)
      } else if (reason !== 'owner-replaced') restoreMicSlot()
      else releaseMicSlot(false)
    },
    onMeetingReserved: () => {
      session.onMeetingReserved()
      syncMeetingPresence()
    },
    onRendererReset() {
      if (!capture) session.onRendererReset()
    },
    onSpeechFinished(sessionId, result) {
      const lease = deps.authority.activeLease
      if (isDictationLease(lease) && lease.sessionId === sessionId) session.onSpeechFinished(result)
    },
    onTranscript(text) {
      // A standalone capture delivers its own text; a transcript from the main window is never a dictation's.
      if (capture) return false
      if (!isDictationLease(deps.authority.activeLease)) return false
      try {
        session.onTranscript(text)
      } catch {
        /* the session reports its own failures; a throw must not reach the capture */
      }
      return true
    },
    report(report) {
      if (!session.ownsTurn(report.turnId)) return false
      session.report(report)
      return true
    },
    active: () => session.active(),
    snapshot: () => session.snapshot(),
    status: () => {
      const base = toDictationStatus(session.snapshot())
      return capture ? { ...base, standaloneHud: true } : base
    },
    dispose() {
      registerPendingKnownTerms([])
      clearMeetingPresence(false)
      stopCorrectionWhisper()
      clearWhisperTimer()
      clearTurnAudio()
      modelTicket += 1
      warmed = false
      clearModelRelease()
      releaseArm()
      releaseMicSlot(false)
      chord.stop()
      session.dispose()
      capture?.dispose()
      if (ownsWinInsertHelper) stopWinAxHelper()
    }
  }
}
