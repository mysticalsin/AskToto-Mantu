import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { METIS_PACKAGE_PROFILE } from '@shared/package-profile'
import { afterFirstPaint } from './after-first-paint'
import { mayDispatchCompanionAsrHost } from './asr-companion-host'
import { ensureWhisperWorkerProfile } from './whisper-profile-admission'
import { collapseRepeatedPhrase, isNonSpeechLine, repeatKey } from '@shared/transcript-filter'
import { detectLanguage, detectLanguages } from '@shared/lang-id'
import type { EnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { effectiveCloudSttProvider } from '@shared/cloud-stt-provider'
import {
  resolveNova3LanguageQuery,
  resolveNova3LanguageQueryPinned,
  resolveSonioxLanguageConfig,
  resolveSonioxLanguageConfigPinned,
  type Nova3LanguageQuery,
  type SonioxLanguageConfig
} from '@shared/cloud-stt-language'
import { canUpgradeSpeakerLabel } from '@shared/speaker-names'
import { WHISPER_WORKLET_SRC } from './whisper-worklet-src'
import { CLOUD_CAPTURE_WORKLET_SRC } from './cloud-capture-worklet-src'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { isWindows } from './keys'
import { compileEntityCasingCandidates, applyEntityCasingCompiled } from './entity-casing'
import { transcriptToText } from './transcript'
import { withoutProvisionalCaptions, withoutSettledDraft, withoutUnstablePartialTail } from './listen-captions'
import { evictOldest } from './bounded-map'
import { journalCommittedLine, labelCommittedLine, retractCommittedLine } from './meeting-journal-seam'
import { shouldUseBundledAsr } from './asr-offline'
import { withDiagnosedThemNote } from './screen-permission-copy'
import { sysRetryDelayMs } from './loopback-retry'
import type { CloudSpeechController } from './cloud-speech-controller'
import type { CloudSpeechEvent } from '@shared/cloud-speech'
import type { Track } from '@shared/contracts/speech'
import type { BrokerSpeechSettingsLoaded } from '@shared/broker-speech-settings'
import {
  cloudFinalLineFields,
  cloudSpeechTranscriptSegment,
  cloudSpeechListenOwnerCallbacks,
  cloudSpeechConsentMatches,
  startCloudSpeechSession,
  type CloudSpeechConsentAcknowledgement
} from './cloud-speech-listen'
import {
  audioSourceForTracks,
  captureHealthForTrack,
  captureHealthIfCurrent,
  createListenCaptureState,
  listenSpeechEngine,
  micLostState,
  micRecoveredState,
  micSelectionOutcome,
  sameCaptureHealth,
  speakerEmbedResultIsStale,
  shouldShowNoSpeechWarning,
  systemAudioWanted, themRecoveryFailureIsNoop
} from './listen-capture-state'
import type { CaptureDegraded, CaptureHealth, CaptureSelectionOutcome } from './listen-capture-state'
import {
  settleStopCallbacks,
  stopBannerError,
  stopDrainNoProgressMs,
  type StopDrainCallback,
  type StopDrainOperation,
  type StopDrainOutcome
} from './listen-stop-drain'
import {
  createListenAudioChannels,
  playListenChime,
  releaseBrokerRetainedCapture,
  type BrokerRetainedCapture,
  type ListenAudioChannel,
  type ListenMicCapture
} from './listen-audio-channels'
export { playListenChime } from './listen-audio-channels'
import { acquireLoopback, acquireMic, createListenAudioRecovery } from './listen-audio-recovery'
export { acquireLoopback } from './listen-audio-recovery'
import { failBrokerCaptureRecovery, themDeviceChangeAction } from './listen-audio-recovery'
export { themDeviceChangeAction, themTracksLookDead } from './listen-audio-recovery'
export {
  captureHealthForTrack,
  captureHealthIfCurrent,
  degradedAfterMicRecovery,
  micSelectionOutcome,
  speakerEmbedResultIsStale,
  shouldShowNoSpeechWarning,
  themRecoveryFailureIsNoop
} from './listen-capture-state'
export type { CaptureDegraded, CaptureHealth, CaptureSelectionOutcome } from './listen-capture-state'
export { sysRetryDelayMs }
export { cloudSttLanguageForListen } from './listen-cloud-language'
import {
  PROBE_EVERY,
  PROBE_MIN_WORDS_AGGRESSIVE,
  PROBE_WINDOW_BUDGET,
  SWITCH_AFTER,
  advanceLanguageProbe,
  probeMinWords,
  probeResultIsStale,
  shouldProbeLanguageWindow
} from './listen-language-probe'
import {
  admissionDeniedMessage,
  CLOUD_LANGUAGE_NEXT_START_MSG,
  LOADING_DROPPED_MSG,
  transcriptionBehindNote,
  MIC_LOST_MSG,
  MIC_RECOVERY_FAILED_MSG,
  OFFLINE_MSG,
  RECONNECTING_MSG,
  THEM_LOST_MSG,
  THEM_SILENT_MSG,
  captureStartFailureMessage,
  looksLikeNetworkError,
  missingSideCapture,
  noteAfterDecodedWindow,
  revokedCaptureMessage
} from './listen-notes'
import { cloudTrackListeners, isCloudTrackNote, withoutCloudTrackNotes } from './listen-cloud-track'
import { gateStartEngine, loadParakeet, noteAfterCapture, whisperFallbackGate } from './listen-engine-fallback'
import { createOnDeviceSwitch, legacyStartRefusal } from './listen-on-device-switch'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import { feedParakeetWindow, windowHadSpeech, withParakeetStallNote } from './listen-parakeet-window'
import { applyTermCorrector, compileTermCorrector } from './asr-term-corrector'
import type { MeetingPhase } from '@shared/meeting-phase'
import type { AudioSource, BrokerStartInput, ListenApi } from './listen-api-types'
import {
  initialListenSession,
  isListenSessionLive,
  listenPhaseReducer,
  projectListenView,
  telemetryPatch,
  type ListenPhaseAction,
  type ListenSessionState
} from './listen-phase-reducer'
export type { AudioSource, ListenApi } from './listen-api-types'
import { dropSupersededPartials, feedEmptyIsEcho, trimQueue } from './listen-queue-policy'
import { classifyTurn, type TurnTrigger } from './listen-question'
import { recognizerStatusFor, statusAfterLanguageChange, type RecognizerStatus } from './listen-recognizer-status'
export {
  advanceLanguageProbe,
  probeMinWords,
  probeResultIsStale,
  shouldProbeLanguageWindow
} from './listen-language-probe'
export { looksLikeNetworkError, noteAfterDecodedWindow } from './listen-notes'
export { dropSupersededPartials, feedEmptyIsEcho, trimQueue } from './listen-queue-policy'
export { isQuestion } from './listen-question'
export { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'

const SR = 16000
const NO_SPEECH_WARNING_MS = 30_000

// The AudioWorklet module is loaded from an inlined Blob URL (created once, reused) so it resolves in
// both the Vite dev server and the packaged Electron build. See whisper-worklet-src.ts for the why.
let _workletUrl: string | null = null
function whisperWorkletUrl(): string {
  if (!_workletUrl) {
    _workletUrl = URL.createObjectURL(new Blob([WHISPER_WORKLET_SRC], { type: 'application/javascript' }))
  }
  return _workletUrl
}
let _cloudWorkletUrl: string | null = null
function cloudCaptureWorkletUrl(): string {
  if (!_cloudWorkletUrl) {
    _cloudWorkletUrl = URL.createObjectURL(new Blob([CLOUD_CAPTURE_WORKLET_SRC], { type: 'application/javascript' }))
  }
  return _cloudWorkletUrl
}
const WINDOW_SEC = 6
// ASR quality (1B.2a) — ~3.2 min of audio; drop oldest under backpressure if the model is slow/failed to
// load. Bumped from 24 (a small headroom increase, still bounded memory: ≤6s * 16kHz mono Float32Arrays,
// worst case ~12 MB total) since trimQueue below can now spend a LITTLE more room protecting the newest
// window of each speaker rather than trimming right up against the edge.
const MAX_QUEUE = 32
const PROBE_HOLD_MS = 4000 // how long an un-pinned Whisper window waits for the Parakeet language probe
const PARAKEET_FEED_TIMEOUT_MS = 5000 // a single Parakeet window shouldn't take longer than this to transcribe
const STOP_FLUSH_ACK_TIMEOUT_MS = 4000
const NATIVE_STOP_DRAIN_NO_PROGRESS_MS = PARAKEET_FEED_TIMEOUT_MS + 1000
// Cross-line half of the repetition-loop guard (intra-line half = collapseRepeatedPhrase): a looping
// decoder returns the identical line for window after window; real speech repeats the same normalized
// line at most once. Two consecutive copies stay, the rest of the run is dropped.
const MAX_CONSECUTIVE_DUPES = 2
const PARAKEET_MAX_FAILURES = 3 // consecutive Parakeet failures → fall back to Whisper for the rest of the session
const PARAKEET_EMPTY_RUN_MAX = 5 // consecutive '' returns on flowing audio → treat as engine stall, fall back to Whisper
const THEM_WATCHDOG_MS = 20_000 // 20 s with the 'them' channel open but no window emitted → surface soft note
type Speaker = 'them' | 'you'
type LiveAudioWindow = { audio: Float32Array; speaker: Speaker; partial?: boolean; startedAt?: number }

type Channel = ListenAudioChannel
type MicCapture = ListenMicCapture
/** Escapes regex metacharacters so a user-typed correction word can't corrupt the pattern. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function useListen(
  onQuestion?: (line: TranscriptLine, trigger: TurnTrigger) => void,
  corrections?: { from: string; to: string }[],
  // Fired on a mid-session Parakeet→Whisper fallback. Deliberately NOT surfaced as a live error state —
  // it's a background engine swap, not something worth interrupting the meeting for — so the caller can
  // persist it to Settings (a checkable trace) instead of the UI showing an alarming banner.
  onEngineFallback?: (reason: string) => void,
  // Preferred microphone deviceId ('' = system default). Read through a ref so a change mid-session takes
  // effect on the next (re)acquire without re-subscribing anything.
  micDeviceId?: string,
  // Canonical people/account names from the brain (brain:entityNames), for the ASR entity-casing bias —
  // spells a known name correctly (e.g. "l'oreal" -> "L'Oréal") without any fuzzy/phonetic guessing. Gated
  // by settings.asrEntityBias in App.tsx (pass undefined/[] to disable). Applied AFTER asrCorrections so
  // an explicit user correction always wins.
  entityNames?: string[],
  // MQA-270 (B7): the configured ASR engine, so the whisper prewarm below can skip itself on parakeet/
  // apple sessions instead of loading an unused worker + ORT wasm + whisper-base weights that start()
  // will immediately terminate. Undefined means Settings has not resolved yet, so no engine is guessed.
  asrEngine?: string,
  // docs/asr/QUALITY.md — prewarm the quality the user will actually start with (default Best). A Fast
  // prewarm + Best start() used to terminate the warm worker and reload, so first Listen on the default
  // path sat behind a cold large-model load. Fast is a power option: only that setting prewarms Fast.
  asrQuality?: 'best' | 'fast',
  // Managed enterprise-live profile (CLOUD_ONLY blocks local Whisper/Parakeet/Apple with an honest error).
  enterpriseLive?: EnterpriseLiveProfile,
  /** Settings.cloudSttProvider — Nova-3 / Soniox selection for managed cloud Listen. */
  cloudSttProvider?: string,
  /** Settings.profile.name for mic-side cloud speaker labels. */
  micProfileName?: string,
  brokerSpeech?: BrokerSpeechSettingsLoaded
): ListenApi {
  const [state, setReactState] = useState({
    phase: 'idle' as MeetingPhase, admitted: false, listening: false, capturing: false, paused: false,
    ready: false, loading: false, error: null as string | null, loadingPct: null as number | null,
    qualityDegraded: false, captureDegraded: null as CaptureDegraded | null,
    captureHealth: null as CaptureHealth | null, noSpeechWarning: false,
    recognizerStatus: null as RecognizerStatus | null,
    endedBy: null as { reason: string; startedAt: number } | null
  })
  const sessionRef = useRef(initialListenSession())
  const viewRef = useRef(state)
  const [lines, setLines] = useState<TranscriptLine[]>([])

  const workerRef = useRef<Worker | null>(null)
  const loadedQualityRef = useRef<'best' | 'fast' | null>(null) // quality the warm worker was loaded with
  // The quality the USER actually asked for when start() was called, captured unconditionally of engine
  // and independent of loadedQualityRef (which stays null whenever the whisper worker hasn't loaded yet,
  // e.g. mid-Parakeet/Apple session). fallBackToWhisper and armNetworkRetry's retry() read this so a
  // mid-session engine swap or a network-recovery reload honors the original choice instead of 'fast'.
  const requestedQualityRef = useRef<'best' | 'fast'>('best')
  // Spoken-language hint from settings ('auto' or a language display name, e.g. 'Portuguese'). Read
  // through a ref for the same reason as requestedQualityRef: fallback/retry re-inits fire long after
  // start() returned and must re-send the language the session was started with.
  const asrLanguageRef = useRef<string>('auto')
  // Cloud STT (Nova-3 / Soniox) language query derived from Settings — never leave Deepgram on en default.
  const cloudSttNovaLangRef = useRef<Nova3LanguageQuery>(resolveNova3LanguageQuery('auto'))
  const cloudSttSonioxLangRef = useRef<SonioxLanguageConfig>(resolveSonioxLanguageConfig('auto'))
  const engineRef = useRef<'whisper' | 'parakeet' | 'apple' | 'cloud'>('parakeet') // active ASR engine for this session
  // Trusted managed profile from Settings — ref so mid-session CLOUD_ONLY checks (fallback) see latest policy.
  const enterpriseLiveRef = useRef<EnterpriseLiveProfile | undefined>(enterpriseLive)
  enterpriseLiveRef.current = enterpriseLive
  const cloudSttProviderRef = useRef<string | undefined>(cloudSttProvider)
  cloudSttProviderRef.current = cloudSttProvider
  const brokerSpeechRef = useRef<BrokerSpeechSettingsLoaded | undefined>(brokerSpeech)
  brokerSpeechRef.current = brokerSpeech
  const micProfileNameRef = useRef<string | undefined>(micProfileName)
  micProfileNameRef.current = micProfileName
  const cloudSttUnsubRef = useRef<(() => void) | null>(null)
  // Main binds each cloud session to this opaque id. Snapshot it before every stop so a delayed stop
  // from an older meeting cannot close the same renderer's newer cloud session.
  const cloudCaptureIdRef = useRef<string | null>(null)
  // `invoke()` resolves only after main accepted a PCM frame. Stop must await every accepted frame before
  // it asks the provider to flush; otherwise an empty provider end-frame can race an IPC feed and lose tail
  // words. Keep the bounded set per session: a never-settling push from a superseded meeting must never
  // make the next meeting wait for its 180s no-progress ceiling before it can stop.
  const cloudSttPushesRef = useRef(new Map<number, Set<Promise<void>>>())
  const cloudSttFinalizingRef = useRef(false)
  const activeBrokerSpeechRef = useRef<BrokerSpeechSettingsLoaded | null>(null)
  const brokerConsentRef = useRef<CloudSpeechConsentAcknowledgement | null>(null)
  const brokerRetainedStreamsRef = useRef<Partial<Record<Speaker, BrokerRetainedCapture>>>({})
  const brokerPausedCompleteRef = useRef(false)
  const brokerPausePromiseRef = useRef<Promise<void> | null>(null)
  const brokerResumeAfterPauseRef = useRef(false)
  const cloudSpeechControllerRef = useRef<CloudSpeechController | null>(null)
  const cloudSegmentLinesRef = useRef(new Map<string, number>())
  const brokerStopCallbacksRef = useRef<StopDrainCallback[]>([])
  const failAdmittedCaptureRef = useRef<
    (error: string, options?: { forceCloudStop?: boolean; cloudCaptureId?: string }) => void
  >(() => {})
  const startBrokerSessionRef = useRef<((input: BrokerStartInput) => Promise<boolean>) | null>(null)
  const resumeBrokerSessionRef = useRef<(() => Promise<void>) | null>(null)
  const captureMonotonicStartRef = useRef(0)

  // Cached bundled-model flag: queried once from the main process and reused for every init message.
  // Fail closed on an IPC/preload error: installed builds must never turn a broken capability probe into
  // a remote model fetch. `false` is returned deliberately by the main process only for an unprovisioned
  // development build.
  const asrBundledRef = useRef<boolean | null>(null)
  const getAsrBundled = useCallback(async (): Promise<boolean> => {
    if (asrBundledRef.current === null) {
      const bundledProbe = await window.toto.asrBundled().catch(() => undefined)
      asrBundledRef.current = shouldUseBundledAsr(import.meta.env.PROD, bundledProbe)
    }
    return asrBundledRef.current
  }, [])
  const workerIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const channels = useRef<Partial<Record<Speaker, Channel>>>({})
  const drainTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopDrainRef = useRef<StopDrainOperation | null>(null)
  const stopFlushAckRef = useRef<((speaker: Speaker, requestId: string) => void) | null>(null)
  const nextStopRequestRef = useRef(1)
  const sessionEpochRef = useRef(0) // incremented each start(); drain/finishTeardown bails if epoch changed
  function commitSession(action: ListenPhaseAction): ListenSessionState {
    const previous = sessionRef.current
    const next = listenPhaseReducer(previous, action)
    sessionRef.current = next
    if (next.epoch !== previous.epoch) sessionEpochRef.current = next.epoch
    viewRef.current = projectListenView(viewRef.current, next)
    setReactState(viewRef.current)
    return next
  }
  function setState(value: typeof state | ((previous: typeof state) => typeof state)): void {
    const previous = viewRef.current
    const next = typeof value === 'function' ? value(previous) : value
    const patch = telemetryPatch(previous, next)
    if (patch) sessionRef.current = listenPhaseReducer(sessionRef.current, { type: 'PATCH_TELEMETRY', patch })
    viewRef.current = projectListenView(next, sessionRef.current)
    setReactState(viewRef.current)
  }
  function notifyMeetingPhase(action: 'pause' | 'resume' | 'stopping'): void {
    const startedAt = sessionStartedAtRef.current
    const stamp = typeof startedAt === 'number' && startedAt > 0 ? startedAt : null
    void window.toto.transitionMeetingPhase?.({ action, startedAt: stamp })
  }
  function flushBrokerStopCallbacks(outcome: StopDrainOutcome): void {
    const callbacks = brokerStopCallbacksRef.current
    brokerStopCallbacksRef.current = []
    for (const callback of callbacks) {
      try {
        callback(outcome)
      } catch {
        /* one stop observer cannot block the rest */
      }
    }
  }
  function setReadyNow(ready: boolean): void {
    if (sessionRef.current.ready !== ready) commitSession({ type: 'PATCH_TELEMETRY', patch: { ready } })
  }
  const readyNow = (): boolean => sessionRef.current.ready
  const liveNow = (): boolean => isListenSessionLive(sessionRef.current)
  const stoppingNow = (): boolean => sessionRef.current.phase === 'stopping'
  const pausedNow = (): boolean => sessionRef.current.phase === 'paused'
  const crashedNow = (): boolean => sessionRef.current.crashed
  function clearStartToken(startToken: symbol | null = sessionRef.current.startToken): void {
    if (startToken) commitSession({ type: 'START_CLEAR_TOKEN', startToken })
  }
  function endOpenSession(error: string | null = sessionRef.current.error): void {
    const epoch = sessionEpochRef.current
    if (sessionRef.current.phase !== 'stopping') commitSession({ type: 'STOP_BEGIN', epoch })
    if (sessionRef.current.phase === 'stopping') commitSession({ type: 'STOP_DRAINED', epoch, error })
  }
  const captureStateRef = useRef(createListenCaptureState())
  const captureStateFailureRef = useRef<((epoch: number) => void) | null>(null)
  // The actual track object is session-local opaque identity only. It is never exposed in state, IPC,
  // telemetry, or persistence; public state contains only CaptureHealth's safe numeric/status fields.
  const activeMicTrackRef = useRef<MediaStreamTrack | null>(null)
  const micAcquisitionAbortRef = useRef<AbortController | null>(null)
  const captureHealthRef = useRef<CaptureHealth | null>(null)
  const micSpeechAdmittedRef = useRef(false)
  const noSpeechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Supplied by App from the persisted meeting owner; legacy callers have no speaker identity.
  const sessionStartedAtRef = useRef<number | undefined>(undefined)
  const queue = useRef<LiveAudioWindow[]>([])
  const busy = useRef(false)
  const loadFailedRef = useRef(false) // the Whisper worker reported a load failure: Stop must not wait on it

  // Exact text of the note a failed audio window put in the banner, so the next window that decodes can
  // retract THAT note and nothing else (see noteAfterDecodedWindow). Null whenever nothing is outstanding.
  const decodeNoteRef = useRef<string | null>(null)
  function captureSessionIsOpen(epoch: number): boolean {
    const session = sessionRef.current
    return isListenSessionLive(session) && session.phase !== 'stopping' && sessionEpochRef.current === epoch
  }
  function captureAdmissionIsOpen(epoch: number): boolean {
    return sessionRef.current.admitted && captureSessionIsOpen(epoch)
  }
  function publishCaptureState(epoch: number): boolean {
    const result = captureStateRef.current.snapshot(epoch)
    if (!result.ok) {
      if (result.reason === 'invalid-state') captureStateFailureRef.current?.(epoch)
      return false
    }
    commitSession({ type: 'TRACKS_CHANGED', epoch, tracks: result.state.capturedTracks })
    return result.state.capturedTracks.length > 0
  }
  function updateCaptureTrack(epoch: number, speaker: Speaker, captured: boolean): boolean {
    const track = speaker === 'you' ? 'microphone' : 'system'
    const result = captureStateRef.current.setCaptured(epoch, track, captured)
    if (!result.ok) {
      if (result.reason === 'invalid-state') captureStateFailureRef.current?.(epoch)
      return false
    }
    publishCaptureState(epoch)
    return true
  }
  function updateCaptureEngine(epoch: number, engine: string, cloudProvider?: unknown): boolean {
    const result = captureStateRef.current.setEngine(epoch, engine, cloudProvider)
    if (!result.ok && result.reason === 'invalid-state') captureStateFailureRef.current?.(epoch)
    return result.ok
  }
  const publishCaptureHealth = useCallback((epoch: number, health: CaptureHealth): void => {
    if (sessionEpochRef.current !== epoch) return
    const next = captureHealthIfCurrent(sessionEpochRef.current, epoch, captureHealthRef.current, health)
    if (sameCaptureHealth(captureHealthRef.current, next)) return
    captureHealthRef.current = next
    setState((current) =>
      sameCaptureHealth(current.captureHealth, next) ? current : { ...current, captureHealth: next }
    )
  }, [])
  function clearNoSpeechWarning(): void {
    if (noSpeechTimerRef.current) {
      clearTimeout(noSpeechTimerRef.current)
      noSpeechTimerRef.current = null
    }
    setState((current) => (current.noSpeechWarning ? { ...current, noSpeechWarning: false } : current))
  }
  function markMicSpeechAdmitted(): void {
    if (micSpeechAdmittedRef.current) return
    micSpeechAdmittedRef.current = true
    clearNoSpeechWarning()
  }
  function armNoSpeechWarning(epoch: number): void {
    clearNoSpeechWarning()
    if (micSpeechAdmittedRef.current || captureHealthRef.current?.trackState !== 'connected') return
    noSpeechTimerRef.current = setTimeout(() => {
      noSpeechTimerRef.current = null
      setState((current) =>
        shouldShowNoSpeechWarning(
          sessionEpochRef.current,
          epoch,
          captureHealthRef.current,
          micSpeechAdmittedRef.current,
          current.captureDegraded
        )
          ? { ...current, noSpeechWarning: true }
          : current
      )
    }, NO_SPEECH_WARNING_MS)
  }
  const parakeetFailures = useRef(0) // consecutive Parakeet IPC failures → switch to Whisper after a few
  const parakeetEmptyRunRef = useRef(0) // consecutive '' returns on flowing audio → engine stall detection
  const themWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null) // fires if 'them' emits nothing for THEM_WATCHDOG_MS
  const themHeardRef = useRef(false) // flips true on the first real 'them' window so we clear the watchdog note exactly once
  // Rolling proof-of-life for the device-change probation (see armThemProbation): true once a 'them' window
  // has arrived SINCE the probation was armed. Deliberately a bare boolean — the per-window audio callback
  // that sets it must stay free of clock reads and React state churn.
  const themWindowSeenRef = useRef(false)
  // The 'them'-side degradation cause, held independently of the single exposed `captureDegraded` slot so
  // a mic blip's {side:'you'} write + clear cannot erase a still-live mic-only stretch (MQA-156). Written
  // by every site that degrades 'them', dropped only when 'them' is genuinely capturing again or a new
  // session starts.
  const themDegradedRef = useRef<CaptureDegraded | null>(null)
  const onQRef = useRef(onQuestion)
  onQRef.current = onQuestion
  const onFallbackRef = useRef(onEngineFallback)
  onFallbackRef.current = onEngineFallback
  // Compiled once per corrections-list change (not per line) — word-boundary + case-insensitive so
  // correcting "Toto" never also corrupts "Tomato".
  // The identity guard is what makes "once per list change" true: as a bare render-body assignment this
  // ran once per RENDER, and App re-renders ~60x/s for the whole of a streaming answer (useAsk's flush is
  // rAF-batched), so a 500-name brain rebuilt 500 Unicode RegExps every animation frame. Both incoming
  // arrays are referentially stable between fetches (App's `entityNames` state and `settings.asrCorrections`),
  // so identity is exactly "the list changed".
  const correctionsRef = useRef<{ re: RegExp; to: string }[]>([])
  const termCorrectorRef = useRef(compileTermCorrector())
  const compiledCorrectionsForRef = useRef<typeof corrections>(undefined)
  if (compiledCorrectionsForRef.current !== corrections) {
    compiledCorrectionsForRef.current = corrections
    correctionsRef.current = (corrections ?? [])
      .filter((c) => c.from.trim())
      .map((c) => ({ re: new RegExp(`\\b${escapeRegExp(c.from.trim())}\\b`, 'gi'), to: c.to }))
    termCorrectorRef.current = compileTermCorrector([...(entityNames ?? []), ...(corrections ?? []).map((c) => c.to)])
  }
  // Compiled once per entityNames-list change (not per line), same idiom as correctionsRef above.
  const entityCasingRef = useRef<ReturnType<typeof compileEntityCasingCandidates>>([])
  const compiledCasingForRef = useRef<typeof entityNames>(undefined)
  if (compiledCasingForRef.current !== entityNames) {
    compiledCasingForRef.current = entityNames
    entityCasingRef.current = compileEntityCasingCandidates(entityNames ?? [])
    termCorrectorRef.current = compileTermCorrector([...(entityNames ?? []), ...(corrections ?? []).map((c) => c.to)])
  }
  // Preferred mic, read through a ref so the latest choice is used on every (re)acquire.
  const micDeviceIdRef = useRef<string>('')
  micDeviceIdRef.current = micDeviceId ?? ''
  const linesRef = useRef<TranscriptLine[]>([])
  linesRef.current = lines
  // ASR quality (1B.2b) — the interim/provisional bubble currently shown while pump() has a window
  // dequeued and is decoding it. pump() processes windows strictly one at a time (the `busy` gate), so at
  // most one decode is ever in flight — a single ref (not a per-speaker map) is enough to track it.
  const provisionalRef = useRef<{ t: number; speaker: Speaker } | null>(null)
  // Speaker Intelligence (1C.2) — a raw-audio COPY of the 'them' window currently in flight through the
  // Whisper worker, stashed here right before its buffer transfers to the worker (postMessage's transfer
  // list detaches it — see pump() below), so the 'text' response handler can still hand the exact same
  // samples to window.toto.speakerEmbed. Whisper processes one window at a time same as pump() above, so
  // this single ref is enough; null whenever the in-flight window is 'you' (never labeled) or absent.
  const pendingWhisperEmbedRef = useRef<Float32Array | null>(null)
  // Epoch stamped when the Whisper audio window was posted — the worker reply is async and can land
  // after stop()/start() of the next meeting; without this check commitLine would paste into the new
  // transcript. Same class as the Parakeet/Apple jobEpoch guards in pump().
  const pendingWhisperEpochRef = useRef(0)
  const pendingWhisperStartedAtRef = useRef<number | undefined>(undefined)
  // Cloud STT: last 'them' window audio kept so onCloudSttFinal can voiceprint after commit
  // (mapCloudFinalToLine already stamps Speaker N / Unknown — attachSpeakerName upgrades it).
  const lastThemEmbedRef = useRef<{
    audio: Float32Array
    startedAt?: number
    epoch: number
  } | null>(null)
  // Trailing run of consecutive 'them' speech (joined) since the last 'you' turn or last auto-answer fire.
  // The auto-answer endpoints on this COALESCED turn rather than a single VAD window, so a question split
  // across windows by a mid-sentence hesitation pause (more likely now the endpoint is a snappy 0.6s) still
  // fires once and complete — instead of firing on the truncated first fragment and then being locked out
  // by the App-level suggest throttle. Reset on a 'you' line, on fire, and on start()/clear().
  const themRunRef = useRef('')
  // Trailing run of consecutive committed lines with the same normalized text + speaker — the state for
  // the MAX_CONSECUTIVE_DUPES guard. Reset on start() so a phrase legitimately reopening a new meeting
  // is never suppressed by the previous session's tail.
  const repeatRunRef = useRef<{ key: string; speaker: string; count: number }>({ key: '', speaker: '', count: 0 })
  // Per-session Whisper language probe. Reset on start and on a real language change.
  const probePinnedRef = useRef(false)
  const pinnedLangRef = useRef<string | null>(null)
  const probeWindowCountRef = useRef(0)
  const probeSwitchRunRef = useRef<{ lang: string; count: number } | null>(null)

  // ASR quality (1B.2b) — shows a "…" placeholder for the speaker whose window pump() just dequeued and
  // started decoding, so the live transcript doesn't sit blank while a slow/backlogged model works
  // through the queue. `provisional: true` is the entire contract (see TranscriptLineSchema's own doc
  // comment): transcriptToText/save both filter it out, so a decode that never resolves (e.g. a worker
  // crash mid-window) can only ever leave a UI-only placeholder behind, never touch the saved transcript.
  const beginProvisional = useCallback((sp: Speaker): void => {
    const t = Date.now()
    provisionalRef.current = { t, speaker: sp }
    const line: TranscriptLine = { speaker: sp, text: '…', t, provisional: true }
    const next = [...linesRef.current, line]
    linesRef.current = next
    setLines(next)
  }, [])
  // Removes the provisional bubble (if any is still showing) — called at every point a window's decode
  // has SETTLED, whether that produced a real line or not (silence, a dropped duplicate, a decode error),
  // so the placeholder never lingers once there is nothing left to wait for. A no-op when clear()/stop()
  // already wiped `lines` out from under it.
  const clearProvisional = useCallback((): void => {
    const p = provisionalRef.current
    if (!p) return
    provisionalRef.current = null
    const next = linesRef.current.filter((l) => !(l.provisional && l.t === p.t))
    if (next.length === linesRef.current.length) return
    linesRef.current = next
    setLines(next)
  }, [])
  // A finished window that produced no line retires that speaker's draft. The draft is not saved, so
  // leaving it on screen would show words the meeting record does not contain.
  const retireUncommittedDraft = useCallback((speaker: Speaker, partial: boolean, committed: boolean): void => {
    const next = withoutSettledDraft(linesRef.current, speaker, partial, committed)
    if (next === linesRef.current) return
    linesRef.current = next
    setLines(next)
  }, [])
  const dropDraftsAtMeetingEnd = useCallback((): void => {
    provisionalRef.current = null
    const next = withoutProvisionalCaptions(linesRef.current)
    if (next === linesRef.current) return
    linesRef.current = next
    setLines(next)
  }, [])
  // Speaker Intelligence (1C.2) — attaches a name resolved AFTER the line committed to its line (by the `t`
  // commitLine returned), here and in main's ledger. Upgrades placeholders; never overwrites a confirmed name.
  const attachSpeakerName = useCallback((t: number, name: string): void => {
    const idx = linesRef.current.findIndex((l) => l.t === t && l.speaker === 'them' && canUpgradeSpeakerLabel(l.name))
    if (idx < 0) return
    const next = linesRef.current.slice()
    next[idx] = { ...next[idx], name }
    linesRef.current = next
    labelCommittedLine(sessionStartedAtRef.current, next[idx])
    setLines(next)
  }, [])
  // Operator echo through loopback: drop the line here and in main's ledger.
  const dropCommittedLine = useCallback((t: number): void => {
    retractCommittedLine(sessionStartedAtRef.current, t)
    const next = linesRef.current.filter((line) => line.t !== t)
    linesRef.current = next
    setLines(next)
  }, [])
  // A finished on-device window returns text before a cold embedding load. The name, or an echo drop,
  // follows on the same upgrade Whisper already uses once the helper can answer.
  const upgradeThemSpeaker = useCallback(
    (audio: Float32Array, startedAt: number | undefined, epoch: number, committedAt: number): void => {
      void window.toto
        .speakerEmbed(audio.slice(), 'them', startedAt)
        .then((res) => {
          if (speakerEmbedResultIsStale(epoch, sessionEpochRef.current)) return
          if (res?.echo) {
            dropCommittedLine(committedAt)
            return
          }
          if (res?.name) attachSpeakerName(committedAt, res.name)
        })
        .catch(() => {})
    },
    [attachSpeakerName, dropCommittedLine]
  )

  // Add a transcribed line + fire the auto-answer hook. Shared by the Whisper worker and Parakeet paths.
  // `name` is the optional Speaker Intelligence label (main-side voice embedding on THEM windows) — the
  // same additive field the Teams-VTT backfill writes. Returns the committed line's `t` (its identity for
  // attachSpeakerName above) so a caller can attach a name once it resolves later — null on every path that
  // did NOT commit a line (phantom text, a suppressed dupe run, a dead/stopped session), so a caller can
  // skip that follow-up work instead of resolving a name for a line that was never shown.
  const commitLine = useCallback(
    (
      text: string,
      speaker: Speaker,
      name?: string,
      provisional?: boolean,
      options?: {
        segmentId?: string
        providerLanguage?: string
        preserveProviderText?: boolean
        speech?: Extract<CloudSpeechEvent, { type: 'segment' }>
      }
    ): number | null => {
      // Drop phantom/hallucinated lines + non-speech sound-event captions ("[BELL RINGS]", "(applause)",
      // "♪♪♪") before touching state — so they never display live, never reach the recap, never get saved.
      // Single chokepoint for both the Whisper worker and Parakeet paths.
      if (!options?.preserveProviderText && isNonSpeechLine(text)) return null
      // Collapse an intra-line decoder loop BEFORE corrections/casing so those run on the short form.
      let corrected = options?.preserveProviderText ? text : collapseRepeatedPhrase(text)
      if (!options?.preserveProviderText) {
        for (const { re, to } of correctionsRef.current) corrected = corrected.replace(re, to)
        corrected = applyTermCorrector(termCorrectorRef.current, corrected) // near-miss names, after user corrections
        // Entity-casing bias runs AFTER corrections so an explicit user correction always wins.
        if (entityCasingRef.current.length) corrected = applyEntityCasingCompiled(entityCasingRef.current, corrected)
        if (provisional) {
          const side = speaker || 'you'
          const hadDraft = linesRef.current.some(
            (line) => line.provisional && line.speaker === side && line.text !== '…' && line.text.trim() !== ''
          )
          corrected = withoutUnstablePartialTail(corrected, hadDraft)
        }
      }
      // During a cloud provider's bounded graceful close, main may still deliver the protocol's final
      // transcript. Accept only that explicitly marked tail window; all other stopped-session results stay
      // rejected so an old worker cannot bleed into the next meeting.
      if (!corrected || (!liveNow() && !cloudSttFinalizingRef.current)) return null
      // Cross-line repetition-loop guard: same normalized line, same speaker, window after window.
      if (!options?.preserveProviderText) {
        const key = repeatKey(corrected)
        const run = repeatRunRef.current
        if (key && run.key === key && run.speaker === (speaker || 'you')) {
          run.count += 1
          if (run.count > MAX_CONSECUTIVE_DUPES) return null // keep counting so the whole run stays suppressed
        } else {
          repeatRunRef.current = { key, speaker: speaker || 'you', count: 1 }
        }
      }
      // Tag the line's spoken language (conservative: undefined unless confident) so mixed-language
      // meetings can render switch markers for the recap LLM and the saved transcript. Computed here —
      // the single chokepoint — so Parakeet and Apple Speech lines get tagged exactly like Whisper's.
      const lang = options?.preserveProviderText
        ? options.providerLanguage
        : (detectLanguage(corrected).lang ?? undefined)
      const existingSegmentAt = options?.segmentId ? cloudSegmentLinesRef.current.get(options.segmentId) : undefined
      const line: TranscriptLine = {
        speaker: speaker || 'you',
        text: corrected,
        t: existingSegmentAt ?? Date.now(),
        ...(name ? { name } : {}),
        ...(lang ? { lang } : {}),
        ...cloudFinalLineFields(options?.speech, corrected),
        ...(provisional ? { provisional: true } : {})
      }
      // A final window replaces any streaming partial from the same speaker; a newer partial replaces
      // the previous one so TTFC stays one live caption, not a stack of drafts.
      const withoutStale = linesRef.current.filter((l) => {
        if (existingSegmentAt !== undefined) return l.t !== existingSegmentAt
        if (options?.segmentId) return true
        return !(l.provisional && l.speaker === line.speaker)
      })
      const next = [...withoutStale, line]
      linesRef.current = next.slice(-150)
      setLines(next.slice(-150))
      if (options?.segmentId) {
        cloudSegmentLinesRef.current.set(options.segmentId, line.t)
        evictOldest(cloudSegmentLinesRef.current, 512)
      }
      journalCommittedLine(sessionStartedAtRef.current, line)
      // Coalesced 'them' turn: consume any classified trigger, but the answer card is questions-only.
      if (provisional) return line.t
      if (line.speaker === 'them') {
        themRunRef.current = themRunRef.current ? `${themRunRef.current} ${line.text}` : line.text
        if (themRunRef.current.length > 600) themRunRef.current = themRunRef.current.slice(-600) // bound memory
        const trigger = classifyTurn(themRunRef.current)
        if (trigger) {
          themRunRef.current = ''
          if (trigger.kind === 'question') onQRef.current?.(line, trigger)
        }
      } else {
        themRunRef.current = ''
      }
      return line.t
    },
    []
  )

  // One Parakeet probe pins the live Whisper language. A probe failure must not disturb transcription.
  const probeLanguageWindow = useCallback((audio: Float32Array, speaker: Speaker, startedAt?: number): void => {
    const epoch = sessionEpochRef.current
    window.toto
      .parakeetFeed(audio, speaker, startedAt)
      .then((res) => {
        // Epoch, not liveness, rejects a stale probe (MQA-157).
        if (
          probeResultIsStale(epoch, sessionEpochRef.current, liveNow(), engineRef.current, asrLanguageRef.current)
        )
          return
        const text = typeof res === 'string' ? res : res.text
        // A near-empty window ("Hello") can only mislead — wait for a window with real substance. The bar
        // itself relaxes (once) if the opening probe burst spent PROBE_WINDOW_BUDGET windows without ever
        // pinning — see probeMinWords/PROBE_MIN_WORDS_AGGRESSIVE's block comment above.
        if (
          text.trim().split(/\s+/).filter(Boolean).length <
          probeMinWords(probePinnedRef.current, probeWindowCountRef.current)
        )
          return
        const found = detectLanguages(text)
        const detected = found.primary
        if (!detected) return
        // One confident reading is enough to unblock the held opening window; the confirmed pin below still decides the session.
        if (!probePinnedRef.current) workerRef.current?.postMessage({ type: 'pinLanguage', language: detected, tentative: true })
        // Mid-sentence switch: if the window itself is mixed, prefer the language that is NOT the pin.
        const switchTo =
          found.mixed && pinnedLangRef.current
            ? (found.langs.find((l) => l !== pinnedLangRef.current) ?? detected)
            : detected
        // MQA-235: SWITCH_AFTER confirmations before the first pin, so a greeting cannot latch the meeting.
        // A held pin needs a second consecutive probe; one strong window must not flip it.
        const next = advanceLanguageProbe({
          detected: switchTo,
          pinnedLang: probePinnedRef.current ? pinnedLangRef.current : null,
          switchRun: probeSwitchRunRef.current,
          mixed: found.mixed
        })
        probeSwitchRunRef.current = next.switchRun
        if (next.shouldPin && next.pinnedLang) {
          probePinnedRef.current = true
          pinnedLangRef.current = next.pinnedLang
          setState((state) => ({
            ...state,
            recognizerStatus:
              state.recognizerStatus?.engine === engineRef.current
                ? engineRef.current === 'parakeet'
                  ? {
                      ...state.recognizerStatus,
                      languageMode: 'engine-auto',
                      language: null,
                      requestedLanguage: asrLanguageRef.current === 'auto' ? null : asrLanguageRef.current
                    }
                  : {
                      ...state.recognizerStatus,
                      languageMode: 'pinned',
                      language: next.pinnedLang,
                      requestedLanguage: null
                    }
                : recognizerStatusFor(engineRef.current, null, asrLanguageRef.current, next.pinnedLang)
          }))
          // Sticky + mid-meeting switch for cloud Nova/Soniox path (applies when WS attaches).
          cloudSttNovaLangRef.current = resolveNova3LanguageQueryPinned(asrLanguageRef.current, next.pinnedLang)
          cloudSttSonioxLangRef.current = resolveSonioxLanguageConfigPinned(asrLanguageRef.current, next.pinnedLang)
          if (engineRef.current === 'cloud') {
            const cloudCaptureId = cloudCaptureIdRef.current ?? undefined
            void window.toto.cloudSttUpdateLang(asrLanguageRef.current, next.pinnedLang, cloudCaptureId).catch(() => {})
          }
          workerRef.current?.postMessage({ type: 'pinLanguage', language: next.pinnedLang })
        }
      })
      .catch(() => {
        /* silently non-fatal — see block comment above */
      })
  }, [])

  const pump = useCallback((): void => {
    if (engineRef.current === 'cloud') {
      // Live cloud WS: drain capture queue into main-side Nova/Soniox PCM stream (no local decode).
      if (!readyNow() || queue.current.length === 0) return
      while (queue.current.length > 0) {
        const job = queue.current.shift() as LiveAudioWindow
        if (!job?.audio?.length) continue
        // Mirror Whisper: keep a copy of the latest 'them' window for post-final speakerEmbed.
        if (job.speaker === 'them') {
          lastThemEmbedRef.current = {
            audio: job.audio.slice(),
            startedAt: job.startedAt,
            epoch: sessionEpochRef.current
          }
        }
        const pushEpoch = sessionEpochRef.current
        // Capture identity is part of the dispatched PCM request. The main process can then reject an
        // old IPC delivery after this window has started a newer capture in the same webContents.
        const cloudCaptureId = cloudCaptureIdRef.current ?? undefined
        const pushes = cloudSttPushesRef.current.get(pushEpoch) ?? new Set<Promise<void>>()
        cloudSttPushesRef.current.set(pushEpoch, pushes)
        const push = window.toto
          .cloudSttPush(job.audio, job.speaker === 'them' ? 'them' : 'you', cloudCaptureId)
          .catch(() => {})
        pushes.add(push)
        void push.finally(() => {
          // A later start can deliberately discard this epoch's set. Never recreate it when a late IPC
          // completion lands, or it could again contaminate the newer session's stop accounting.
          if (cloudSttPushesRef.current.get(pushEpoch) !== pushes) return
          pushes.delete(push)
          if (pushes.size === 0) cloudSttPushesRef.current.delete(pushEpoch)
        })
      }
      return
    }

    if (!readyNow() || busy.current || queue.current.length === 0) return
    const job = queue.current.shift() as LiveAudioWindow
    busy.current = true
    // Epoch at dequeue stops a late decode from writing into the next meeting (MQA-157).
    const jobEpoch = sessionEpochRef.current
    // ASR quality (1B.2b) — show the "…" placeholder for this speaker the instant decode actually BEGINS
    // (not merely queued), so its timing matches when real speech was captured rather than however long
    // it sat behind a backlog.
    beginProvisional(job.speaker)
    if (engineRef.current === 'parakeet') {
      // Parakeet runs in the MAIN process (native addon): hand the window over IPC, get text back. Each window
      // is retried once; if it still fails only that window is lost and the session stays on Parakeet (the
      // weaker Whisper path is never entered mid-session). An empty string is genuine silence (phantom-filtered
      // in commitLine), never a failure.
      void feedParakeetWindow(
        () =>
          job.partial
            ? window.toto.parakeetFeed(job.audio, job.speaker, job.startedAt, true)
            : window.toto.parakeetFeed(job.audio, job.speaker, job.startedAt),
        PARAKEET_FEED_TIMEOUT_MS
      )
        .then((out) => {
          if (sessionEpochRef.current !== jobEpoch) return // meeting moved on — drop stale text
          clearProvisional() // settle the decode placeholder before a same-timestamp partial is committed
          if (!out.ok) {
            parakeetFailures.current += windowHadSpeech(job.audio) ? 1 : 0 // a silent or echo-cancelled window lost no speech
            console.warn(`[listen] parakeet window lost (${parakeetFailures.current}):`, (out.error as Error)?.message)
            if (parakeetFailures.current >= PARAKEET_MAX_FAILURES) parakeetStalled()
            return
          }
          // Normalize both feed shapes: bare string (legacy/error paths) and {text, name?} (Speaker
          // Intelligence labels THEM windows main-side — see SPEAKER-INTELLIGENCE-PLAN §3).
          const res = out.value
          const text = typeof res === 'string' ? res : res.text
          const speakerName = typeof res === 'string' ? undefined : res.name
          parakeetFailures.current = 0
          setState((s) => withParakeetStallNote(s, 0))
          if (text !== '') {
            const committedAt = commitLine(text, job.speaker, speakerName, !!job.partial)
            if (committedAt !== null && !job.partial && job.speaker === 'them' && !speakerName) {
              upgradeThemSpeaker(job.audio, job.startedAt, jobEpoch, committedAt)
            }
            retireUncommittedDraft(job.speaker, !!job.partial, committedAt !== null)
          } else {
            retireUncommittedDraft(job.speaker, !!job.partial, false)
          }
        })
        .finally(() => {
          if (sessionEpochRef.current !== jobEpoch) return // a replacement session owns busy/placeholder/queue
          clearProvisional() // this window has settled one way or another — the placeholder's job is done
          busy.current = false
          pump()
        })
      return
    }
    if (engineRef.current === 'apple') {
      // Apple Speech (SFSpeechRecognizer, on-device) also runs in the MAIN process via the mac-helper
      // sidecar — same batch-per-window IPC contract as Parakeet above, just a different engine and IPC
      // channel. Reuses the exact same race-against-timeout / failure-count / empty-run / fallback-to-
      // Whisper logic (the two engines are mutually exclusive per session, so sharing the counters is safe).
      const feed = window.toto.appleSpeechFeed(job.audio, job.speaker, job.startedAt)
      const timeout = new Promise<string>((_, reject) =>
        setTimeout(() => reject(new Error('apple speech feed timed out')), PARAKEET_FEED_TIMEOUT_MS)
      )
      void Promise.race([feed, timeout])
        .then((res) => {
          if (sessionEpochRef.current !== jobEpoch) return
          clearProvisional() // settle the decode placeholder before a same-timestamp partial is committed
          const text = typeof res === 'string' ? res : res.text
          const speakerName = typeof res === 'string' ? undefined : res.name
          parakeetFailures.current = 0 // success (even empty) resets the IPC-failure streak
          if (text === '') {
            if (feedEmptyIsEcho(res)) {
              parakeetEmptyRunRef.current = 0
            } else {
              parakeetEmptyRunRef.current += 1
              if (parakeetEmptyRunRef.current >= PARAKEET_EMPTY_RUN_MAX) {
                console.warn('[listen] apple speech returning empty every window — falling back to Whisper')
                fallBackToWhisper()
              }
            }
            retireUncommittedDraft(job.speaker, !!job.partial, false)
          } else {
            parakeetEmptyRunRef.current = 0
            const committedAt = commitLine(text, job.speaker, speakerName, !!job.partial)
            if (committedAt !== null && !job.partial && job.speaker === 'them' && !speakerName) {
              upgradeThemSpeaker(job.audio, job.startedAt, jobEpoch, committedAt)
            }
            retireUncommittedDraft(job.speaker, !!job.partial, committedAt !== null)
          }
        })
        .catch((err) => {
          if (sessionEpochRef.current !== jobEpoch) return
          parakeetFailures.current += 1
          console.warn(
            `[listen] apple speech window failed (${parakeetFailures.current}/${PARAKEET_MAX_FAILURES}):`,
            (err as Error)?.message
          )
          if (parakeetFailures.current >= PARAKEET_MAX_FAILURES) fallBackToWhisper()
        })
        .finally(() => {
          if (sessionEpochRef.current !== jobEpoch) return // a replacement session owns busy/placeholder/queue
          clearProvisional()
          busy.current = false
          pump()
        })
      return
    }
    // Only the whisper engine falls through to here (parakeet/apple both returned above). In 'auto' mode
    // Whisper cannot tell what language this window is on its own (see PROBE_EVERY's block comment) — feed
    // it to Parakeet on the probe cadence too, BEFORE the audio buffer is transferred to the worker below
    // (postMessage's transfer list detaches job.audio.buffer synchronously; probeLanguageWindow must read it
    // first). Fire-and-forget: its own .then/.catch never touches busy/queue, so it cannot affect the pump
    // loop's timing or backpressure.
    const probeExpected =
      asrLanguageRef.current === 'auto' &&
      mayDispatchCompanionAsrHost({
        profile: METIS_PACKAGE_PROFILE,
        liveEngine: engineRef.current,
        languagePinned: probePinnedRef.current
      })
    if (probeExpected) {
      probeWindowCountRef.current += 1
      if (shouldProbeLanguageWindow(probeWindowCountRef.current, probePinnedRef.current, !!probeSwitchRunRef.current)) {
        probeLanguageWindow(job.audio, job.speaker, job.startedAt)
      }
    }
    if (!workerRef.current) {
      // beginProvisional already showed "…" — clear it so a missing worker never leaves a stuck placeholder.
      clearProvisional()
      busy.current = false
      return
    }
    // Speaker Intelligence (1C.2) — Whisper has no in-band speaker tap the way Parakeet/Apple's IPC feed
    // does, so a THEM window's audio must be COPIED here, before its buffer transfers to the worker below
    // (postMessage's transfer list detaches job.audio.buffer synchronously), so the 'text' response
    // handler can still hand the exact same samples to window.toto.speakerEmbed afterwards.
    if (job.speaker === 'them') pendingWhisperEmbedRef.current = job.audio.slice()
    else {
      pendingWhisperEmbedRef.current = null
      void window.toto.speakerEmbed(job.audio.slice(), 'you', job.startedAt).catch(() => {})
    }
    pendingWhisperEpochRef.current = jobEpoch
    pendingWhisperStartedAtRef.current = job.startedAt
    // Un-pinned auto decode is English, so the worker holds this window for the probe's language (see its audio handler).
    const holdForPin = probeExpected ? PROBE_HOLD_MS : 0
    workerRef.current.postMessage(
      { type: 'audio', audio: job.audio, speaker: job.speaker, partial: !!job.partial, holdForPin },
      [job.audio.buffer]
    )
    // fallBackToWhisper (Apple path) and parakeetStalled are forward-declared below and omitted from deps:
    // pump → fallBackToWhisper → ensureWorker → pump is a cycle (TDZ at render). All are stable (created once).
  }, [commitLine, probeLanguageWindow, beginProvisional, clearProvisional, retireUncommittedDraft, upgradeThemSpeaker])

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current
    ensureWhisperWorkerProfile()
    const w = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' })
    setReadyNow(false)
    w.onmessage = (e: MessageEvent): void => {
      if (workerRef.current !== w) return // terminated/replaced worker from an earlier session
      const m = e.data as {
        type: string
        text?: string
        speaker?: Speaker
        message?: string
        engine?: string
        qualityDegraded?: boolean
        partial?: boolean
      }
      if (m.type === 'log') {
        console.warn('[whisper]', m.message)
      } else if (m.type === 'progress') {
        setState((s) => ({ ...s, loadingPct: (m as { pct?: number }).pct ?? null }))
      } else if (m.type === 'ready') {
        setReadyNow(true)
        loadFailedRef.current = false
        if (m.engine) console.info('[whisper] engine:', m.engine)
        // Clear the offline/reconnecting note on a successful recovery — but ONLY that exact note, so an
        // unrelated sticky message (THEM_SILENT_MSG, the Parakeet-fallback footnote) is never clobbered.
        setState((s) => ({
          ...s,
          ready: true,
          loading: false,
          loadingPct: null,
          qualityDegraded: !!m.qualityDegraded,
          recognizerStatus: recognizerStatusFor(
            'whisper',
            m.engine === 'webgpu' || m.engine === 'wasm' ? m.engine : null,
            asrLanguageRef.current,
            probePinnedRef.current ? pinnedLangRef.current : null
          ),
          error: s.error === OFFLINE_MSG || s.error === RECONNECTING_MSG ? null : s.error
        }))
        pump() // drain windows captured while the model loaded
      } else if (m.type === 'error') {
        // armNetworkRetry is initialized before this handler fires; its forward reference is omitted from deps.
        // An unready worker's load error belongs to its current holder; ready-worker errors belong to a window.
        if (readyNow() && pendingWhisperEpochRef.current !== sessionEpochRef.current) {
          return // replacement session owns the placeholder, embed slot, busy flag and queue
        }
        if (!armNetworkRetry(m.message ?? '')) {
          const note = m.message ?? 'transcription error'
          // A loaded model records a transient note. A load failure stays sticky.
          if (readyNow()) decodeNoteRef.current = note
          else loadFailedRef.current = true
          setState((s) => ({ ...s, error: note, loading: false }))
        }
        clearProvisional() // this window has settled (with an error) — the placeholder's job is done
        pendingWhisperEmbedRef.current = null
        pendingWhisperStartedAtRef.current = undefined
        lastThemEmbedRef.current = null
        busy.current = false
        pump()
      } else if (m.type === 'text') {
        if (pendingWhisperEpochRef.current !== sessionEpochRef.current) {
          return // replacement session owns the placeholder, embed slot, busy flag and queue
        }
        clearProvisional() // this current-session window settled — replace its placeholder below
        const embedAudio = pendingWhisperEmbedRef.current
        const speakerStartedAt = pendingWhisperStartedAtRef.current
        pendingWhisperEmbedRef.current = null
        pendingWhisperStartedAtRef.current = undefined
        const whisperSpeaker = (m.speaker as Speaker) || 'you'
        const committedAt = commitLine(m.text || '', whisperSpeaker, undefined, !!m.partial)
        retireUncommittedDraft(whisperSpeaker, !!m.partial, committedAt !== null)
        // Speaker Intelligence (1C.2) — fire-and-forget AFTER the line already committed: never blocks
        // the live decode, and a slow/failed round trip just leaves the line unlabeled (the pre-P2
        // outcome). Only for 'them' windows that actually produced a line — nothing to attach a name to
        // otherwise (silence, a suppressed dupe, or a 'you' window, which is never labeled).
        if (committedAt !== null && !m.partial && (m.speaker as Speaker) === 'them' && embedAudio) {
          const speakerEpoch = pendingWhisperEpochRef.current
          void window.toto
            .speakerEmbed(embedAudio, 'them', speakerStartedAt)
            .then((res) => {
              if (speakerEmbedResultIsStale(speakerEpoch, sessionEpochRef.current)) return
              // Echo defense (parity with Parakeet/Apple): operator bleed through loopback must not stay
              // labeled as THEM. Whisper already committed the text before embed returns — drop the line.
              if (res?.echo) {
                dropCommittedLine(committedAt)
                return
              }
              if (res?.name) attachSpeakerName(committedAt, res.name)
            })
            .catch(() => {})
        }
        if (decodeNoteRef.current) {
          const note = decodeNoteRef.current
          decodeNoteRef.current = null
          setState((s) => {
            const next = noteAfterDecodedWindow(s.error, note)
            return next === s.error ? s : { ...s, error: next }
          })
        }
        busy.current = false
        pump()
      }
    }
    w.onerror = (err: ErrorEvent): void => {
      if (workerRef.current !== w) return // crash from a worker retired with an earlier session
      const ownedSession = liveNow() || stopDrainRef.current !== null
      const startedAt = sessionStartedAtRef.current
      // A worker crash must FULLY tear down capture, not just the worker — otherwise the mic + system
      // AudioContexts stay hot and the tray stays in 'recording' while the UI reads 'not listening',
      // an unrecoverable dead end. Mirror stop()'s teardown so a crash returns to a clean idle state.
      const activeStop = stopDrainRef.current
      if (activeStop) {
        if (activeStop.ackTimer) clearTimeout(activeStop.ackTimer)
        if (drainTimerRef.current) clearTimeout(drainTimerRef.current)
        activeStop.phase = 'finished'
        activeStop.ackTimer = null
        drainTimerRef.current = null
        stopDrainRef.current = null
      }
      queue.current = []
      dropDraftsAtMeetingEnd() // no decode is ever coming back to replace a draft now
      pendingWhisperEmbedRef.current = null
      pendingWhisperStartedAtRef.current = undefined
      themRunRef.current = '' // crash wipes the in-progress 'them' question turn (parity with stop()/start())
      closeChannel('you')
      closeChannel('them')
      for (const capture of Object.values(brokerRetainedStreamsRef.current)) releaseBrokerRetainedCapture(capture)
      brokerRetainedStreamsRef.current = {}
      captureStateRef.current.clear(sessionEpochRef.current)
      if (ownedSession) void window.toto.setListeningState(false, startedAt).catch(() => {})
      busy.current = false
      workerRef.current?.terminate()
      workerRef.current = null
      commitSession({ type: 'WORKER_CRASH', error: err.message || 'transcription worker error' })
      if (activeStop) settleStopCallbacks(activeStop, 'aborted')
    }
    workerRef.current = w
    return w
  }, [pump, retireUncommittedDraft, dropDraftsAtMeetingEnd])

  // Repeated local-engine failures switch the rest of this session to Whisper.
  const fallBackToWhisper = useCallback((): void => {
    if (engineRef.current === 'cloud') return

    if (engineRef.current !== 'parakeet' && engineRef.current !== 'apple') return // already switched
    const epoch = sessionEpochRef.current
    const failedEngine = engineRef.current
    const gate = whisperFallbackGate(enterpriseLiveRef.current)
    if (!gate.ok) {
      // CLOUD_ONLY: never silently swap to local Whisper — surface the honest refusal.
      console.warn('[listen] CLOUD_ONLY blocked local Whisper fallback')
      failAdmittedCapture(gate.error)
      return
    }
    console.warn(`[listen] ${failedEngine} failing repeatedly — switching to Whisper for the rest of this session`)
    if (!updateCaptureEngine(epoch, 'whisper')) return
    engineRef.current = 'whisper'
    setReadyNow(false)
    parakeetFailures.current = 0
    onFallbackRef.current?.(`${failedEngine === 'apple' ? 'Apple Speech' : 'Parakeet'} failed repeatedly`)
    // Keep fallback silent; onEngineFallback records its Settings footnote.
    setState((s) => ({ ...s, loading: true }))
    void getAsrBundled()
      .then((bundled) => {
        if (sessionEpochRef.current !== epoch || engineRef.current !== 'whisper') return
        ensureWorker().postMessage({
          type: 'init',
          quality: requestedQualityRef.current,
          bundled,
          language: asrLanguageRef.current
        })
      })
      .catch(() => {})
  }, [ensureWorker, getAsrBundled])

  // A run of Parakeet windows lost even after their retry. Under CLOUD_ONLY this still refuses with the honest
  // error (never a silent local swap); otherwise the session stays on Parakeet and only shows a quiet note.
  const parakeetStalled = useCallback((): void => {
    const gate = whisperFallbackGate(enterpriseLiveRef.current)
    if (!gate.ok) failAdmittedCapture(gate.error)
    else setState((s) => withParakeetStallNote(s, parakeetFailures.current))
  }, [])

  // Replace the pending 'online' retry listener on another load failure or fresh session; never stack them.
  const networkRetryCleanupRef = useRef<(() => void) | null>(null)
  const disarmNetworkRetry = useCallback((): void => {
    networkRetryCleanupRef.current?.()
    networkRetryCleanupRef.current = null
  }, [])

  /**
   * Whisper's model only needs the network the FIRST time it loads (the bundled/packaged app loads from
   * local resources and never touches the network at all — see whisper.worker.ts's allowRemoteModels
   * guard). So the only way wifi can break transcription is a load failure before the model is ready.
   * When that failure looks connectivity-related (offline, or the error text matches NETWORK_ERR), this
   * shows a clear, sticky note and automatically retries the load once the browser reports 'online' —
   * instead of leaving Whisper dead for the rest of the meeting with no visible explanation. Returns
   * false for a non-network load failure (or one after the model was already ready), so the caller falls
   * through to the original raw-error behavior unchanged.
   */
  const armNetworkRetry = useCallback(
    (rawMessage: string): boolean => {
      if (readyNow()) return false // already loaded — a per-window error, not a load failure
      if (!looksLikeNetworkError(rawMessage, navigator.onLine)) return false // unrelated failure — surface as-is
      setState((s) => ({ ...s, loading: false, loadingPct: null, error: OFFLINE_MSG }))
      disarmNetworkRetry()
      const retry = (): void => {
        disarmNetworkRetry()
        if (!liveNow() || readyNow() || engineRef.current !== 'whisper') return
        setState((s) => ({ ...s, loading: true, loadingPct: null, error: RECONNECTING_MSG }))
        workerRef.current?.terminate()
        workerRef.current = null
        setReadyNow(false)
        void getAsrBundled()
          .then((bundled) => {
            if (!liveNow() || readyNow()) return
            ensureWorker().postMessage({
              type: 'init',
              quality: requestedQualityRef.current,
              bundled,
              language: asrLanguageRef.current
            })
          })
          .catch(() => {})
      }
      if (navigator.onLine) {
        // The connection is already back by the time we got here — retry now. The browser only fires
        // 'online' on a state TRANSITION, so waiting for a future event that may never come would wedge.
        retry()
      } else {
        window.addEventListener('online', retry)
        networkRetryCleanupRef.current = () => window.removeEventListener('online', retry)
      }
      return true
    },
    [disarmNetworkRetry, ensureWorker, getAsrBundled]
  )

  const pushAudio = useCallback(
    (sp: Speaker, audio: Float32Array, partial = false, startedAt?: number): void => {
      if (!liveNow() || pausedNow()) return
      // Worklet output reaches this boundary only after its VAD/window admission. This is intentionally
      // per admitted window (never per render quantum), so a verified mic utterance clears the low-priority
      // silent-capture cue immediately without adding audio-path state churn.
      if (sp === 'you') markMicSpeechAdmitted()
      // Cloud STT: pump() does not locally decode, but sticky language still needs the same
      // whisper/parakeet probe cadence so Nova/Soniox refs pin + follow mid-meeting switches
      // before / when the live WS attaches.
      // Cloud pump() does not decode locally. The companion gate still refuses this call: a cloud
      // session's probe result is discarded unless the engine is Whisper, so it must not spawn Parakeet.
      if (
        engineRef.current === 'cloud' &&
        !partial &&
        asrLanguageRef.current === 'auto' &&
        mayDispatchCompanionAsrHost({
          profile: METIS_PACKAGE_PROFILE,
          liveEngine: engineRef.current,
          languagePinned: probePinnedRef.current
        })
      ) {
        probeWindowCountRef.current += 1
        if (shouldProbeLanguageWindow(probeWindowCountRef.current, probePinnedRef.current, !!probeSwitchRunRef.current)) {
          probeLanguageWindow(audio, sp, startedAt)
        }
      }
      queue.current.push({ audio, speaker: sp, partial, startedAt })
      // A preview is covered by the later window from that speaker. Drop it before it delays that line.
      queue.current = dropSupersededPartials(queue.current)
      if (queue.current.length > MAX_QUEUE) {
        const before = queue.current
        const finalsBefore = before.filter((job) => !job.partial).length
        // Bound memory. Previews go first. The newest window of each speaker stays — see trimQueue.
        queue.current = trimQueue(before, MAX_QUEUE)
        const droppedFinals = finalsBefore - queue.current.filter((job) => !job.partial).length
        if (droppedFinals > 0) {
          // A finished window was lost, so the recap can have a gap. A dropped preview is not that gap.
          console.warn(`[listen] audio backpressure: dropped ${droppedFinals} window(s) (queue > ${MAX_QUEUE})`)
          // Surface it — a silent drop reads as "the transcript stopped" with no explanation. Never
          // clobber a more specific note already showing (offline, device-lost, them-silent).
          const broker = brokerSpeechRef.current
          const brokerAvailable = !!broker && broker.transport === 'broker-v1' && broker.engine === 'deepgram-nova3'
          const note = readyNow() ? transcriptionBehindNote(brokerAvailable) : LOADING_DROPPED_MSG
          setState((s) => (s.error == null ? { ...s, error: note } : s))
        }
      }
      pump()
    },
    [pump, probeLanguageWindow]
  )

  const failBrokerAudioRecovery = useCallback(
    (side: 'microphone' | 'system'): boolean =>
      failBrokerCaptureRecovery(
        activeBrokerSpeechRef.current?.transport,
        cloudCaptureIdRef.current,
        side,
        failAdmittedCaptureRef.current
      ),
    []
  )

  // All AudioContext ownership, serialized channel replacement, event subscriptions and channel teardown
  // live in this manager. The host is ref-indirected so asynchronous opens and device callbacks always
  // observe the current capture admission and current hook callbacks.
  const audioChannels = useMemo(
    () =>
      createListenAudioChannels(
        () => ({
          isAdmissionOpen: captureAdmissionIsOpen,
          isLive: () => liveNow(),
          isStopping: () => stoppingNow(),
          isPaused: () => pausedNow(),
          isBrokerCapture: () => activeBrokerSpeechRef.current?.transport === 'broker-v1',
          currentEpoch: () => sessionEpochRef.current,
          startedAt: () => sessionStartedAtRef.current,
          updateCaptureTrack,
          publishMicCapture: (epoch, mic) => {
            activeMicTrackRef.current = mic.track
            publishCaptureHealth(epoch, mic.health)
          },
          armNoSpeechWarning,
          clearNoSpeechWarning,
          clearThemProbation: () => {
            if (themWatchdogRef.current) clearTimeout(themWatchdogRef.current)
            themWatchdogRef.current = null
          },
          themHeard: () => themHeardRef.current,
          themWatchdogDelay: () => THEM_WATCHDOG_MS,
          onThemWatchdogExpired: () => setState((current) => ({ ...current, error: THEM_SILENT_MSG })),
          onThemChannelOpened: () => {
            themHeardRef.current = false
          },
          onFlushAck: (speaker, requestId) => stopFlushAckRef.current?.(speaker, requestId),
          onAudio: pushAudio,
          onThemWindow: () => {
            // This hot path remains a single boolean store until the first window proves the channel alive.
            themWindowSeenRef.current = true
            if (themHeardRef.current) return
            themHeardRef.current = true
            if (themWatchdogRef.current) clearTimeout(themWatchdogRef.current)
            themWatchdogRef.current = null
            setState((current) => (current.error === THEM_SILENT_MSG ? { ...current, error: null } : current))
          },
          onUnexpectedTrackEnd: (speaker, track, channel) => {
            if (!liveNow() || stoppingNow() || audioChannels.current[speaker] !== channel) return
            if (channel.brokerSpeech) {
              const captureId = cloudCaptureIdRef.current
              failAdmittedCapture('A cloud speech audio source ended unexpectedly.', {
                cloudCaptureId: captureId ?? undefined
              })
              return
            }
            console.warn(`[listen] ${speaker} audio track ended unexpectedly (device change / sleep)`)
            audioChannels.close(speaker, channel)
            if (speaker === 'you') {
              micSpeechAdmittedRef.current = false
              clearNoSpeechWarning()
              const micCapture = channel.micCapture
              if (activeMicTrackRef.current === track && micCapture) {
                publishCaptureHealth(
                  channel.admissionEpoch,
                  captureHealthForTrack(track, micCapture.health.requestedDevice, micCapture.health.selectionOutcome)
                )
              }
              setState((current) => micLostState(current, MIC_LOST_MSG))
              void (async () => {
                await channel.micCapture?.release?.()
                if (captureAdmissionIsOpen(channel.admissionEpoch)) await recoverMicRef.current?.()
              })()
            } else {
              themDegradedRef.current = { side: 'them', note: THEM_LOST_MSG, permission: false }
              setState((current) => ({ ...current, error: THEM_LOST_MSG, captureDegraded: themDegradedRef.current }))
              void recoverSystemAudioRef.current?.()
            }
          },
          onContextState: (_speaker, channel) => {
            if (
              liveNow() &&
              !stoppingNow() &&
              !pausedNow() &&
              !channel.brokerSpeech &&
              audioChannels.current[_speaker] === channel &&
              channel.ctx.state === 'suspended'
            )
              void channel.ctx.resume().catch(() => {})
          },
          whisperWorkletUrl,
          cloudWorkletUrl: cloudCaptureWorkletUrl
        }),
        channels.current
      ),
    []
  )
  const openChannel = useCallback(
    (speaker: Speaker, stream: MediaStream, epoch: number, micCapture?: MicCapture): Promise<boolean> =>
      audioChannels.open(speaker, stream, epoch, micCapture),
    [audioChannels]
  )

  // Recovery owns only retry/reentrancy mechanics. Acquisition, admission and UI projections remain
  // injected from Listen so stale device callbacks cannot mutate a successor capture.
  const recoverMicRef = useRef<(() => Promise<void>) | null>(null)
  const wantsSystemRef = useRef(false)
  const wantsMicRef = useRef(false)
  const recoverSystemAudioRef = useRef<(() => Promise<void>) | null>(null)
  const audioRecovery = useMemo(
    () =>
      createListenAudioRecovery(() => ({
        currentEpoch: () => sessionEpochRef.current,
        admissionOpen: captureAdmissionIsOpen,
        wantsSystemAudio: () => wantsSystemRef.current,
        wantsSystemReconnect: () => systemAudioWanted(wantsSystemRef.current, themDegradedRef.current),
        wantsMic: () => wantsMicRef.current && liveNow() && !pausedNow() && !stoppingNow(),
        micDeviceId: () => micDeviceIdRef.current,
        meetingStartedAt: () => sessionStartedAtRef.current,
        acquireMic: (deviceId, meetingStartedAt, signal) => acquireMic(deviceId, meetingStartedAt, signal),
        captureSignal: () => micAcquisitionAbortRef.current?.signal,
        acquireLoopback,
        armAudio: (armed) => window.toto.armAudio(armed),
        openChannel,
        hasChannel: (speaker) => !!channels.current[speaker],
        stopStream: (stream) => stream.getTracks().forEach((track) => track.stop()),
        publishMicRecoveryFailure: (epoch) =>
          publishCaptureHealth(
            epoch,
            captureHealthForTrack(
              null,
              Boolean(micDeviceIdRef.current),
              micSelectionOutcome(Boolean(micDeviceIdRef.current), false, true)
            )
          ),
        micRecoverySucceeded: () =>
          setState((s) =>
            micRecoveredState(
              s,
              [MIC_LOST_MSG, MIC_RECOVERY_FAILED_MSG],
              themDegradedRef.current,
              wantsSystemRef.current,
              !!channels.current.them
            )
          ),
        micRecoveryFailed: () => setState((s) => micLostState(s, MIC_LOST_MSG)),
        micRecoveryExhausted: () => setState((s) => micLostState(s, MIC_RECOVERY_FAILED_MSG)),
        systemRecoverySucceeded: () => {
          themDegradedRef.current = null
          setState((state) => ({
            ...state,
            error:
              state.error === THEM_LOST_MSG ||
              (state.captureDegraded?.side === 'them' && state.error === state.captureDegraded.note)
                ? null
                : state.error,
            captureDegraded: state.captureDegraded?.side === 'them' ? null : state.captureDegraded
          }))
        },
        systemRecoveryFailed: () => {
          setState((state) =>
            themRecoveryFailureIsNoop(state.error, state.captureDegraded)
              ? state
              : {
                  ...state,
                  error: state.error === null ? THEM_LOST_MSG : state.error,
                  captureDegraded: state.captureDegraded ?? { side: 'them', note: THEM_LOST_MSG, permission: false }
                }
          )
        },
        isLive: () => liveNow(),
        isStopping: () => stoppingNow(),
        isPaused: () => pausedNow(),
        isListening: () => liveNow(),
        scheduleThemProbation: (callback, delay) => {
          audioChannels.clearThemWatchdog()
          if (themWatchdogRef.current) clearTimeout(themWatchdogRef.current)
          themWindowSeenRef.current = false
          themWatchdogRef.current = setTimeout(() => {
            themWatchdogRef.current = null
            callback()
          }, delay)
        },
        themChannel: () => channels.current.them,
        themHeard: () => themHeardRef.current,
        themWindowSeen: () => themWindowSeenRef.current,
        setThemWindowSeen: (seen) => {
          themWindowSeenRef.current = seen
        },
        onThemProbationRecycle: () => {
          if (failBrokerAudioRecovery('system')) return
          console.warn('[listen] them silent since the device change — recycling the loopback capture')
          audioChannels.close('them') // recoverSystemAudio refuses to run while a channel is still registered
          themDegradedRef.current = { side: 'them', note: THEM_LOST_MSG, permission: false }
          setState((current) => ({ ...current, error: THEM_LOST_MSG, captureDegraded: themDegradedRef.current }))
          void recoverSystemAudioRef.current?.()
        },
        themProbationDuration: () => THEM_WATCHDOG_MS,
        themDeviceChangeAction: (wantsSystem, hasSystemChannel, sawWindow, hasDeathEvidence) =>
          themDeviceChangeAction(wantsSystem, hasSystemChannel, sawWindow ?? null, hasDeathEvidence),
        retireMicForRecovery: async (epoch) => {
          const channel = channels.current.you
          if (!channel || channel.admissionEpoch !== epoch || !captureAdmissionIsOpen(epoch)) return false
          // Release this exact meeting capture before asking main for its replacement lease.
          // This is channel retirement only; it does not end or recap the meeting.
          audioChannels.close('you', channel)
          await channel.micCapture?.release?.()
          return channels.current.you !== channel && captureAdmissionIsOpen(epoch)
        },
        recoverMicNow: () => {
          if (failBrokerAudioRecovery('microphone')) return
          void recoverMicRef.current?.()
        },
        recoverSystemNow: () => {
          if (failBrokerAudioRecovery('system')) return
          void recoverSystemAudioRef.current?.()
        },
        setSystemPermissionNote: (diagnosis) =>
          setState((current) => withDiagnosedThemNote(current, diagnosis, themDegradedRef)),
        getPermissions: () => window.toto.getPermissions(),
        deviceChangeTarget: () => navigator.mediaDevices,
        isWindows: () => isWindows
      })),
    [failBrokerAudioRecovery, openChannel, publishCaptureHealth]
  )
  recoverMicRef.current = audioRecovery.recoverMic
  recoverSystemAudioRef.current = audioRecovery.recoverSystemAudio
  useEffect(() => audioRecovery.watchDeviceChanges(), [audioRecovery])
  useEffect(() => audioRecovery.watchSystemPermission(), [audioRecovery, state.listening])

  const start = useCallback(
    async (
      source: AudioSource,
      quality: 'best' | 'fast' = 'best',
      engine: 'whisper' | 'parakeet' | 'apple' | 'cloud' = 'parakeet',
      language: string = 'auto',
      startedAt?: number,
      cloudConsent?: CloudSpeechConsentAcknowledgement
    ): Promise<void> => {
      // Synchronous re-entry guard, cleared in finally so a later start is not wedged.
      if (sessionRef.current.startToken) return
      const startOwner = Symbol('listen-start')
      commitSession({ type: 'ARM_START', startToken: startOwner })
      try {
        const configuredBroker = brokerSpeechRef.current
        const brokerMode = configuredBroker?.transport === 'broker-v1' && !cloudConsent?.onDeviceFallback
        engine = liveEngineForLanguage(cloudConsent?.onDeviceFallback ? 'parakeet' : engine, language)
        if (configuredBroker?.transport === 'refused' || (brokerMode && configuredBroker.engine === 'unconfigured')) {
          setState((s) => ({ ...s, error: 'Broker speech settings are invalid or unconfigured.' }))
          return
        }
        if (brokerMode && engine !== 'cloud') {
          setState((s) => ({ ...s, error: 'Broker speech requires the selected cloud speech engine.' }))
          return
        }
        if (
          brokerMode &&
          !cloudSpeechConsentMatches(
            configuredBroker?.transport === 'broker-v1' ? configuredBroker.engine : null,
            source,
            cloudConsent
          )
        ) {
          setState((s) => ({ ...s, error: 'Confirm cloud speech disclosure before starting Listen.' }))
          return
        }
        // Enterprise-live CLOUD_ONLY: refuse local Whisper/Parakeet/Apple before any host/worker boots.
        // Honest error — never silently fall through to another local engine.
        const startGate = await gateStartEngine(engine, enterpriseLiveRef.current, cloudSttProviderRef.current)
        engine = startGate.engine
        if (!startGate.ok) {
          setState((s) => ({
            ...s,
            listening: false,
            capturing: false,
            loading: false,
            ready: false,
            error: startGate.error
          }))
          return
        }
        const cloudProvider =
          engine === 'cloud'
            ? configuredBroker?.transport === 'broker-v1'
              ? configuredBroker.engine
              : effectiveCloudSttProvider(enterpriseLiveRef.current ?? {}, cloudSttProviderRef.current)
            : undefined
        if (!listenSpeechEngine(engine, cloudProvider)) {
          setState((s) => ({
            ...s,
            error: 'The selected speech engine is not configured.'
          }))
          return
        }
        // Capture the caller's requested quality up front, unconditional of which engine ends up running
        // this session — fallBackToWhisper and armNetworkRetry's retry() (both able to fire well after this
        // start() call returns) read requestedQualityRef instead of loadedQualityRef, which stays null for
        // the whole lifetime of a Parakeet session.
        requestedQualityRef.current = quality
        asrLanguageRef.current = language
        // CLOUD_ONLY / enterprise Nova-3+Soniox: pin language from Settings (auto→multi+detect; French→fr-CA).
        // URL builders / session authorize must read these refs — never omit language (Deepgram defaults to en).
        cloudSttNovaLangRef.current = resolveNova3LanguageQuery(language)
        cloudSttSonioxLangRef.current = resolveSonioxLanguageConfig(language)
        if (workerIdleTimer.current) {
          clearTimeout(workerIdleTimer.current)
          workerIdleTimer.current = null
        }
        // A stop() may still be sealing or draining. A fresh session supersedes it, so cancel both stages,
        // abandon its callbacks (the public contract documents that behavior), and close its old channels.
        let supersededStop = false
        const activeStop = stopDrainRef.current
        if (activeStop) {
          if (activeStop.ackTimer) clearTimeout(activeStop.ackTimer)
          stopDrainRef.current = null
          supersededStop = true
        }
        if (drainTimerRef.current) {
          clearTimeout(drainTimerRef.current)
          drainTimerRef.current = null
          supersededStop = true
        }
        if (supersededStop) {
          // The cancelled stop never got to run finishTeardown's closeChannel calls -- close both channels
          // so a speaker the new source excludes cannot leak its AudioContext/MediaStream indefinitely.
          closeChannel('you')
          closeChannel('them')
        }
        if (activeBrokerSpeechRef.current?.transport === 'broker-v1') {
          flushBrokerStopCallbacks('aborted')
          const retiringController = cloudSpeechControllerRef.current
          cloudSpeechControllerRef.current = null
          cloudSttFinalizingRef.current = false
          activeBrokerSpeechRef.current = null
          void retiringController?.cancel()
          retiringController?.dispose()
          closeChannel('you')
          closeChannel('them')
          cloudSegmentLinesRef.current.clear()
          cloudCaptureIdRef.current = null
          endOpenSession()
        }
        if (cloudSttFinalizingRef.current) {
          // A fresh session supersedes the old meeting's bounded provider close. This matters especially
          // when the replacement is local ASR: there is no next cloud start to evict main's authenticated
          // WebSocket, so detach its callbacks and force-close it here instead of letting it run to timeout.
          cloudSttFinalizingRef.current = false
          cloudSttUnsubRef.current?.()
          cloudSttUnsubRef.current = null
          const retiringCloudCaptureId = cloudCaptureIdRef.current
          void window.toto
            .cloudSttStop(retiringCloudCaptureId ? { force: true, captureId: retiringCloudCaptureId } : { force: true })
            .catch(() => {})
        }
        // Do not let an unresponsive cloud IPC from the superseded meeting hold the fresh meeting's
        // graceful close. Each current session re-registers only its own accepted pushes in pump().
        cloudSttPushesRef.current.clear()
        // A warm Whisper worker can be reused only when it has no decode in flight. If a replacement
        // session starts mid-decode, retire that worker so its eventual text/error callback cannot be
        // confused with the new session's job (worker replies carry no request/session identifier).
        if (busy.current && engineRef.current === 'whisper' && workerRef.current) {
          const staleWorker = workerRef.current
          workerRef.current = null
          staleWorker.terminate()
          loadedQualityRef.current = null
          setReadyNow(false)
        }
        const releasedStart = sessionRef.current.startToken !== startOwner
        const myEpoch = ++sessionEpochRef.current
        loadFailedRef.current = false
        commitSession({
          type: 'START_REQUEST',
          epoch: myEpoch,
          startedAt,
          startToken: startOwner,
          error: startGate.note,
          recognizerStatus: recognizerStatusFor(engine, null, language, null)
        })
        if (releasedStart) clearStartToken(startOwner)
        micAcquisitionAbortRef.current?.abort()
        micAcquisitionAbortRef.current = new AbortController()
        const captureStart = captureStateRef.current.begin({
          generation: myEpoch,
          source,
          engine,
          cloudProvider
        })
        if (!captureStart.ok) {
          commitSession({
            type: 'FAIL_CAPTURE',
            epoch: myEpoch,
            error: 'Capture state could not be validated; Listen stopped.'
          })
          return
        }
        // This identity lets a failed capture tear down only its own asynchronous cloud start.  A
        // force-stop can otherwise arrive in main before cloudSttStart has installed an owner, then
        // accidentally stop a later Listen session when the old start finally resolves.
        const cloudCaptureId = engine === 'cloud' && brokerMode ? crypto.randomUUID() : `listen:${myEpoch}`
        cloudCaptureIdRef.current = engine === 'cloud' ? cloudCaptureId : null
        activeBrokerSpeechRef.current = brokerMode ? configuredBroker : null
        brokerConsentRef.current = brokerMode ? (cloudConsent ?? null) : null
        brokerPausedCompleteRef.current = false
        for (const capture of Object.values(brokerRetainedStreamsRef.current)) releaseBrokerRetainedCapture(capture)
        brokerRetainedStreamsRef.current = {}
        cloudSpeechControllerRef.current?.dispose()
        cloudSpeechControllerRef.current = null
        cloudSegmentLinesRef.current.clear()
        onDevice.begin()
        captureMonotonicStartRef.current = performance.now()
        sessionStartedAtRef.current = startedAt
        queue.current = []
        provisionalRef.current = null // fresh session — no carried-over placeholder from the previous one
        pendingWhisperEmbedRef.current = null
        pendingWhisperStartedAtRef.current = undefined
        busy.current = false
        wantsSystemRef.current = source === 'system' || source === 'both'
        wantsMicRef.current = source === 'mic' || source === 'both'
        audioRecovery.resetSystemRetry() // fresh session → no carried-over loopback-retry backoff
        disarmNetworkRetry() // a fresh session supersedes any retry armed for the previous one
        parakeetFailures.current = 0 // reset the failure streak so a new session gets a clean shot at Parakeet
        parakeetEmptyRunRef.current = 0 // clear the empty-window run counter for a fresh session
        engineRef.current = engine
        themRunRef.current = '' // fresh session → no carried-over 'them' question turn
        repeatRunRef.current = { key: '', speaker: '', count: 0 } // fresh session → no carried-over dupe run
        // Fresh session → no carried-over Parakeet language pin (mirrors whisper.worker.ts's own
        // resetFollow, sent further below as part of the 'init' message for the exact same reason).
        probePinnedRef.current = false
        pinnedLangRef.current = null
        probeWindowCountRef.current = 0
        probeSwitchRunRef.current = null
        themDegradedRef.current = null // fresh session → no carried-over 'them' degradation cause
        activeMicTrackRef.current = null
        captureHealthRef.current = null
        micSpeechAdmittedRef.current = false
        clearNoSpeechWarning()
        // Both input paths and recovery must wait for Main's exact reservation. A live local
        // epoch alone is not permission to arm loopback, acquire media, or start speech transport.
        const meetingAdmitted = await window.toto.setListeningState(true, startedAt).catch(() => false)
        if (!captureSessionIsOpen(myEpoch)) {
          // Check ownership before handling denial: a late reply must not fail a successor.
          void window.toto.setListeningState(false, startedAt).catch(() => {})
          return
        }
        if (!meetingAdmitted) {
          failAdmittedCapture(admissionDeniedMessage(window.toto.lastMeetingStartDenial?.()))
          return
        }
        commitSession({ type: 'MAIN_ADMITTED', epoch: myEpoch })
        if (cloudConsent?.onDeviceFallback) onDevice.reportStart(cloudConsent.onDeviceFallback.code)
        const micP: Promise<MicCapture> | null =
          source === 'mic' || source === 'both'
            ? acquireMic(micDeviceIdRef.current, startedAt, micAcquisitionAbortRef.current?.signal)
            : null
        void (async () => {
          if (engine === 'cloud' && activeBrokerSpeechRef.current?.transport === 'broker-v1') {
            if (workerRef.current) {
              workerRef.current.terminate()
              workerRef.current = null
            }
            loadedQualityRef.current = null
            setReadyNow(false)
            setState((s) => ({ ...s, loading: true, loadingPct: null }))
            return
          }
          if (engine === 'cloud') {
            // Cloud STT: capture stays local; inference is live Nova-3 / Soniox WS in main.
            // Do not boot Whisper/Parakeet/Apple. CLOUD_ONLY never falls back locally.
            if (workerRef.current) {
              workerRef.current.terminate()
              workerRef.current = null
            }
            loadedQualityRef.current = null
            setReadyNow(false)
            engineRef.current = 'cloud'
            if (!cloudProvider) {
              failAdmittedCapture('Cloud STT is not configured.', {
                forceCloudStop: true,
                cloudCaptureId
              })
              return
            }
            const provider = cloudProvider
            console.info(
              '[listen] cloud STT session planned:',
              provider,
              'novaLang=',
              cloudSttNovaLangRef.current,
              'sonioxLang=',
              cloudSttSonioxLangRef.current,
              'pinnedLang=',
              pinnedLangRef.current
            )
            setState((s) => ({ ...s, loading: true, loadingPct: null }))
            // Tear prior subscriptions
            cloudSttUnsubRef.current?.()
            cloudSttUnsubRef.current = null
            const offFinal = window.toto.onCloudSttFinal((line) => {
              if ((!liveNow() && !cloudSttFinalizingRef.current) || sessionEpochRef.current !== myEpoch) return
              const committedAt = commitLine(line.text, line.speaker, line.name)
              // Cloud finals already carry Speaker N / Unknown from mapCloudFinalToLine — voiceprint
              // upgrade mirrors Whisper echo handling so enrolled names replace session placeholders.
              if (committedAt !== null && line.speaker === 'them' && canUpgradeSpeakerLabel(line.name)) {
                const emb = lastThemEmbedRef.current
                if (emb?.audio?.length && !speakerEmbedResultIsStale(emb.epoch, sessionEpochRef.current)) {
                  const speakerEpoch = emb.epoch
                  void window.toto
                    .speakerEmbed(emb.audio, 'them', emb.startedAt)
                    .then((res) => {
                      if (speakerEmbedResultIsStale(speakerEpoch, sessionEpochRef.current)) return
                      if (res?.echo) {
                        dropCommittedLine(committedAt)
                        return
                      }
                      if (res?.name) attachSpeakerName(committedAt, res.name)
                    })
                    .catch(() => {})
                }
              }
            })
            const track = cloudTrackListeners(
              () => (liveNow() || cloudSttFinalizingRef.current) && sessionEpochRef.current === myEpoch,
              themDegradedRef,
              setState,
              () => onDevice.attempt('TRANSPORT', myEpoch, () => undefined)
            )
            const offErr = window.toto.onCloudSttError(track.onError)
            const offRecovered = window.toto.onCloudSttTrackRecovered(track.onRecovered)
            cloudSttUnsubRef.current = () => {
              offFinal()
              offErr()
              offRecovered()
            }
            try {
              cloudSttFinalizingRef.current = false
              const started = await window.toto.cloudSttStart({
                provider,
                asrLanguage: language,
                pinnedLang: pinnedLangRef.current,
                profileName: micProfileNameRef.current,
                meetingId: startedAt ? String(startedAt) : undefined,
                captureId: cloudCaptureId
              })
              if (!captureAdmissionIsOpen(myEpoch)) {
                // Capture may have failed while the IPC start was in flight.  Repeat the exact
                // force-stop after the start acknowledgement: this covers Stop reaching main before
                // it had an owner, without permitting an old start to close a newer session.
                void window.toto.cloudSttStop({ force: true, captureId: cloudCaptureId }).catch(() => {})
                return
              }
              if (!started?.ok) {
                console.warn('[listen] cloud STT start failed:', started?.error || started?.code)
                onDevice.attempt(legacyStartRefusal(started?.code), myEpoch, (lean) =>
                  failAdmittedCapture(lean ?? onDevice.startMessage(started?.code), {
                    forceCloudStop: true,
                    cloudCaptureId
                  })
                )
                return
              }
              if (!listenSpeechEngine('cloud', started.provider)) {
                failAdmittedCapture('Cloud speech provider was not acknowledged.', {
                  forceCloudStop: true,
                  cloudCaptureId
                })
                return
              }
              if (!updateCaptureEngine(myEpoch, 'cloud', started.provider)) return
              setReadyNow(true)
              onDevice.established()
              setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null }))
              if (readyNow()) pump() // drain windows captured while WS connected
            } catch (e) {
              if (!captureAdmissionIsOpen(myEpoch)) return
              const msg = e instanceof Error ? e.message : String(e)
              failAdmittedCapture(msg || 'Cloud STT failed to start.', {
                forceCloudStop: true,
                cloudCaptureId
              })
            }
            return
          }
          if (engine === 'parakeet') {
            // Parakeet runs in the MAIN process; free any warm Whisper worker, then require its bundled model.
            // ANY failure falls back to Whisper so Listen always works.
            if (workerRef.current) {
              workerRef.current.terminate()
              workerRef.current = null
            }
            loadedQualityRef.current = null
            setReadyNow(false)
            setState((s) => ({ ...s, loading: true, loadingPct: null }))
            const loaded = await loadParakeet(
              window.toto,
              () => captureAdmissionIsOpen(myEpoch),
              (pct) => setState((s) => ({ ...s, loadingPct: pct }))
            )
            if (loaded === 'closed') return
            if (loaded === 'ready') {
              setReadyNow(true)
              setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null }))
              pump()
            } else {
              const whisperGate = whisperFallbackGate(enterpriseLiveRef.current)
              if (!whisperGate.ok) {
                console.warn('[listen] parakeet unavailable; CLOUD_ONLY blocks Whisper fallback')
                failAdmittedCapture(whisperGate.error)
                return
              }
              console.warn('[listen] parakeet unavailable, using whisper:', loaded.failed.message)
              if (!updateCaptureEngine(myEpoch, 'whisper')) return
              engineRef.current = 'whisper'
            }
          }

          if (engine === 'apple') {
            // Apple Speech has no bundled-model check; an unavailable helper returns empty windows.
            if (workerRef.current) {
              workerRef.current.terminate()
              workerRef.current = null
            }
            loadedQualityRef.current = null
            setReadyNow(true)
            setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null }))
            pump()
          }

          if (!captureAdmissionIsOpen(myEpoch)) return

          if (engineRef.current === 'whisper') {
            // If the quality changed since the warm worker loaded (or we just fell back from Parakeet),
            // terminate so the next init reloads the correct model. Unchanged quality → instant warm restart.
            if (workerRef.current && loadedQualityRef.current !== null && loadedQualityRef.current !== quality) {
              workerRef.current.terminate()
              workerRef.current = null
              setReadyNow(false)
            }
            loadedQualityRef.current = quality
            setState((s) => ({ ...s, loading: !readyNow() }))
            // The worker selects the model: 'best' → WebGPU + whisper-large-v3-turbo (~99 languages); 'fast'
            // (or fallback) → WASM + whisper-base. init is a no-op if a model is already loaded.
            // bundled: true → worker uses the asr-model:// scheme (offline, packaged resources);
            //          false → development-only remote resolver when local assets were not provisioned.
            const bundled = await getAsrBundled()
            if (!captureAdmissionIsOpen(myEpoch)) return
            if (!bundled && !navigator.onLine && !readyNow()) {
              // Non-bundled (remote-model) path needs the network to fetch the model and we're offline right
              // now — skip the guaranteed-to-fail fetch and go straight to the "waiting for network" state
              // instead of surfacing a raw, confusing fetch error. armNetworkRetry arms the auto-restart.
              armNetworkRetry('offline')
            } else {
              // resetFollow: a fresh session must never inherit the previous meeting's converged
              // language-follow state from a warm worker (see whisper.worker.ts's init handler).
              // A missing Whisper runtime throws from the worker constructor. That rejection used to
              // escape this unawaited start and reach the crash reporter while Listen stayed on.
              // Fail this start once and do not construct the worker again.
              try {
                ensureWorker().postMessage({
                  type: 'init',
                  quality,
                  bundled,
                  language: asrLanguageRef.current,
                  resetFollow: true
                })
              } catch (error) {
                if (!captureSessionIsOpen(myEpoch)) return
                const message =
                  error instanceof Error && error.message
                    ? error.message
                    : 'The optional Whisper runtime is not configured for this package.'
                failAdmittedCapture(message)
                return
              }
            }
            if (readyNow()) pump() // warm worker already ready → drain immediately
          }
        })()

        // Mic and system capture fail independently so one side cannot mask the other.
        let micOk = false
        let sysOk = false
        let sysErr: Error | null = null // captured for error-message classification below

        let micErrName: string | null = null
        if (micP) {
          let mic: MicCapture | null = null
          try {
            const admittedMic = await micP
            mic = admittedMic
            if (!captureAdmissionIsOpen(myEpoch)) {
              if (admittedMic.release) await admittedMic.release()
              else admittedMic.stream.getTracks().forEach((track) => track.stop())
              return
            }
            micOk = await openChannel('you', admittedMic.stream, myEpoch, admittedMic)
            if (!micOk) admittedMic.release?.()
            if (!micOk && !captureAdmissionIsOpen(myEpoch)) return
          } catch (e) {
            // openChannel can reject after capture acquisition but before it takes ownership.
            // Always release the exact main meeting grant on that edge.
            // (If a channel took ownership, its close path performs this release instead.)
            mic?.release?.()
            if (!captureAdmissionIsOpen(myEpoch)) return
            publishCaptureHealth(
              myEpoch,
              captureHealthForTrack(
                null,
                Boolean(micDeviceIdRef.current),
                micSelectionOutcome(Boolean(micDeviceIdRef.current), false, true)
              )
            )
            micErrName = (e as Error)?.name ?? null
            console.warn('[listen] microphone capture failed:', micErrName, (e as Error)?.message)
          }
        }

        if (source === 'system' || source === 'both') {
          try {
            if (!captureAdmissionIsOpen(myEpoch)) return
            await window.toto.armAudio(true) // arm the loopback handler only for this request
            let sys: MediaStream
            try {
              if (!captureAdmissionIsOpen(myEpoch)) return
              // MQA-267: acquired through the one shared path (voice processing disabled on the
              // loopback — AEC on this track subtracts the very audio it exists to capture).
              //
              // IMPORTANT (macOS): do NOT call t.stop() on the returned video track here. The video and
              // audio loopback share a single ScreenCaptureKit SCStream session; stopping the video
              // track before the audio worklet is connected can terminate that SCStream, leaving the
              // audio track in readyState 'ended' — alive in getAudioTracks() but producing no PCM.
              // openChannel() stores the full stream (video + audio); closeChannel() calls t.stop()
              // on every track when Listen ends, releasing the recording indicator cleanly then.
              // acquireLoopback never stops tracks, so this contract holds.
              sys = await acquireLoopback(myEpoch)
            } finally {
              await window.toto.armAudio(false)
            }
            if (!captureAdmissionIsOpen(myEpoch)) {
              sys.getTracks().forEach((t) => t.stop())
              return
            }
            // Verify a live (non-ended) audio track is present.  If Screen Recording permission is
            // missing, main's handler returns callback({}) which makes getDisplayMedia throw AbortError
            // (caught below as isSysPermDenied).  If permission is granted but the track is already
            // ended (rare SCKit version mismatch), surface that explicitly rather than passing a
            // silent stream to the worklet.
            const liveAudio = sys.getAudioTracks().filter((t) => t.readyState !== 'ended')
            if (!liveAudio.length) {
              sys.getTracks().forEach((t) => t.stop())
              throw new Error('no system audio track') // non-abort → isSysPermDenied = false below
            }
            sysOk = await openChannel('them', sys, myEpoch)
            if (!sysOk && !captureAdmissionIsOpen(myEpoch)) return
          } catch (e) {
            if (!captureAdmissionIsOpen(myEpoch)) return
            sysErr = e as Error
            console.warn('[listen] system-audio capture failed:', sysErr?.name, sysErr?.message)
          }
        }

        // AbortError or NotAllowedError from getDisplayMedia almost always means Screen Recording
        // permission was denied.  main's setDisplayMediaRequestHandler uses { useSystemPicker: false }
        // so there is NO user-facing picker to cancel — callback({}) from the main guard (fired when
        // desktopCapturer.getSources() returns empty due to missing permission) is what throws AbortError
        // in the renderer.  Surface the real cause rather than blaming a sleeping display.
        const isSysPermDenied =
          sysErr !== null &&
          (sysErr.name === 'AbortError' || sysErr.name === 'NotAllowedError' || /abort/i.test(sysErr.message ?? ''))

        if (!captureAdmissionIsOpen(myEpoch)) return
        const currentCapture = captureStateRef.current.snapshot(myEpoch)
        if (!currentCapture.ok) {
          if (currentCapture.reason === 'invalid-state') captureStateFailureRef.current?.(myEpoch)
          return
        }
        const capturedTracks = currentCapture.state.capturedTracks
        const micCaptured = capturedTracks.includes('microphone')
        const sysCaptured = capturedTracks.includes('system')
        if (!micOk && !sysOk) {
          const msg = captureStartFailureMessage({
            source,
            micErrorName: micErrName,
            sysPermDenied: isSysPermDenied,
            windows: isWindows,
            platform: settingsCopyPlatform()
          })
          failAdmittedCapture(msg, {
            forceCloudStop: engineRef.current === 'cloud',
            cloudCaptureId: engineRef.current === 'cloud' ? cloudCaptureId : undefined
          })
          // MQA-285: a failed start must not idle-unload a hot prewarmed engine — the next Listen
          // (or a retry) should still be instant. Unmount is the only teardown of the worker.
          return
        }
        if (!capturedTracks.length) {
          failAdmittedCapture('No requested audio track opened. Listen stopped.', {
            forceCloudStop: engineRef.current === 'cloud',
            cloudCaptureId: engineRef.current === 'cloud' ? cloudCaptureId : undefined
          })
          return
        }

        // One side is live. Windows keeps the Mic only chip and sends no Copilot banner.
        const sideHost = settingsCopyPlatform() === 'linux' ? 'linux' : isWindows
        const { note, banner } = missingSideCapture(source, micCaptured, sysCaptured, isSysPermDenied, sideHost)
        const captureDegraded: CaptureDegraded | null = note
          ? { side: micCaptured ? 'them' : 'you', note, permission: micCaptured && isSysPermDenied }
          : null
        themDegradedRef.current = captureDegraded?.side === 'them' ? captureDegraded : null
        // Capture is confirmed now; consent/recording indicators must not use optimistic listening alone.
        // Preserve Whisper failure/retry state reported while capture acquisition was pending.
        if (!captureAdmissionIsOpen(myEpoch)) return
        setState((s) => ({
          ...s,
          captureDegraded,
          listening: true,
          capturing: capturedTracks.length > 0,
          error: noteAfterCapture(engineRef.current, s.error, banner, !!cloudConsent?.onDeviceFallback),
          loading: !readyNow() && (engineRef.current !== 'whisper' || s.error === null || s.loading)
        }))

        if (engineRef.current === 'cloud' && activeBrokerSpeechRef.current?.transport === 'broker-v1') {
          const snapshot = captureStateRef.current.snapshot(myEpoch)
          if (!snapshot.ok || !cloudConsent) {
            failAdmittedCapture('Broker speech capture could not be validated.')
            return
          }
          const started = await startBrokerSessionRef.current?.({
            epoch: myEpoch,
            captureId: cloudCaptureId,
            capture: snapshot.state,
            consent: cloudConsent
          })
          if (!started && captureAdmissionIsOpen(myEpoch)) failAdmittedCapture('Cloud speech capture did not start.')
        }
      } finally {
        // Every exit path (the several early `return`s above, a thrown error, or the normal fall-through)
        // clears the guard so a later, legitimate start() is never permanently blocked.
        if (sessionRef.current.startToken === startOwner) clearStartToken(startOwner)
      }
    },
    // closeChannel referenced in body (defined below); stable useCallback, omitted to avoid TDZ in deps
    [armNetworkRetry, disarmNetworkRetry, ensureWorker, getAsrBundled, openChannel, pump]
  )

  const closeChannel = useCallback(
    (sp: Speaker, expected?: Channel, options: { retainStream?: boolean; retainCaptureState?: boolean } = {}): void =>
      audioChannels.close(sp, expected, options),
    [audioChannels]
  )

  /**
   * End a session that was admitted by main but then fails before a usable decoder is ready.
   * This deliberately does not use stop(): normal Stop seals worklets, drains queued audio, and lets
   * cloud speech deliver its terminal result. A failed start has no valid decoder to drain into, so it
   * must instead release every capture handle immediately and send the same start identity back to main.
   */
  const failAdmittedCapture = useCallback(
    (
      error: string,
      options: {
        forceCloudStop?: boolean
        cloudCaptureId?: string
        force?: boolean
        endedBy?: { reason: string; startedAt: number }
      } = {}
    ): void => {
      // A normal Stop owns its seal and drain once phase is stopping. A decoder rejection that lands
      // after that boundary belongs to the retiring session and must not bypass the final-audio path.
      if (!options.force && !captureSessionIsOpen(sessionEpochRef.current)) return
      clearStartToken()
      micAcquisitionAbortRef.current?.abort()
      micAcquisitionAbortRef.current = null
      const startedAt = sessionStartedAtRef.current
      const epoch = sessionEpochRef.current
      if (options.force) {
        // A main-owned revoke is terminal even when the ordinary Stop path is sealing/draining.
        // Invalidate that drain so it cannot later publish or retain work for this revoked epoch.
        sessionEpochRef.current += 1
        // Idle before observers run, so a stop() inside a revoke callback cannot open another drain.
        commitSession({
          type: 'FAIL_CAPTURE',
          epoch: sessionEpochRef.current,
          error,
          endedBy: options.endedBy
        })
        if (drainTimerRef.current) clearTimeout(drainTimerRef.current)
        drainTimerRef.current = null
        const activeStop = stopDrainRef.current
        if (activeStop) {
          if (activeStop.ackTimer) clearTimeout(activeStop.ackTimer)
          activeStop.ackTimer = null
          activeStop.phase = 'finished'
          settleStopCallbacks(activeStop, 'revoked')
        }
        stopDrainRef.current = null
        flushBrokerStopCallbacks('revoked')
        workerRef.current?.terminate()
        workerRef.current = null
      }
      const brokerCapture = activeBrokerSpeechRef.current?.transport === 'broker-v1'
      const brokerController = cloudSpeechControllerRef.current
      if (brokerCapture) {
        cloudSttFinalizingRef.current = false
        cloudSpeechControllerRef.current = null
        activeBrokerSpeechRef.current = null
        if (brokerController) {
          void brokerController.cancel()
          brokerController.dispose()
        }
        cloudCaptureIdRef.current = null
      }
      activeMicTrackRef.current = null
      clearNoSpeechWarning()
      busy.current = false
      queue.current = []
      clearProvisional()
      pendingWhisperEmbedRef.current = null
      pendingWhisperStartedAtRef.current = undefined
      themRunRef.current = ''
      disarmNetworkRetry()
      for (const speaker of ['you', 'them'] as const) closeChannel(speaker)
      for (const capture of Object.values(brokerRetainedStreamsRef.current)) releaseBrokerRetainedCapture(capture)
      brokerRetainedStreamsRef.current = {}
      captureStateRef.current.clear(epoch)
      if (options.forceCloudStop && !brokerCapture) {
        cloudSttFinalizingRef.current = false
        cloudSttUnsubRef.current?.()
        cloudSttUnsubRef.current = null
        cloudSttPushesRef.current.clear()
        if (options.cloudCaptureId && cloudCaptureIdRef.current === options.cloudCaptureId) {
          cloudCaptureIdRef.current = null
        }
        void window.toto
          .cloudSttStop(options.cloudCaptureId ? { force: true, captureId: options.cloudCaptureId } : { force: true })
          .catch(() => {})
      }
      void window.toto.setListeningState(false, startedAt).catch(() => {})
      commitSession({ type: 'FAIL_CAPTURE', epoch: sessionEpochRef.current, error })
    },
    [clearProvisional, closeChannel, disarmNetworkRetry]
  )
  failAdmittedCaptureRef.current = failAdmittedCapture
  // Cloud speech failed and the on-device backup may take over (LS-2): listen-on-device-switch decides, these are the effects.
  const onDevice = useMemo(
    () =>
      createOnDeviceSwitch({
        bridge: () => window.toto,
        isOpen: captureAdmissionIsOpen,
        profile: () => enterpriseLiveRef.current,
        startedAt: () => sessionStartedAtRef.current,
        elapsedMs: () =>
          sessionStartedAtRef.current !== undefined
            ? Date.now() - sessionStartedAtRef.current
            : performance.now() - captureMonotonicStartRef.current,
        retireCloud: () => {
          const controller = cloudSpeechControllerRef.current
          const captureId = cloudCaptureIdRef.current ?? undefined
          cloudSpeechControllerRef.current = null
          activeBrokerSpeechRef.current = null
          brokerConsentRef.current = null
          engineRef.current = 'parakeet' // queued windows now wait for the engine; nothing is pushed to the cloud
          setReadyNow(false)
          void controller?.cancel()
          controller?.dispose()
          cloudSttUnsubRef.current?.()
          cloudSttUnsubRef.current = null
          if (!controller) void window.toto.cloudSttStop({ force: true, captureId }).catch(() => {})
          cloudCaptureIdRef.current = null
          cloudSttFinalizingRef.current = false
          cloudSttPushesRef.current.clear()
          cloudSegmentLinesRef.current.clear()
        },
        announce: (note) => {
          if (isCloudTrackNote(themDegradedRef.current?.note)) themDegradedRef.current = null
          setState((s) => ({
            ...withoutCloudTrackNotes(s),
            error: note,
            ready: false,
            loading: true,
            loadingPct: null,
            recognizerStatus: recognizerStatusFor('parakeet', null, asrLanguageRef.current, null)
          }))
        },
        restartChannels: async (epoch) => {
          const open = (['you', 'them'] as const).flatMap((sp) => {
            const channel = channels.current[sp]
            return channel ? [{ sp, stream: channel.stream, mic: channel.micCapture }] : []
          })
          for (const { sp } of open) closeChannel(sp, undefined, { retainStream: true, retainCaptureState: true })
          if (!updateCaptureEngine(epoch, 'parakeet')) return false
          parakeetFailures.current = 0
          for (const { sp, stream, mic } of open) if (!(await openChannel(sp, stream, epoch, mic))) return false
          return true
        },
        loadParakeet: async (epoch) => {
          const loaded = await loadParakeet(
            window.toto,
            () => captureAdmissionIsOpen(epoch),
            (pct) => setState((s) => ({ ...s, loadingPct: pct }))
          )
          return typeof loaded === 'string' ? loaded : 'unavailable'
        },
        ready: () => {
          setReadyNow(true)
          setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null }))
          pump()
        },
        fail: failAdmittedCapture,
        onFallback: (reason) => onFallbackRef.current?.(reason)
      }),
    []
  )
  const brokerOwnerCallbacks = cloudSpeechListenOwnerCallbacks(
    (identity, reason) =>
      captureAdmissionIsOpen(identity.epoch) &&
      cloudCaptureIdRef.current === identity.captureId &&
      activeBrokerSpeechRef.current?.transport === 'broker-v1' &&
      (reason === 'ceiling' || !cloudSttFinalizingRef.current),
    failAdmittedCapture,
    onDevice.attempt
  )
  startBrokerSessionRef.current = (input) =>
    startCloudSpeechSession(input, {
      bridge: window.toto,
      language: cloudSttNovaLangRef.current.language,
      isAdmissionOpen: captureAdmissionIsOpen,
      setController: (controller) => {
        cloudSpeechControllerRef.current = controller
      },
      setCaptureId: (captureId) => {
        cloudCaptureIdRef.current = captureId
      },
      applyEvent: (event, epoch) => {
        if (sessionEpochRef.current !== epoch || (!captureAdmissionIsOpen(epoch) && !cloudSttFinalizingRef.current))
          return
        const segment = cloudSpeechTranscriptSegment(event)
        if (segment)
          commitLine(segment.text, segment.speaker, undefined, false, {
            segmentId: segment.segmentId,
            providerLanguage: segment.providerLanguage,
            preserveProviderText: true,
            speech: segment.speech
          })
      },
      onFailure: brokerOwnerCallbacks.onFailure,
      onStopped: brokerOwnerCallbacks.onStopped,
      attachTrack: async (track, controller) => {
        const speaker: Speaker = track === 'microphone' ? 'you' : 'them'
        const channel = channels.current[speaker]
        if (!channel?.brokerSpeech) return false
        const offset = Math.floor((performance.now() - captureMonotonicStartRef.current) * 16)
        if (!controller.attachTrack(track, channel.worklet.port, offset)) return false
        try {
          await channel.ctx.resume()
          return true
        } catch {
          return false
        }
      },
      fail: failAdmittedCapture,
      retired: () => onDevice.claimed(sessionEpochRef.current),
      setReady: () => {
        setReadyNow(true)
        onDevice.established()
        setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null }))
      }
    })
  resumeBrokerSessionRef.current = async (): Promise<void> => {
    const previous = captureStateRef.current.snapshot(sessionEpochRef.current)
    const configured = activeBrokerSpeechRef.current
    const consent = brokerConsentRef.current
    if (!previous.ok || configured?.transport !== 'broker-v1' || !consent) {
      failAdmittedCapture('Cloud speech could not resume safely.')
      return
    }
    const requested = previous.state.requestedTracks
    const source = audioSourceForTracks(requested)
    const generation = sessionEpochRef.current + 1
    const captureId = crypto.randomUUID()
    brokerPausedCompleteRef.current = false
    cloudSttFinalizingRef.current = false
    commitSession({ type: 'RESUME', epoch: generation, reopen: true })
    notifyMeetingPhase('resume')
    setReadyNow(false)
    cloudCaptureIdRef.current = captureId
    cloudSegmentLinesRef.current.clear()
    const begun = captureStateRef.current.begin({
      generation,
      source,
      engine: 'cloud',
      cloudProvider: configured.engine
    })
    if (!begun.ok) {
      failAdmittedCapture('Cloud speech capture could not be validated.')
      return
    }
    setState((s) => ({ ...s, paused: false, capturing: false, ready: false, loading: true, loadingPct: null }))

    const openRetained = async (speaker: Speaker, track: Track): Promise<boolean> => {
      const retained = brokerRetainedStreamsRef.current[speaker]
      if (!retained || !retained.stream.getAudioTracks().some((candidate) => candidate.readyState === 'live'))
        return false
      if (!(await openChannel(speaker, retained.stream, generation, retained.micCapture))) return false
      brokerRetainedStreamsRef.current[speaker] = undefined
      return true
    }
    try {
      for (const track of previous.state.capturedTracks) {
        const speaker: Speaker = track === 'microphone' ? 'you' : 'them'
        if (!(await openRetained(speaker, track))) {
          failAdmittedCapture(`Cloud ${track} stream could not resume.`)
          return
        }
      }
      const capture = captureStateRef.current.snapshot(generation)
      if (!capture.ok || capture.state.capturedTracks.length === 0) {
        failAdmittedCapture('Cloud speech capture could not be validated.')
        return
      }
      const started = await startBrokerSessionRef.current?.({
        epoch: generation,
        captureId,
        capture: capture.state,
        consent
      })
      if (!started && captureAdmissionIsOpen(generation)) failAdmittedCapture('Cloud speech could not resume.')
    } catch {
      if (captureAdmissionIsOpen(generation)) failAdmittedCapture('Cloud speech could not resume.')
    }
  }
  captureStateFailureRef.current = (epoch): void => {
    if (!captureAdmissionIsOpen(epoch)) return
    const cloudCaptureId = cloudCaptureIdRef.current
    failAdmittedCapture('Capture state could not be validated; Listen stopped.', {
      forceCloudStop: engineRef.current === 'cloud' && activeBrokerSpeechRef.current?.transport !== 'broker-v1',
      cloudCaptureId: engineRef.current === 'cloud' ? (cloudCaptureId ?? undefined) : undefined
    })
  }

  // Pause suspends AudioContexts and leaves tracks open so macOS loopback survives.
  const pause = useCallback((): void => {
    if (!sessionRef.current.admitted || !liveNow() || pausedNow() || stoppingNow()) return
    commitSession({ type: 'PAUSE', epoch: sessionEpochRef.current })
    notifyMeetingPhase('pause')
    clearNoSpeechWarning()
    // Pause clears the them watchdog so a quiet pause is not reported as silence.
    if (themWatchdogRef.current) {
      clearTimeout(themWatchdogRef.current)
      themWatchdogRef.current = null
    }
    if (activeBrokerSpeechRef.current?.transport === 'broker-v1') {
      cloudSttFinalizingRef.current = true
      brokerPausedCompleteRef.current = false
      const epoch = sessionEpochRef.current
      const controller = cloudSpeechControllerRef.current
      let pauseOperation!: Promise<void>
      pauseOperation = (async () => {
        let result: Awaited<ReturnType<CloudSpeechController['stop']>> | null = null
        try {
          if (controller) result = await controller.stop()
        } catch {
          result = null
        }
        if (sessionEpochRef.current !== epoch || !captureAdmissionIsOpen(epoch)) return
        if (!result?.ok || !result.complete) {
          cloudSttFinalizingRef.current = false
          failAdmittedCapture('Cloud speech could not finish safely before Pause.')
          return
        }
        for (const speaker of ['you', 'them'] as const) {
          const channel = channels.current[speaker]
          if (!channel) continue
          if (channel.stream.getAudioTracks().some((track) => track.readyState === 'ended')) {
            cloudSttFinalizingRef.current = false
            failAdmittedCapture('An audio source ended while cloud speech was paused.')
            return
          }
          brokerRetainedStreamsRef.current[speaker] = { stream: channel.stream, micCapture: channel.micCapture }
          closeChannel(speaker, channel, { retainStream: true, retainCaptureState: true })
        }
        if (controller) controller.dispose()
        if (cloudSpeechControllerRef.current === controller) cloudSpeechControllerRef.current = null
        cloudCaptureIdRef.current = null
        brokerPausedCompleteRef.current = true
        setReadyNow(false)
        commitSession({ type: 'DROP_TRACKS', epoch })
        cloudSttFinalizingRef.current = false
        setState((s) => ({ ...s, loading: false }))
      })().finally(() => {
        if (brokerPausePromiseRef.current === pauseOperation) brokerPausePromiseRef.current = null
        if (brokerResumeAfterPauseRef.current) {
          brokerResumeAfterPauseRef.current = false
          if (liveNow() && pausedNow() && brokerPausedCompleteRef.current && !stoppingNow())
            void resumeBrokerSessionRef.current?.()
        }
      })
      brokerPausePromiseRef.current = pauseOperation
      return
    }
    // Flush partial PCM before suspend so resume cannot splice it into the next utterance.
    const flushAll = (): void => {
      for (const ch of Object.values(channels.current)) {
        try {
          ch?.worklet.port.postMessage('flush')
        } catch {
          /* ignore if port is already closed */
        }
      }
    }
    flushAll()
    const PAUSE_DRAIN_CEILING_MS = 4000
    const startedAt = Date.now()
    const waitThenSuspend = (): void => {
      if (!pausedNow()) return // resumed before the drain finished — nothing left to suspend
      if ((queue.current.length === 0 && !busy.current) || Date.now() - startedAt > PAUSE_DRAIN_CEILING_MS) {
        flushAll()
        for (const ch of Object.values(channels.current)) {
          void ch?.ctx.suspend().catch(() => {})
        }
        return
      }
      setTimeout(waitThenSuspend, 60)
    }
    setTimeout(waitThenSuspend, 80)
  }, [closeChannel, failAdmittedCapture])

  const resume = useCallback((): void => {
    if (!liveNow() || !pausedNow() || stoppingNow()) return
    if (activeBrokerSpeechRef.current?.transport === 'broker-v1') {
      if (brokerPausePromiseRef.current) {
        brokerResumeAfterPauseRef.current = true
        return
      }
      void resumeBrokerSessionRef.current?.()
      return
    }
    commitSession({ type: 'RESUME', epoch: sessionEpochRef.current, reopen: false })
    notifyMeetingPhase('resume')
    for (const ch of Object.values(channels.current)) {
      void ch?.ctx.resume().catch(() => {})
    }
    // Re-arm the 'them' watchdog (paused above) so a still-silent 'them' channel gets a fresh
    // THEM_WATCHDOG_MS window post-resume instead of staying permanently disarmed. No-op if 'them' isn't
    // open, or if it already emitted audio before the pause (the channel manager checks its first-window state).
    if (channels.current.them) audioChannels.armThemWatchdog()
    if (captureHealthRef.current?.trackState === 'connected') armNoSpeechWarning(sessionEpochRef.current)
  }, [])

  stopFlushAckRef.current = (speaker, requestId): void => {
    const operation = stopDrainRef.current
    const channel = operation?.pendingAcks.get(speaker)
    if (!operation || operation.epoch !== sessionEpochRef.current || operation.requestId !== requestId || !channel)
      return
    operation.pendingAcks.delete(speaker)
    // MessagePort ordering guarantees final audio was delivered before this ACK. Stop the exact sealed
    // capture channel now; native ASR remains alive until the renderer queue/in-flight decode settles.
    closeChannel(speaker, channel)
    if (operation.pendingAcks.size === 0) operation.beginDrain()
  }

  const stop = useCallback(
    (onDrained?: StopDrainCallback): void => {
      // A worker crash already tore capture down. stop() must not wipe that error or redo the teardown.
      if (crashedNow()) {
        onDrained?.('aborted')
        return
      }
      const phase = sessionRef.current.phase
      if (phase === 'idle' || phase === 'drained') {
        if (sessionRef.current.startToken) clearStartToken()
        onDrained?.(sessionRef.current.endedBy ? 'revoked' : 'drained')
        return
      }
      if (phase === 'stopping') {
        const brokerLive = activeBrokerSpeechRef.current?.transport === 'broker-v1'
        if (onDrained && stopDrainRef.current) stopDrainRef.current.callbacks.push(onDrained)
        else if (onDrained && (brokerStopCallbacksRef.current.length > 0 || brokerLive))
          brokerStopCallbacksRef.current.push(onDrained)
        else if (onDrained) {
          commitSession({ type: 'FAIL_CAPTURE', epoch: sessionEpochRef.current, error: sessionRef.current.error })
          onDrained('revoked')
        }
        return
      }
      const wasPaused = pausedNow()
      const myEpoch = sessionEpochRef.current
      const cloudCaptureId = cloudCaptureIdRef.current
      const startedAt = sessionStartedAtRef.current
      const ownedSession = liveNow()
      commitSession({ type: 'STOP_BEGIN', epoch: myEpoch })
      notifyMeetingPhase('stopping')
      clearStartToken()
      micAcquisitionAbortRef.current?.abort()
      micAcquisitionAbortRef.current = null
      if (activeBrokerSpeechRef.current?.transport === 'broker-v1') {
        if (onDrained) brokerStopCallbacksRef.current.push(onDrained)
        const ownedStops = brokerStopCallbacksRef.current
        cloudSttFinalizingRef.current = true
        const controller = cloudSpeechControllerRef.current
        const wasPausedComplete = !controller && brokerPausedCompleteRef.current
        void (async () => {
          let outcome: StopDrainOutcome = 'aborted'
          try {
            let result: Awaited<ReturnType<CloudSpeechController['stop']>> | null = null
            try {
              if (controller) result = await controller.stop()
            } catch {
              result = null
            }
            const complete = wasPausedComplete || (!!result?.ok && result.complete)
            if (sessionEpochRef.current !== myEpoch) return
            cloudSttFinalizingRef.current = false
            setReadyNow(false)
            activeMicTrackRef.current = null
            clearNoSpeechWarning()
            closeChannel('you')
            closeChannel('them')
            for (const capture of Object.values(brokerRetainedStreamsRef.current)) {
              releaseBrokerRetainedCapture(capture)
            }
            brokerRetainedStreamsRef.current = {}
            brokerPausedCompleteRef.current = false
            captureStateRef.current.clear(myEpoch)
            if (controller) controller.dispose()
            if (cloudSpeechControllerRef.current === controller) cloudSpeechControllerRef.current = null
            activeBrokerSpeechRef.current = null
            if (cloudCaptureIdRef.current === cloudCaptureId) cloudCaptureIdRef.current = null
            if (ownedSession) void window.toto.setListeningState(false, startedAt).catch(() => {})
            const incomplete = 'Cloud speech could not confirm a complete transcript before Stop.'
            const error = !complete ? sessionRef.current.error || incomplete : sessionRef.current.error
            commitSession({ type: 'STOP_DRAINED', epoch: myEpoch, error })
            outcome = 'drained'
          } finally {
            if (brokerStopCallbacksRef.current !== ownedStops) return
            if (sessionEpochRef.current !== myEpoch) outcome = 'aborted'
            flushBrokerStopCallbacks(outcome)
          }
        })()
        return
      }
      const requestId = `stop:${myEpoch}:${nextStopRequestRef.current++}`

      // 0. A worklet's port message is handled on the audio-rendering thread — it won't run while that
      //    thread is suspended. Resume before flushing so a Stop hit while Paused still processes the flush
      //    and commits the final window, instead of silently dropping it.
      if (wasPaused) {
        for (const ch of Object.values(channels.current)) void ch?.ctx.resume().catch(() => {})
      }

      // Seal each open worklet, then drain only after every flush ACK.
      const speakers: Speaker[] = ['you', 'them']
      let operation!: StopDrainOperation
      const beginDrain = (): void => {
        if (
          stopDrainRef.current !== operation ||
          operation.epoch !== sessionEpochRef.current ||
          operation.phase !== 'sealing'
        )
          return
        operation.phase = 'draining'
        if (operation.ackTimer) clearTimeout(operation.ackTimer)
        operation.ackTimer = null
        commitSession({ type: 'DROP_TRACKS', epoch: myEpoch })

        // 2. Once the producer frontier is sealed, drain the finite queue/busy state. Healthy serial work can
        //    take longer than one decode window in aggregate, so bound *lack of progress*, not total elapsed
        //    time. Only a strict decrease in queue + in-flight work earns a fresh engine-specific interval.
        const outstandingWork = (): number =>
          queue.current.length +
          Number(busy.current) +
          (engineRef.current === 'cloud' ? (cloudSttPushesRef.current.get(myEpoch)?.size ?? 0) : 0)
        const noProgressFor = (): number => stopDrainNoProgressMs(engineRef.current, NATIVE_STOP_DRAIN_NO_PROGRESS_MS)
        let leastOutstanding = outstandingWork()
        let lastProgressAt = Date.now()
        let noProgressMs = noProgressFor()
        const finishTeardown = (): void => {
          // A new start() ran while we were draining — it already owns the session; do not clobber it.
          if (
            sessionEpochRef.current !== myEpoch ||
            stopDrainRef.current !== operation ||
            operation.phase !== 'draining'
          )
            return
          activeMicTrackRef.current = null
          captureHealthRef.current = null
          clearNoSpeechWarning()
          disarmNetworkRetry()
          queue.current = [] // drop anything still undispatched once the bounded drain ends
          dropDraftsAtMeetingEnd()
          pendingWhisperEmbedRef.current = null
          pendingWhisperStartedAtRef.current = undefined
          themRunRef.current = ''
          closeChannel('you')
          closeChannel('them')
          captureStateRef.current.clear(myEpoch)
          const completeStop = (finalizeIncomplete = false): void => {
            if (
              sessionEpochRef.current !== myEpoch ||
              stopDrainRef.current !== operation ||
              (operation.phase !== 'draining' && operation.phase !== 'finalizing')
            )
              return
            operation.phase = 'finished'
            cloudSttFinalizingRef.current = false
            cloudSttUnsubRef.current?.()
            cloudSttUnsubRef.current = null
            cloudSttPushesRef.current.delete(myEpoch)
            if (cloudCaptureId && cloudCaptureIdRef.current === cloudCaptureId) {
              cloudCaptureIdRef.current = null
            }
            if (ownedSession) void window.toto.setListeningState(false, startedAt).catch(() => {})
            // A speech failure ends with its meeting.
            const priorError = loadFailedRef.current ? null : sessionRef.current.error
            const error = stopBannerError(priorError, operation, finalizeIncomplete)
            commitSession({ type: 'STOP_DRAINED', epoch: myEpoch, error })
            if (sessionRef.current.phase === 'drained') {
              setState((s) => ({
                ...s,
                listening: false,
                capturing: false,
                paused: false,
                loading: false,
                error,
                captureDegraded: null,
                captureHealth: null
              }))
            }
            drainTimerRef.current = null
            stopDrainRef.current = null
            settleStopCallbacks(operation, 'drained')
            // MQA-285: keep the hot engine. Unmount still tears the worker down.
          }

          if (engineRef.current !== 'cloud') {
            completeStop()
            return
          }

          // Keep `listening` true until main has delivered and committed the provider's terminal response.
          // App starts its automatic recap only when that flag turns false, so ending it earlier would save a
          // summary without the final words that this protocol close exists to preserve.
          operation.phase = 'finalizing'
          cloudSttFinalizingRef.current = true
          void Promise.resolve()
            .then(() => window.toto.cloudSttStop(cloudCaptureId ? { captureId: cloudCaptureId } : undefined))
            .then((result) => completeStop(result.timedOut))
            .catch(() => completeStop(true))
        }
        const waitForDrain = (): void => {
          if (sessionEpochRef.current !== myEpoch || stopDrainRef.current !== operation) return
          const outstanding = outstandingWork()
          if (outstanding === 0) {
            finishTeardown()
            return
          }
          if (engineRef.current === 'whisper' && !readyNow() && loadFailedRef.current) {
            finishTeardown() // nothing will ever decode the queue: do not wait out the no-progress bound
            return
          }
          if (outstanding < leastOutstanding) {
            leastOutstanding = outstanding
            lastProgressAt = Date.now()
            noProgressMs = noProgressFor()
          } else if (Date.now() - lastProgressAt >= noProgressMs) {
            operation.drainIncomplete = true
            queue.current = []
            busy.current = false
            if (engineRef.current === 'whisper') {
              const stalledWorker = workerRef.current
              workerRef.current = null // invalidate late messages before terminating this exact generation
              setReadyNow(false)
              stalledWorker?.terminate()
            }
            finishTeardown()
            return
          }
          drainTimerRef.current = setTimeout(waitForDrain, 60)
        }
        waitForDrain()
      }

      operation = {
        epoch: myEpoch,
        requestId,
        phase: 'sealing',
        pendingAcks: new Map(
          speakers.flatMap((speaker) => {
            const channel = channels.current[speaker]
            return channel ? [[speaker, channel] as const] : []
          })
        ),
        callbacks: onDrained ? [onDrained] : [],
        ackTimer: null,
        flushIncomplete: false,
        drainIncomplete: false,
        beginDrain
      }
      stopDrainRef.current = operation

      if (operation.pendingAcks.size === 0) {
        beginDrain()
        return
      }
      operation.ackTimer = setTimeout(() => {
        if (stopDrainRef.current !== operation || operation.pendingAcks.size === 0) return
        operation.flushIncomplete = true
        // A missing ACK means the worklet never confirmed its producer frontier. Close those exact channels
        // now so capture is nevertheless bounded, then drain whatever audio did reach the renderer.
        for (const [speaker, channel] of operation.pendingAcks) closeChannel(speaker, channel)
        operation.pendingAcks.clear()
        beginDrain()
      }, STOP_FLUSH_ACK_TIMEOUT_MS)

      for (const [speaker, channel] of [...operation.pendingAcks]) {
        if (channels.current[speaker] !== channel) {
          operation.pendingAcks.delete(speaker)
          continue
        }
        try {
          channel.worklet.port.postMessage({ type: 'seal-and-flush', requestId })
        } catch {
          operation.flushIncomplete = true
          operation.pendingAcks.delete(speaker)
          closeChannel(speaker, channel)
        }
      }
      if (operation.pendingAcks.size === 0) beginDrain()
    },
    [closeChannel, disarmNetworkRetry, dropDraftsAtMeetingEnd]
  )

  useEffect(
    () =>
      window.toto.onMeetingMicCaptureRevoked((event) => {
        if (event.startedAt !== sessionStartedAtRef.current) return
        if (event.reason === 'user-stop') {
          // The admission helper has already cleaned the exact released grant/track. Normal Stop owns the
          // channel drain and provider finalization; a delayed grant-release notification must not turn that
          // completed graceful stop into a forced failure or global cloud stop.
          return
        }
        // Main has already invalidated this exact meeting reservation. Tear down renderer-owned tracks,
        // worklets, recognizers, and cloud capture synchronously before returning to the event loop.
        failAdmittedCapture(revokedCaptureMessage(event.reason, isWindows), {
          force: true,
          forceCloudStop: true,
          cloudCaptureId: cloudCaptureIdRef.current ?? undefined,
          endedBy: { reason: event.reason, startedAt: event.startedAt }
        })
      }),
    [failAdmittedCapture]
  )

  const clear = useCallback((): void => {
    setLines([])
    provisionalRef.current = null // wiping the transcript also drops any still-showing placeholder
    themRunRef.current = '' // wiping the transcript also drops any in-progress 'them' question turn
  }, [])

  const text = useCallback((): string => {
    return transcriptToText(linesRef.current)
  }, [])
  const getLines = useCallback((): TranscriptLine[] => linesRef.current, [])

  useEffect(() => {
    return () => {
      // Unmount must release hardware synchronously -- stop()'s drain is asynchronously bounded
      // and would keep running (and re-arm a new workerIdleTimer) after this instance is gone with nothing
      // left able to cancel it. So this bypasses stop() entirely and tears everything down directly.
      const ownedSession = liveNow() || stopDrainRef.current !== null
      const brokerCapture = activeBrokerSpeechRef.current?.transport === 'broker-v1'
      const cloudSession = (engineRef.current === 'cloud' || cloudSttFinalizingRef.current) && !brokerCapture
      const cloudCaptureId = cloudCaptureIdRef.current
      const startedAt = sessionStartedAtRef.current
      const brokerController = cloudSpeechControllerRef.current
      cloudSpeechControllerRef.current = null
      activeBrokerSpeechRef.current = null
      if (brokerController) {
        void brokerController.cancel()
        brokerController.dispose()
      }
      if (drainTimerRef.current) {
        clearTimeout(drainTimerRef.current)
        drainTimerRef.current = null
      }
      const activeStop = stopDrainRef.current
      if (activeStop?.ackTimer) clearTimeout(activeStop.ackTimer)
      stopDrainRef.current = null
      endOpenSession()
      clearStartToken()
      cloudSttFinalizingRef.current = false
      cloudSttPushesRef.current.clear()
      pendingWhisperEmbedRef.current = null
      pendingWhisperStartedAtRef.current = undefined
      if (ownedSession) void window.toto.setListeningState(false, startedAt).catch(() => {})
      disarmNetworkRetry()
      closeChannel('you')
      closeChannel('them')
      for (const capture of Object.values(brokerRetainedStreamsRef.current)) releaseBrokerRetainedCapture(capture)
      brokerRetainedStreamsRef.current = {}
      captureStateRef.current.clear(sessionEpochRef.current)
      cloudSttUnsubRef.current?.()
      cloudSttUnsubRef.current = null
      if (cloudCaptureIdRef.current === cloudCaptureId) cloudCaptureIdRef.current = null
      if (cloudSession) {
        void window.toto
          .cloudSttStop(cloudCaptureId ? { force: true, captureId: cloudCaptureId } : { force: true })
          .catch(() => {})
      }
      if (workerIdleTimer.current) clearTimeout(workerIdleTimer.current)
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [closeChannel, disarmNetworkRetry])

  // MQA-285: once Settings has resolved a concrete Whisper choice, prewarm it after first paint so Listen
  // finds ASR already running. No 4s delay, requestIdleCallback, or idle-unload of that hot worker.
  // Unknown must not guess: App's first render has settings=null, and guessing Whisper there used to
  // load it before a fresh profile resolved to Parakeet. Parakeet is intentionally cold until
  // capture starts: its isolated recognizer is a large native allocation, while start() already begins
  // capture before engine readiness and queues bounded worklet windows until pump() can consume them.
  //
  // MQA-270 (B7) still holds for engine gating: unknown/Parakeet/Apple must not pay for a Whisper worker
  // at boot. The idle-release half applies only to the deliberately prewarmed concrete Whisper choice.
  useEffect(() => {
    if (asrEngine !== 'whisper') return
    // CLOUD_ONLY managed profiles must not boot a local Whisper worker even for prewarm.
    if (!whisperFallbackGate(enterpriseLive).ok) return
    let cancelled = false
    let warmed = false
    const warm = async (): Promise<void> => {
      if (warmed) return
      warmed = true
      try {
        if (workerRef.current) return
        const bundled = await getAsrBundled()
        // Settings may have changed, the hook may have unmounted, or live startup may have claimed the
        // worker while the bundled-path lookup was pending. Prewarm never supersedes that newer owner.
        if (cancelled || liveNow() || workerRef.current) return
        // Prewarm carries no language: the setting is only known per-session at start(), whose init
        // message updates the (already warm) worker's language before the first audio window.
        // Quality matches the Settings request (default Best) so first Listen is not a cold Best load.
        const warmQuality = asrQuality === 'fast' ? 'fast' : 'best'
        ensureWorker().postMessage({ type: 'init', quality: warmQuality, bundled })
        loadedQualityRef.current = warmQuality
      } catch {
        /* best-effort prewarm */
      }
    }
    // After first paint, not before it: model init must not compete with the first frame.
    // Still not a 4s delay or an idle callback — two frames, then the same warm.
    const cancelPaint = afterFirstPaint(() => {
      void warm()
    })
    return () => {
      cancelled = true
      cancelPaint()
    }
  }, [ensureWorker, getAsrBundled, asrEngine, asrQuality, enterpriseLive])

  useEffect(() => {
    return window.toto.onMeetingPhaseChanged?.((snapshot) => {
      commitSession({ type: 'MAIN_PHASE_SYNC', snapshot })
    })
  }, [])

  // Mid-session spoken-language change (Settings → Audio while listening). The ref update covers every
  // engine's future reads; only a live Whisper worker needs an explicit nudge — a warm re-init whose
  // language lands before the worker's already-loaded early return (see whisper.worker.ts).
  const setLanguage = useCallback(
    async (language: string): Promise<void> => {
      if (asrLanguageRef.current === language) return
      asrLanguageRef.current = language
      cloudSttNovaLangRef.current = resolveNova3LanguageQuery(language)
      cloudSttSonioxLangRef.current = resolveSonioxLanguageConfig(language)
      // A real language change abandons any in-progress Parakeet probe/pin from the previous setting —
      // mirrors whisper-import.ts's applyInitLanguage delta-reset (and whisper.worker.ts's own
      // resetLanguageFollow, triggered below by the 'init' message reaching an unchanged-quality warm
      // worker through its delta path). Applies whether the OLD or the NEW value was 'auto': a real
      // language change either way must never inherit a stale pin.
      probePinnedRef.current = false
      pinnedLangRef.current = null
      probeWindowCountRef.current = 0
      probeSwitchRunRef.current = null
      // A live cloud session cannot switch language on its open sockets, so the running session keeps its
      // status and the banner says when the change lands (D2-2). Main's reconnect reads the updated options.
      const cloudLive = engineRef.current === 'cloud' && liveNow()
      if (cloudLive)
        void window.toto.cloudSttUpdateLang(language, null, cloudCaptureIdRef.current ?? undefined).catch(() => {})
      setState((state) => ({
        ...state,
        error: cloudLive ? (state.error ?? CLOUD_LANGUAGE_NEXT_START_MSG) : state.error,
        recognizerStatus: statusAfterLanguageChange(state.recognizerStatus, engineRef.current, language, cloudLive)
      }))
      if (engineRef.current !== 'whisper' || !workerRef.current || !liveNow()) return
      try {
        const bundled = await getAsrBundled()
        workerRef.current.postMessage({ type: 'init', quality: requestedQualityRef.current, bundled, language })
      } catch {
        /* best-effort: the next session's start() re-sends the language anyway */
      }
    },
    [getAsrBundled]
  )

  // Memoized so consumers (App.tsx passes this whole object around as a dependency) only see a new
  // identity when a real piece of it changes — start/stop/pause/resume/clear/text are already
  // useCallback-stable, so without this the returned object was a fresh literal on every render.
  return useMemo(
    () => ({ ...state, lines, start, stop, pause, resume, clear, text, getLines, setLanguage, recoverSystem: audioRecovery.recoverSystemAudio }),
    [state, lines, start, stop, pause, resume, clear, text, getLines, setLanguage, audioRecovery]
  )
}
