import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { createListenWorkerHost } from './listen-worker-host'
import { createListenDecodePump } from './listen-decode-pump'
import { createListenBrokerTransport } from './listen-broker-transport'
import { createListenStopController } from './listen-stop-controller'
import { publishSpeechProblem } from './listen-stop-drain'
import type { ListenPauseController } from './listen-pause-effects'
import type { TranscriptLine } from '@shared/ipc'

import type { EnterpriseLiveProfile } from '@shared/enterprise-live-profile'

import { cloudCaptureWorkletUrl, whisperWorkletUrl } from './cloud-capture-worklet-src'
import { isWindows } from './keys'

import { shouldUseBundledAsr } from './asr-offline'
import { withDiagnosedThemNote } from './screen-permission-copy'
import { sysRetryDelayMs } from './loopback-retry'

import type { BrokerSpeechSettingsLoaded } from '@shared/broker-speech-settings'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import { createListenFactoryRefs, type ListenFactoryRefs } from './listen-host-refs'
import {
  captureHealthForTrack,
  captureHealthIfCurrent,
  createListenCaptureState,
  micLostState,
  micRecoveredState,
  micSelectionOutcome,
  sameCaptureHealth,
  shouldShowNoSpeechWarning,
  systemAudioWanted,
  themRecoveryFailureIsNoop
} from './listen-capture-state'
import type { CaptureDegraded, CaptureHealth } from './listen-capture-state'
import { createListenAudioChannels, type ListenAudioChannel, type ListenMicCapture } from './listen-audio-channels'
export { playListenChime } from './listen-audio-channels'
import { acquireLoopback, acquireMic, createListenAudioRecovery, flushCaptureChannel } from './listen-audio-recovery'
import { rememberMicLabel } from './mic-label'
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
  MIC_LOST_MSG,
  MIC_RECOVERY_FAILED_MSG,
  THEM_LOST_MSG,
  THEM_SILENT_MSG,
  revokedCaptureMessage
} from './listen-notes'

import type { MeetingPhase } from '@shared/meeting-phase'
import type { AudioSource, ListenApi } from './listen-api-types'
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
import type { TurnTrigger } from './listen-question'
import { type RecognizerStatus } from './listen-recognizer-status'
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

const NO_SPEECH_WARNING_MS = 30_000
const THEM_WATCHDOG_MS = 20_000 // 20 s with the 'them' channel open but no window emitted → surface soft note
type Speaker = 'them' | 'you'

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
  /** Settings.cloudSttProvider — Nova-3 selection for managed cloud Listen. */
  cloudSttProvider?: string,
  /** Settings.profile.name for mic-side cloud speaker labels. */
  micProfileName?: string,
  brokerSpeech?: BrokerSpeechSettingsLoaded
): ListenApi {
  const [state, setReactState] = useState({
    phase: 'idle' as MeetingPhase,
    admitted: false,
    listening: false,
    capturing: false,
    paused: false,
    ready: false,
    loading: false,
    crashed: false,
    error: null as string | null,
    loadingPct: null as number | null,
    qualityDegraded: false,
    captureDegraded: null as CaptureDegraded | null,
    captureHealth: null as CaptureHealth | null,
    noSpeechWarning: false,
    recognizerStatus: null as RecognizerStatus | null,
    endedBy: null as { reason: string; startedAt: number } | null
  })
  const sessionRef = useRef(initialListenSession())
  const viewRef = useRef(state)
  const [lines, setLines] = useState<TranscriptLine[]>([])

  const factoryRefsRef = useRef<ListenFactoryRefs | null>(null)
  if (factoryRefsRef.current === null) factoryRefsRef.current = createListenFactoryRefs()
  const requestedQualityRef = useRef<'best' | 'fast'>('best')
  const engineRef = useRef<'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud'>('parakeet')
  const enterpriseLiveRef = useRef<EnterpriseLiveProfile | undefined>(enterpriseLive)
  enterpriseLiveRef.current = enterpriseLive
  const cloudSttProviderRef = useRef<string | undefined>(cloudSttProvider)
  cloudSttProviderRef.current = cloudSttProvider
  const brokerSpeechRef = useRef<BrokerSpeechSettingsLoaded | undefined>(brokerSpeech)
  brokerSpeechRef.current = brokerSpeech
  const micProfileNameRef = useRef<string | undefined>(micProfileName)
  micProfileNameRef.current = micProfileName
  const cloudCaptureIdRef = useRef<string | null>(null)
  const activeBrokerSpeechRef = useRef<BrokerSpeechSettingsLoaded | null>(null)
  const failAdmittedCaptureRef = useRef<
    (error: string, options?: { forceCloudStop?: boolean; cloudCaptureId?: string }) => void
  >(() => {})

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
  const channels = useRef<Partial<Record<Speaker, Channel>>>({})
  const stopFlushAckRef = useRef<((speaker: Speaker, requestId: string) => void) | null>(null)
  const sessionEpochRef = useRef(0) // incremented each start(); drain/finishTeardown bails if epoch changed
  const pauseCtlRef = useRef<ListenPauseController | null>(null)
  function commitSession(action: ListenPhaseAction): ListenSessionState {
    if (
      action.type === 'START_REQUEST' ||
      action.type === 'STOP_BEGIN' ||
      action.type === 'FAIL_CAPTURE' ||
      action.type === 'WORKER_CRASH' ||
      action.type === 'RESUME'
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
  // fires if 'them' emits nothing for THEM_WATCHDOG_MS
  const themWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // flips true on the first real 'them' window so we clear the watchdog note exactly once
  const themHeardRef = useRef(false)
  const themWindowSeenRef = useRef(false)
  const themDegradedRef = useRef<CaptureDegraded | null>(null)
  const onQRef = useRef(onQuestion)
  onQRef.current = onQuestion
  const onFallbackRef = useRef(onEngineFallback)
  onFallbackRef.current = onEngineFallback
  const micDeviceIdRef = useRef<string>('')
  micDeviceIdRef.current = micDeviceId ?? ''
  const linesRef = useRef<TranscriptLine[]>([])
  linesRef.current = lines

  const hostRef = useRef<Record<string, any>>({})
  const host = hostRef.current
  Object.assign(host, factoryRefsRef.current, {
    state,
    setReactState,
    sessionRef,
    viewRef,
    lines,
    setLines,
    requestedQualityRef,
    engineRef,
    enterpriseLiveRef,
    cloudSttProviderRef,
    brokerSpeechRef,
    micProfileNameRef,
    cloudCaptureIdRef,
    activeBrokerSpeechRef,
    failAdmittedCaptureRef,
    asrBundledRef,
    getAsrBundled,
    channels,
    stopFlushAckRef,
    sessionEpochRef,
    commitSession,
    setState,
    notifyMeetingPhase,
    setReadyNow,
    readyNow,
    liveNow,
    stoppingNow,
    pausedNow,
    crashedNow,
    clearStartToken,
    endOpenSession,
    captureStateRef,
    captureStateFailureRef,
    activeMicTrackRef,
    micAcquisitionAbortRef,
    captureHealthRef,
    micSpeechAdmittedRef,
    noSpeechTimerRef,
    sessionStartedAtRef,
    captureSessionIsOpen,
    captureAdmissionIsOpen,
    publishCaptureState,
    updateCaptureTrack,
    updateCaptureEngine,
    publishCaptureHealth,
    clearNoSpeechWarning,
    markMicSpeechAdmitted,
    armNoSpeechWarning,
    themWatchdogRef,
    themHeardRef,
    themWindowSeenRef,
    themDegradedRef,
    onQRef,
    onFallbackRef,
    micDeviceIdRef,
    linesRef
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
  const { pushAudio } = parts.decode
  const { disarmNetworkRetry, installPrewarm, setLanguage } = parts.worker
  const { onFlushAck, failAdmittedCapture, pause, pauseCtl, resume, stop, unmountTeardown } = parts.stop
  const { stopWaiting, endStopWait } = parts.stop
  const starting = useCallback((): boolean => sessionRef.current.startToken !== null, [])
  pauseCtlRef.current = pauseCtl
  const { clear, text, getLines } = parts.pipeline
  const { runListenStart } = parts.broker
  Object.assign(host, parts.pipeline, parts.decode, parts.worker, parts.stop, parts.broker)
  stopFlushAckRef.current = onFlushAck
  const start = useCallback(
    async (
      source: AudioSource,
      quality: 'best' | 'fast' = 'best',
      engine: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud' = 'parakeet',
      language: string = 'auto',
      startedAt?: number,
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
            // The worklet still holds speech from before the device went away: collect it, then close.
            const close = (): void => audioChannels.close(speaker, channel)
            const flushing = flushCaptureChannel(channel)
            const closed = flushing
              ? flushing.then(() => (stoppingNow() ? undefined : close()))
              : Promise.resolve(close())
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
                await closed
                await channel.micCapture?.release?.()
                if (captureAdmissionIsOpen(channel.admissionEpoch)) await recoverMicRef.current?.()
              })()
            } else {
              themDegradedRef.current = { side: 'them', note: THEM_LOST_MSG, permission: false }
              setState((current) => ({ ...current, error: THEM_LOST_MSG, captureDegraded: themDegradedRef.current }))
              void closed.then(() => recoverSystemAudioRef.current?.())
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
          await flushCaptureChannel(channel)
          if (stoppingNow()) return false // Stop seals and closes this channel itself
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

  useEffect(
    () => () => {
      unmountTeardown()
    },
    [closeChannel, disarmNetworkRetry, unmountTeardown]
  )

  useEffect(
    () => installPrewarm(asrEngine, asrQuality, enterpriseLive),
    [installPrewarm, asrEngine, asrQuality, enterpriseLive]
  )

  useEffect(() => {
    return window.toto.onMeetingPhaseChanged?.((snapshot) => {
      commitSession({ type: 'MAIN_PHASE_SYNC', snapshot })
    })
  }, [])

  // Review shows why a meeting has no words. A failed model counts even once its banner is cleared.
  useEffect(() => {
    publishSpeechProblem(state.error, host.loadFailedRef?.current === true)
  }, [state.error, state.listening, host])

  // At start-up: a choice made before names were saved gets its name here.
  useEffect(() => void rememberMicLabel(), [])

  // Memoized so consumers (App.tsx passes this whole object around as a dependency) only see a new
  // identity when a real piece of it changes — start/stop/pause/resume/clear/text are already
  // useCallback-stable, so without this the returned object was a fresh literal on every render.
  return useMemo(
    () => ({
      ...state,
      lines,
      start,
      starting,
      stop,
      stopWaiting,
      endStopWait,
      pause,
      resume,
      clear,
      text,
      getLines,
      setLanguage,
      recoverSystem: audioRecovery.recoverSystemAudio
    }),
    [
      state,
      lines,
      start,
      starting,
      stop,
      stopWaiting,
      endStopWait,
      pause,
      resume,
      clear,
      text,
      getLines,
      setLanguage,
      audioRecovery
    ]
  )
}
