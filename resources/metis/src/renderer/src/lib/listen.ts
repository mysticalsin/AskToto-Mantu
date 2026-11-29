import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { createListenWorkerHost } from './listen-worker-host'
import { createListenDecodePump } from './listen-decode-pump'
import { createListenBrokerTransport } from './listen-broker-transport'
import { createListenStopController } from './listen-stop-controller'
import type { ListenPauseController } from './listen-pause-effects'
import type { TranscriptLine } from '@shared/ipc'

import type { EnterpriseLiveProfile } from '@shared/enterprise-live-profile'

import {
  resolveNova3LanguageQuery,
  resolveSonioxLanguageConfig,
  type Nova3LanguageQuery,
  type SonioxLanguageConfig
} from '@shared/cloud-stt-language'

import { cloudCaptureWorkletUrl, whisperWorkletUrl } from './cloud-capture-worklet-src'
import { isWindows } from './keys'

import { shouldUseBundledAsr } from './asr-offline'
import { withDiagnosedThemNote } from './screen-permission-copy'
import { sysRetryDelayMs } from './loopback-retry'
import type { CloudSpeechController } from './cloud-speech-controller'

import type { BrokerSpeechSettingsLoaded } from '@shared/broker-speech-settings'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import {
  captureHealthForTrack,
  captureHealthIfCurrent,
  createListenCaptureState,
  micLostState,
  micRecoveredState,
  micSelectionOutcome,
  sameCaptureHealth,
  speakerEmbedResultIsStale,
  shouldShowNoSpeechWarning,
  systemAudioWanted,
  themRecoveryFailureIsNoop
} from './listen-capture-state'
import type { CaptureDegraded, CaptureHealth, CaptureSelectionOutcome } from './listen-capture-state'
import type { StopDrainCallback, StopDrainOperation } from './listen-stop-drain'
import {
  createListenAudioChannels,
  playListenChime,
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
  advanceLanguageProbe,
  probeMinWords,
  probeResultIsStale,
  shouldProbeLanguageWindow
} from './listen-language-probe'
import {
  MIC_LOST_MSG,
  MIC_RECOVERY_FAILED_MSG,
  THEM_LOST_MSG,
  THEM_SILENT_MSG,
  looksLikeNetworkError,
  noteAfterDecodedWindow,
  revokedCaptureMessage
} from './listen-notes'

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
import { feedEmptyIsEcho, trimQueue } from './listen-queue-policy'
import type { TurnTrigger } from './listen-question'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
export {
  advanceLanguageProbe,
  probeMinWords,
  probeResultIsStale,
  shouldProbeLanguageWindow
} from './listen-language-probe'
export { looksLikeNetworkError, noteAfterDecodedWindow } from './listen-notes'
export { feedEmptyIsEcho, trimQueue } from './listen-queue-policy'
export { isQuestion } from './listen-question'
export { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'

const SR = 16000
const NO_SPEECH_WARNING_MS = 30_000
const WINDOW_SEC = 6
const THEM_WATCHDOG_MS = 20_000 // 20 s with the 'them' channel open but no window emitted → surface soft note
type Speaker = 'them' | 'you'
type LiveAudioWindow = { audio: Float32Array; speaker: Speaker; partial?: boolean; startedAt?: number }

type Channel = ListenAudioChannel
type MicCapture = ListenMicCapture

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
    ready: false, loading: false, crashed: false, error: null as string | null, loadingPct: null as number | null,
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
  const pauseCtlRef = useRef<ListenPauseController | null>(null)
  function commitSession(action: ListenPhaseAction): ListenSessionState {
    if (
      action.type === 'START_REQUEST' || action.type === 'STOP_BEGIN' || action.type === 'FAIL_CAPTURE' ||
      action.type === 'WORKER_CRASH' || action.type === 'RESUME'
    )
      pauseCtlRef.current?.clearHold()
    const previous = sessionRef.current
    const next = listenPhaseReducer(previous, action)
    sessionRef.current = next
    if (next.epoch !== previous.epoch) sessionEpochRef.current = next.epoch
    viewRef.current = projectListenView(viewRef.current, next)
    setReactState(viewRef.current)
    const mainCapturing = action.type === 'MAIN_PHASE_SYNC' && action.snapshot.phase === 'capturing'
    pauseCtlRef.current?.afterCommit(previous.phase, next.phase, mainCapturing)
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
  function notifyMeetingPhase(action: 'pause' | 'resume' | 'stopping'): Promise<boolean> {
    const startedAt = sessionStartedAtRef.current
    const stamp = typeof startedAt === 'number' && startedAt > 0 ? startedAt : null
    return Promise.resolve(window.toto.transitionMeetingPhase?.({ action, startedAt: stamp })).then(
      (accepted) => accepted === true,
      () => false
    )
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
  // fires if 'them' emits nothing for THEM_WATCHDOG_MS
  const themWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // flips true on the first real 'them' window so we clear the watchdog note exactly once
  const themHeardRef = useRef(false)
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

  const hostRef = useRef<Record<string, any>>({})
  const host = hostRef.current
  Object.assign(host, {
    state, setReactState, sessionRef, viewRef, lines, setLines, workerRef, loadedQualityRef,
    requestedQualityRef, asrLanguageRef, cloudSttNovaLangRef, cloudSttSonioxLangRef, engineRef,
    enterpriseLiveRef, cloudSttProviderRef, brokerSpeechRef, micProfileNameRef, cloudSttUnsubRef,
    cloudCaptureIdRef, cloudSttPushesRef, cloudSttFinalizingRef, activeBrokerSpeechRef,
    brokerConsentRef, brokerRetainedStreamsRef, brokerPausedCompleteRef, brokerPausePromiseRef,
    brokerResumeAfterPauseRef, cloudSpeechControllerRef, cloudSegmentLinesRef,
    brokerStopCallbacksRef, failAdmittedCaptureRef, startBrokerSessionRef, resumeBrokerSessionRef,
    captureMonotonicStartRef, asrBundledRef, getAsrBundled, workerIdleTimer, channels,
    drainTimerRef, stopDrainRef, stopFlushAckRef, nextStopRequestRef, sessionEpochRef,
    commitSession, setState, notifyMeetingPhase, setReadyNow, readyNow, liveNow, stoppingNow,
    pausedNow, crashedNow, clearStartToken, endOpenSession, captureStateRef, captureStateFailureRef,
    activeMicTrackRef, micAcquisitionAbortRef, captureHealthRef, micSpeechAdmittedRef,
    noSpeechTimerRef, sessionStartedAtRef, queue, busy, loadFailedRef, decodeNoteRef,
    captureSessionIsOpen, captureAdmissionIsOpen, publishCaptureState, updateCaptureTrack,
    updateCaptureEngine, publishCaptureHealth, clearNoSpeechWarning, markMicSpeechAdmitted,
    armNoSpeechWarning, parakeetFailures, parakeetEmptyRunRef, themWatchdogRef, themHeardRef,
    themWindowSeenRef, themDegradedRef, onQRef, onFallbackRef, micDeviceIdRef, linesRef,
    provisionalRef, pendingWhisperEmbedRef, pendingWhisperEpochRef, pendingWhisperStartedAtRef,
    lastThemEmbedRef, themRunRef, repeatRunRef, probePinnedRef, pinnedLangRef, probeWindowCountRef,
    probeSwitchRunRef
  })
  const partsRef = useRef<any>(null)
  if (partsRef.current === null) {
    const getHost = (): Record<string, any> => hostRef.current
    partsRef.current = {
      pipeline: createListenTranscriptPipeline(getHost),
      decode: createListenDecodePump(getHost),
      worker: createListenWorkerHost(getHost),
      stop: createListenStopController(getHost),
      broker: createListenBrokerTransport(getHost)
    }
  }
  const parts = partsRef.current
  parts.pipeline.syncVocabulary(corrections, entityNames)
  const {
    pushAudio, pump, probeLanguageWindow, fallBackToWhisper, parakeetStalled, openAdmittedCapture
  } = parts.decode
  const {
    ensureWorker, armNetworkRetry, disarmNetworkRetry, installPrewarm, setLanguage, bootSessionEngines
  } = parts.worker
  const { onFlushAck, failAdmittedCapture, pause, pauseCtl, resume, stop, unmountTeardown } = parts.stop
  pauseCtlRef.current = pauseCtl
  const { clear, text, getLines, commitLine } = parts.pipeline
  const {
    beginProvisional, clearProvisional, attachSpeakerName, dropCommittedLine, dropProvisionalSpeaker
  } = parts.pipeline
  const { runListenStart, releaseMeetingAdmission, flushBrokerStopCallbacks, onDevice } = parts.broker
  Object.assign(host, {
    pushAudio, pump, probeLanguageWindow, fallBackToWhisper, parakeetStalled, openAdmittedCapture,
    ensureWorker, armNetworkRetry, disarmNetworkRetry, installPrewarm, setLanguage,
    bootSessionEngines, onFlushAck, failAdmittedCapture, pause, resume, stop, unmountTeardown,
    clear, text, getLines, commitLine, beginProvisional, clearProvisional, attachSpeakerName,
    dropCommittedLine, dropProvisionalSpeaker, runListenStart, releaseMeetingAdmission,
    flushBrokerStopCallbacks, onDevice
  })
  stopFlushAckRef.current = onFlushAck
  const start = useCallback(
    async (
      source: AudioSource,
      quality: 'best' | 'fast' = 'best',
      engine: 'whisper' | 'parakeet' | 'apple' | 'cloud' = 'parakeet',
      language: string = 'auto', startedAt?: number,
      cloudConsent?: CloudSpeechConsentAcknowledgement
    ): Promise<void> => runListenStart(source, quality, engine, language, startedAt, cloudConsent),
    [runListenStart]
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
          isPaused: () => pausedNow() || (pauseCtlRef.current?.hold() ?? false),
          isBrokerCapture: () => activeBrokerSpeechRef.current?.transport === 'broker-v1',
          usesCloudFrames: () =>
            engineRef.current === 'cloud' && activeBrokerSpeechRef.current?.transport !== 'broker-v1',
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
  host.wantsSystemRef = wantsSystemRef
  host.wantsMicRef = wantsMicRef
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

  const closeChannel = useCallback(
    (sp: Speaker, expected?: Channel, options: { retainStream?: boolean; retainCaptureState?: boolean } = {}): void =>
      audioChannels.close(sp, expected, options),
    [audioChannels]
  )
  Object.assign(host, { closeChannel, openChannel, audioChannels, audioRecovery })

  failAdmittedCaptureRef.current = failAdmittedCapture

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

  useEffect(() => () => {
    unmountTeardown()
  }, [closeChannel, disarmNetworkRetry, unmountTeardown])

  useEffect(
    () => installPrewarm(asrEngine, asrQuality, enterpriseLive),
    [installPrewarm, asrEngine, asrQuality, enterpriseLive]
  )

  useEffect(() => {
    return window.toto.onMeetingPhaseChanged?.((snapshot) => {
      commitSession({ type: 'MAIN_PHASE_SYNC', snapshot })
    })
  }, [])

  // Memoized so consumers (App.tsx passes this whole object around as a dependency) only see a new
  // identity when a real piece of it changes — start/stop/pause/resume/clear/text are already
  // useCallback-stable, so without this the returned object was a fresh literal on every render.
  return useMemo(
    () => ({
      ...state, lines, start, stop, pause, resume, clear, text, getLines, setLanguage,
      recoverSystem: audioRecovery.recoverSystemAudio
    }),
    [state, lines, start, stop, pause, resume, clear, text, getLines, setLanguage, audioRecovery]
  )
}
