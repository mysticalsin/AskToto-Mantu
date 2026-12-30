// Factory split out of useListen. Calls read the live host so async work sees the current session.
import type { CloudSpeechController } from './cloud-speech-controller'
import type { CaptureDegraded, CaptureHealth } from './listen-capture-state'
import {
  carryMissingNotice,
  FINISHING_MSG,
  missingSpeechMessage,
  settleStopCallbacks,
  stopBannerError,
  stopDrainNoProgressMs,
  type StopDrainCallback,
  type StopDrainOperation,
  type StopDrainOutcome,
  type StopEnd
} from './listen-stop-drain'
import {
  releaseBrokerRetainedCapture,
  type BrokerRetainedCapture,
  type ListenAudioChannel,
  type ListenSpeaker
} from './listen-audio-channels'
import { pausedMicNeedsRecovery } from './listen-audio-recovery'
import type { MeetingPhase } from '@shared/meeting-phase'
import type { RecognizerStatus } from './listen-recognizer-status'
import { unheldLength } from './listen-queue-policy'
import {
  admittedOverflowCount,
  BEHIND_MSG,
  FULL_MSG,
  missingSpeechSamples,
  MODEL_FALLBACK_NOTE,
  releaseAdmittedQueue
} from './listen-admitted-queue'
import { parakeetWarming } from './listen-parakeet-window'
import { loadModelForStop } from './listen-stop-model-load'
import {
  beginListenPauseEffects,
  createListenPauseController,
  resumeListenChannels,
  type ListenPauseController
} from './listen-pause-effects'
const STOP_FLUSH_ACK_TIMEOUT_MS = 4000
// A slow first load is waited for. This only keeps Stop finite when a load never settles.
const STOP_MODEL_LOAD_LIMIT_MS = 600_000
type Speaker = 'them' | 'you'
export function createListenStopController(getHost: () => Record<string, any>) {
  const sessionRef = getHost().sessionRef
  const workerRef = getHost().workerRef
  const engineRef = getHost().engineRef as { current: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'cloud' }
  const cloudSttUnsubRef = getHost().cloudSttUnsubRef
  const cloudCaptureIdRef = getHost().cloudCaptureIdRef
  const cloudSttPushesRef = getHost().cloudSttPushesRef
  const cloudSttFinalizingRef = getHost().cloudSttFinalizingRef
  const activeBrokerSpeechRef = getHost().activeBrokerSpeechRef
  const brokerRetainedStreamsRef = getHost().brokerRetainedStreamsRef as {
    current: Partial<Record<string, BrokerRetainedCapture>>
  }
  const brokerPausedCompleteRef = getHost().brokerPausedCompleteRef
  const brokerPausePromiseRef = getHost().brokerPausePromiseRef
  const brokerResumeAfterPauseRef = getHost().brokerResumeAfterPauseRef
  const cloudSpeechControllerRef = getHost().cloudSpeechControllerRef
  const brokerStopCallbacksRef = getHost().brokerStopCallbacksRef
  const resumeBrokerSessionRef = getHost().resumeBrokerSessionRef
  const workerIdleTimer = getHost().workerIdleTimer
  const channels = getHost().channels as { current: Partial<Record<string, ListenAudioChannel>> }
  const drainTimerRef = getHost().drainTimerRef
  const stopDrainRef = getHost().stopDrainRef
  const nextStopRequestRef = getHost().nextStopRequestRef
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
  const readyNow = (...args: any[]): any => getHost().readyNow(...args)
  const liveNow = (...args: any[]): any => getHost().liveNow(...args)
  const stoppingNow = (...args: any[]): any => getHost().stoppingNow(...args)
  const pausedNow = (...args: any[]): any => getHost().pausedNow(...args)
  const crashedNow = (...args: any[]): any => getHost().crashedNow(...args)
  const clearStartToken = (...args: any[]): any => getHost().clearStartToken(...args)
  const endOpenSession = (...args: any[]): any => getHost().endOpenSession(...args)
  const captureStateRef = getHost().captureStateRef
  const activeMicTrackRef = getHost().activeMicTrackRef
  const micAcquisitionAbortRef = getHost().micAcquisitionAbortRef
  const captureHealthRef = getHost().captureHealthRef
  const sessionStartedAtRef = getHost().sessionStartedAtRef
  const queue = getHost().queue
  const busy = getHost().busy
  const loadFailedRef = getHost().loadFailedRef
  const captureSessionIsOpen = (...args: any[]): any => getHost().captureSessionIsOpen(...args)
  const captureAdmissionIsOpen = (...args: any[]): any => getHost().captureAdmissionIsOpen(...args)
  const clearNoSpeechWarning = (...args: any[]): any => getHost().clearNoSpeechWarning(...args)
  const armNoSpeechWarning = (...args: any[]): any => getHost().armNoSpeechWarning(...args)
  const themWatchdogRef = getHost().themWatchdogRef
  const pendingWhisperEmbedRef = getHost().pendingWhisperEmbedRef
  const pendingWhisperStartedAtRef = getHost().pendingWhisperStartedAtRef
  const themRunRef = getHost().themRunRef
  const closeChannel = (...args: any[]): any => getHost().closeChannel(...args)
  const audioChannels = new Proxy({} as Record<string, any>, {
    get(_target, prop) {
      const real = getHost().audioChannels
      const value = real?.[prop]
      return typeof value === 'function' ? value.bind(real) : value
    }
  })
  const clearProvisional = (...args: any[]): any => getHost().clearProvisional(...args)
  const disarmNetworkRetry = (...args: any[]): any => getHost().disarmNetworkRetry(...args)
  const releaseMeetingAdmission = (...args: any[]): any => getHost().releaseMeetingAdmission(...args)
  const flushBrokerStopCallbacks = (...args: any[]): any => getHost().flushBrokerStopCallbacks(...args)
  const onFlushAck = (speaker: Speaker, requestId: string): void => {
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

  /**
   * End a session that was admitted by main but then fails before a usable decoder is ready.
   * This deliberately does not use stop(): normal Stop seals worklets, drains queued audio, and lets
   * cloud speech deliver its terminal result. A failed start has no valid decoder to drain into, so it
   * must instead release every capture handle immediately and send the same start identity back to main.
   */
  const failAdmittedCapture = (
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
    // Read before the queue is emptied: audio that never became text is reported, not dropped quietly.
    const missing = missingSpeechMessage(missingSpeechSamples(queue, queue.current, busy.current))
    if (missing) error = `${error} ${missing}`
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
    releaseAdmittedQueue(queue)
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
    releaseMeetingAdmission(startedAt)
    commitSession({ type: 'FAIL_CAPTURE', epoch: sessionEpochRef.current, error })
  }

  // Pause waits until main accepts. Effects then suspend local capture or finish broker speech.
  const pauseCtl: ListenPauseController = createListenPauseController(() => ({
    phase: () => sessionRef.current.phase,
    admitted: () => sessionRef.current.admitted,
    live: liveNow,
    paused: pausedNow,
    stopping: stoppingNow,
    epoch: () => sessionEpochRef.current,
    askPause: () => notifyMeetingPhase('pause'),
    commitPause: (epoch) => commitSession({ type: 'PAUSE', epoch }).phase,
    resumeOpenChannels: () => {
      resumeListenChannels(channels.current)
    },
    beginEffects: (epoch) =>
      beginListenPauseEffects({
        epoch,
        broker: activeBrokerSpeechRef.current?.transport === 'broker-v1',
        channels: () => channels.current,
        queueEmpty: () => queue.current.length === 0 && admittedOverflowCount(queue) === 0,
        busy: () => busy.current,
        paused: pausedNow,
        stillThisEpoch: (value) => sessionEpochRef.current === value,
        admissionOpen: captureAdmissionIsOpen,
        controller: () => cloudSpeechControllerRef.current,
        markFinalizing: (active) => {
          cloudSttFinalizingRef.current = active
        },
        markBrokerComplete: (done) => {
          brokerPausedCompleteRef.current = done
        },
        retain: (speaker, stream, micCapture) => {
          brokerRetainedStreamsRef.current[speaker] = { stream, micCapture }
        },
        closeChannel: (speaker, channel, options) => closeChannel(speaker, channel, options),
        releaseController: (controller) => {
          if (controller) controller.dispose()
          if (cloudSpeechControllerRef.current === controller) cloudSpeechControllerRef.current = null
          cloudCaptureIdRef.current = null
        },
        fail: (message) => failAdmittedCapture(message),
        setReady: setReadyNow,
        dropTracks: (value) => commitSession({ type: 'DROP_TRACKS', epoch: value }),
        setLoadingFalse: () => setState((current) => ({ ...current, loading: false })),
        armBrokerPause: (operation) => {
          brokerPausePromiseRef.current = operation
        },
        finishBrokerPause: (operation) => {
          if (brokerPausePromiseRef.current === operation) brokerPausePromiseRef.current = null
          if (!brokerResumeAfterPauseRef.current) return
          brokerResumeAfterPauseRef.current = false
          if (liveNow() && pausedNow() && brokerPausedCompleteRef.current && !stoppingNow())
            void resumeBrokerSessionRef.current?.()
        },
        clearWarning: clearNoSpeechWarning,
        clearWatchdog: () => {
          if (!themWatchdogRef.current) return
          clearTimeout(themWatchdogRef.current)
          themWatchdogRef.current = null
        }
      })
  }))
  const pause = (): void => {
    pauseCtl.pause()
  }

  const resume = (): void => {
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
    // Read these live. useListen assigns them after this controller is constructed.
    const you = channels.current.you
    const wantsMic = Boolean(getHost().wantsMicRef?.current)
    const recoverYou = wantsMic && pausedMicNeedsRecovery(you ? you.stream.getAudioTracks() : null)
    if (recoverYou) void getHost().audioRecovery?.recoverMic?.()
    const resumable: Partial<Record<ListenSpeaker, ListenAudioChannel>> = {}
    if (you && !recoverYou) resumable.you = you
    if (channels.current.them) resumable.them = channels.current.them
    resumeListenChannels(resumable)
    // Re-arm the 'them' watchdog (paused above) so a still-silent 'them' channel gets a fresh
    // THEM_WATCHDOG_MS window post-resume instead of staying permanently disarmed. No-op if 'them' isn't
    // open, or if it already emitted audio before the pause (the channel manager checks its first-window state).
    if (channels.current.them) audioChannels.armThemWatchdog()
    if (captureHealthRef.current?.trackState === 'connected') armNoSpeechWarning(sessionEpochRef.current)
  }

  /** A Disregard or an objection that arrives while a Stop is already draining. */
  const endAs = (operation: StopDrainOperation, end: StopEnd): void => {
    if (operation.end !== 'discard') operation.end = end
    if (end === 'discard') operation.giveUp = true
    setState((s) => (s.error === FINISHING_MSG ? { ...s, error: null } : s))
  }

  const stop = (onDrained?: StopDrainCallback, end?: StopEnd | false): void => {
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
      if (end && stopDrainRef.current) endAs(stopDrainRef.current, end)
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
          if (ownedSession) releaseMeetingAdmission(startedAt)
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
      const outstandingWork = (): number => {
        const slot = getHost().themDegradedRef
        const liveQueued = slot ? unheldLength(queue.current, slot) : queue.current.length
        const queued = liveQueued + admittedOverflowCount(queue)
        return (
          queued +
          Number(busy.current) +
          (engineRef.current === 'cloud' ? (cloudSttPushesRef.current.get(myEpoch)?.size ?? 0) : 0)
        )
      }
      const noProgressFor = (): number => stopDrainNoProgressMs(engineRef.current)
      let leastOutstanding = outstandingWork()
      let lastProgressAt = Date.now()
      let noProgressMs = noProgressFor()
      const drainStartedAt = Date.now()
      // 'loading' while the model Stop asked for is on its way; then whether it arrived.
      let model: 'none' | 'loading' | 'ready' | 'failed' = 'none'
      const load =
        operation.end !== 'discard' && !readyNow() && leastOutstanding > 0 && !loadFailedRef.current
          ? loadModelForStop(engineRef.current, {
              language: getHost().asrLanguageRef?.current ?? 'auto',
              isOpen: () => sessionEpochRef.current === myEpoch && stopDrainRef.current === operation,
              setReadyNow,
              pump: () => getHost().pump?.()
            })
          : null
      if (load) {
        model = 'loading'
        void load.then(
          (ok) => void (model = ok ? 'ready' : 'failed'),
          () => void (model = 'failed')
        )
      }
      if (!operation.end && (load || missingSpeechSamples(queue, queue.current, busy.current) > 30 * 16_000)) {
        setState((s) => ({ ...s, error: s.error == null || s.error === BEHIND_MSG ? FINISHING_MSG : s.error }))
      }
      const finishTeardown = (): void => {
        // A new start() ran while we were draining — it already owns the session; do not clobber it.
        if (sessionEpochRef.current !== myEpoch || stopDrainRef.current !== operation || operation.phase !== 'draining')
          return
        // Words that are thrown away are not missing from anything.
        operation.missingSamples =
          operation.end === 'discard' ? 0 : missingSpeechSamples(queue, queue.current, busy.current)
        // A worker reply names no meeting, so a window of a thrown-away one still decoding ends with its worker.
        const decoding = operation.end === 'discard' && busy.current && engineRef.current === 'whisper'
        if (decoding && workerRef.current) {
          const staleWorker = workerRef.current
          workerRef.current = null
          setReadyNow(false)
          staleWorker.terminate()
        }
        busy.current = false
        activeMicTrackRef.current = null
        captureHealthRef.current = null
        clearNoSpeechWarning()
        disarmNetworkRetry()
        queue.current = [] // drop anything still undispatched once the bounded drain ends
        releaseAdmittedQueue(queue)
        clearProvisional()
        for (const speaker of speakers) getHost().dropProvisionalSpeaker?.(speaker) // nothing decodes these turns now
        const missed = missingSpeechMessage(operation.missingSamples)
        if (missed) getHost().appendNote?.(missed) // the saved meeting says what it does not have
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
          if (ownedSession) releaseMeetingAdmission(startedAt)
          // A speech failure ends with its meeting.
          const shown = sessionRef.current.error
          const passing = [BEHIND_MSG, FULL_MSG, FINISHING_MSG, MODEL_FALLBACK_NOTE].includes(shown ?? '')
          const priorError = loadFailedRef.current || passing ? null : shown
          carryMissingNotice(missingSpeechMessage(operation.missingSamples ?? 0))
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
        if (outstanding === 0 || operation.giveUp) {
          finishTeardown()
          return
        }
        if (model === 'loading' && Date.now() - drainStartedAt < STOP_MODEL_LOAD_LIMIT_MS) lastProgressAt = Date.now()
        // The start path's abort can land after the reload: the model is there, so keep decoding.
        if (model === 'ready' && !readyNow()) {
          setReadyNow(true)
          getHost().pump?.()
        }
        const lost = model === 'failed' || (engineRef.current === 'whisper' && !readyNow() && loadFailedRef.current)
        if (lost) {
          operation.modelFailed =
            missingSpeechMessage(missingSpeechSamples(queue, queue.current, busy.current)) !== null
          finishTeardown() // nothing will ever decode the queue: do not wait out the no-progress bound
          return
        }
        // A loading model is progress. A run of failed windows is not: that decoder is stuck.
        if (parakeetWarming()) lastProgressAt = Date.now()
        if (outstanding < leastOutstanding && (getHost().parakeetFailures?.current ?? 0) < 3) {
          leastOutstanding = outstanding
          lastProgressAt = Date.now()
          noProgressMs = noProgressFor()
        } else if (Date.now() - lastProgressAt >= noProgressMs) {
          operation.drainIncomplete = true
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
      end: end || undefined,
      giveUp: end === 'discard',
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
  }
  const unmountTeardown = (): void => {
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
    if (ownedSession) releaseMeetingAdmission(startedAt)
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
  /** Stop is waiting for a model that has not loaded or warmed up yet. */
  const stopWaiting = (): boolean => !!stopDrainRef.current && (!readyNow() || parakeetWarming())
  /** A new Start during that wait ends it: the drain reports what is missing, then the Start runs. */
  const endStopWait = (): boolean => {
    if (!stopWaiting()) return false
    stopDrainRef.current.giveUp = true
    return true
  }
  return {
    stopWaiting,
    endStopWait,
    onFlushAck,
    failAdmittedCapture,
    pause,
    pauseCtl,
    resume,
    stop,
    unmountTeardown
  }
}
