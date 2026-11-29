// Factory split out of useListen. Calls read the live host so async work sees the current session.
import { effectiveCloudSttProvider } from '@shared/cloud-stt-provider'
import { resolveNova3LanguageQuery, resolveSonioxLanguageConfig } from '@shared/cloud-stt-language'
import type { Track } from '@shared/contracts/speech'
import {
  cloudSpeechTranscriptSegment,
  cloudSpeechListenOwnerCallbacks,
  cloudSpeechConsentMatches,
  startCloudSpeechSession,
  type CloudSpeechConsentAcknowledgement
} from './cloud-speech-listen'
import {
  audioSourceForTracks,
  listenSpeechEngine,
  type CaptureDegraded,
  type CaptureHealth
} from './listen-capture-state'
import type { StopDrainOutcome } from './listen-stop-drain'
import {
  releaseBrokerRetainedCapture,
  type BrokerRetainedCapture,
  type ListenAudioChannel,
  type ListenMicCapture
} from './listen-audio-channels'
import { acquireMic } from './listen-audio-recovery'
import { admissionDeniedMessage } from './listen-notes'
import { isCloudTrackNote, withoutCloudTrackNotes } from './listen-cloud-track'
import { gateStartEngine, loadParakeet } from './listen-engine-fallback'
import { createOnDeviceSwitch } from './listen-on-device-switch'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import type { MeetingPhase } from '@shared/meeting-phase'
import type { AudioSource, BrokerStartInput } from './listen-api-types'
import { clearCloudHold, dropHeldCloudAudio } from './listen-queue-policy'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
type Speaker = 'them' | 'you'
type MicCapture = ListenMicCapture
export function createListenBrokerTransport(getHost: () => Record<string, any>) {
  const sessionRef = getHost().sessionRef
  const workerRef = getHost().workerRef
  const loadedQualityRef = getHost().loadedQualityRef
  const requestedQualityRef = getHost().requestedQualityRef
  const asrLanguageRef = getHost().asrLanguageRef as { current: string }
  const cloudSttNovaLangRef = getHost().cloudSttNovaLangRef
  const cloudSttSonioxLangRef = getHost().cloudSttSonioxLangRef
  const engineRef = getHost().engineRef as { current: 'whisper' | 'parakeet' | 'apple' | 'cloud' }
  const enterpriseLiveRef = getHost().enterpriseLiveRef
  const cloudSttProviderRef = getHost().cloudSttProviderRef
  const brokerSpeechRef = getHost().brokerSpeechRef
  const cloudSttUnsubRef = getHost().cloudSttUnsubRef
  const cloudCaptureIdRef = getHost().cloudCaptureIdRef
  const cloudSttPushesRef = getHost().cloudSttPushesRef
  const cloudSttFinalizingRef = getHost().cloudSttFinalizingRef
  const activeBrokerSpeechRef = getHost().activeBrokerSpeechRef
  const brokerConsentRef = getHost().brokerConsentRef
  const brokerRetainedStreamsRef = getHost().brokerRetainedStreamsRef as
    { current: Partial<Record<string, BrokerRetainedCapture>> }
  const brokerPausedCompleteRef = getHost().brokerPausedCompleteRef
  const cloudSpeechControllerRef = getHost().cloudSpeechControllerRef
  const cloudSegmentLinesRef = getHost().cloudSegmentLinesRef
  const brokerStopCallbacksRef = getHost().brokerStopCallbacksRef
  const startBrokerSessionRef = getHost().startBrokerSessionRef as
    { current: ((input: BrokerStartInput) => Promise<boolean>) | null }
  const resumeBrokerSessionRef = getHost().resumeBrokerSessionRef
  const captureMonotonicStartRef = getHost().captureMonotonicStartRef
  const workerIdleTimer = getHost().workerIdleTimer
  const channels = getHost().channels as { current: Partial<Record<string, ListenAudioChannel>> }
  const drainTimerRef = getHost().drainTimerRef
  const stopDrainRef = getHost().stopDrainRef
  const sessionEpochRef = getHost().sessionEpochRef
  const commitSession = (...args: any[]): any => getHost().commitSession(...args)
  type ListenView = {
    phase: MeetingPhase
    admitted: boolean
    listening: boolean
    capturing: boolean
    paused: boolean
    ready: boolean
    loading: boolean
    error: string | null
    loadingPct: number | null
    qualityDegraded: boolean
    captureDegraded: CaptureDegraded | null
    captureHealth: CaptureHealth | null
    noSpeechWarning: boolean
    recognizerStatus: RecognizerStatus | null
    endedBy: { reason: string; startedAt: number } | null
  }
  const setState = (value: ListenView | ((previous: ListenView) => ListenView)): void => {
    getHost().setState(value)
  }
  const notifyMeetingPhase = (...args: any[]): any => getHost().notifyMeetingPhase(...args)
  const setReadyNow = (...args: any[]): any => getHost().setReadyNow(...args)
  const clearStartToken = (...args: any[]): any => getHost().clearStartToken(...args)
  const endOpenSession = (...args: any[]): any => getHost().endOpenSession(...args)
  const captureStateRef = getHost().captureStateRef
  const captureStateFailureRef = getHost().captureStateFailureRef as { current: ((epoch: number) => void) | null }
  const activeMicTrackRef = getHost().activeMicTrackRef
  const micAcquisitionAbortRef = getHost().micAcquisitionAbortRef
  const captureHealthRef = getHost().captureHealthRef
  const micSpeechAdmittedRef = getHost().micSpeechAdmittedRef
  const sessionStartedAtRef = getHost().sessionStartedAtRef
  const queue = getHost().queue
  const busy = getHost().busy
  const loadFailedRef = getHost().loadFailedRef
  const captureSessionIsOpen = (...args: any[]): any => getHost().captureSessionIsOpen(...args)
  const captureAdmissionIsOpen = (...args: any[]): any => getHost().captureAdmissionIsOpen(...args)
  const updateCaptureEngine = (...args: any[]): any => getHost().updateCaptureEngine(...args)
  const clearNoSpeechWarning = (...args: any[]): any => getHost().clearNoSpeechWarning(...args)
  const parakeetFailures = getHost().parakeetFailures
  const parakeetEmptyRunRef = getHost().parakeetEmptyRunRef
  const themDegradedRef = getHost().themDegradedRef
  const onFallbackRef = getHost().onFallbackRef
  const micDeviceIdRef = getHost().micDeviceIdRef
  const provisionalRef = getHost().provisionalRef as { current: { t: number; speaker: Speaker } | null }
  const pendingWhisperEmbedRef = getHost().pendingWhisperEmbedRef
  const pendingWhisperStartedAtRef = getHost().pendingWhisperStartedAtRef
  const themRunRef = getHost().themRunRef
  const repeatRunRef = getHost().repeatRunRef
  const probePinnedRef = getHost().probePinnedRef
  const pinnedLangRef = getHost().pinnedLangRef
  const probeWindowCountRef = getHost().probeWindowCountRef
  const probeSwitchRunRef = getHost().probeSwitchRunRef
  const openChannel = (...args: any[]): any => getHost().openChannel(...args)
  const closeChannel = (...args: any[]): any => getHost().closeChannel(...args)
  const audioRecovery = new Proxy({} as Record<string, any>, {
    get(_target, prop) {
      const real = getHost().audioRecovery
      const value = real?.[prop]
      return typeof value === 'function' ? value.bind(real) : value
    }
  })
  const wantsSystemRef = {
    get current(): boolean { return getHost().wantsSystemRef.current },
    set current(value: boolean) { getHost().wantsSystemRef.current = value }
  }
  const wantsMicRef = {
    get current(): boolean { return getHost().wantsMicRef.current },
    set current(value: boolean) { getHost().wantsMicRef.current = value }
  }
  const commitLine = (...args: any[]): any => getHost().commitLine(...args)
  const clear = (...args: any[]): any => getHost().clear(...args)
  const text = (...args: any[]): any => getHost().text(...args)
  const pump = (...args: any[]): any => getHost().pump(...args)
  const openAdmittedCapture = (...args: any[]): any => getHost().openAdmittedCapture(...args)
  const disarmNetworkRetry = (...args: any[]): any => getHost().disarmNetworkRetry(...args)
  const bootSessionEngines = (...args: any[]): any => getHost().bootSessionEngines(...args)
  const failAdmittedCapture = (...args: any[]): any => getHost().failAdmittedCapture(...args)
  const resume = (...args: any[]): any => getHost().resume(...args)
  const releaseMeetingAdmission = (startedAt: number | undefined): void => {
    void window.toto.setListeningState(false, startedAt).catch(() => {})
  }
  const flushBrokerStopCallbacks = (outcome: StopDrainOutcome): void => {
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

  const runListenStart = async (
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
        clearCloudHold(themDegradedRef) // fresh session → no carried-over 'them' degradation cause
        activeMicTrackRef.current = null
        captureHealthRef.current = null
        micSpeechAdmittedRef.current = false
        clearNoSpeechWarning()
        // Both input paths and recovery must wait for Main's exact reservation. A live local
        // epoch alone is not permission to arm loopback, acquire media, or start speech transport.
        const meetingAdmitted = await window.toto.setListeningState(true, startedAt).catch(() => false)
        if (!captureSessionIsOpen(myEpoch)) {
          // Check ownership before handling denial: a late reply must not fail a successor.
          releaseMeetingAdmission(startedAt)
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
        void bootSessionEngines(quality, engine, language, startedAt, cloudProvider, myEpoch, cloudCaptureId)

        await openAdmittedCapture(source, cloudConsent, myEpoch, cloudCaptureId, micP)
      } finally {
        // Every exit path (the several early `return`s above, a thrown error, or the normal fall-through)
        // clears the guard so a later, legitimate start() is never permanently blocked.
        if (sessionRef.current.startToken === startOwner) clearStartToken(startOwner)
      }
    }
  // Cloud speech failed and the on-device backup may take over (LS-2): listen-on-device-switch decides, these are the
  // effects.
  const onDevice = createOnDeviceSwitch({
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
          dropHeldCloudAudio(queue.current, themDegradedRef)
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
      })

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
  getHost().onDevice = onDevice
  return {
    runListenStart,
    releaseMeetingAdmission,
    flushBrokerStopCallbacks,
    onDevice
  }
}

