// Factory split out of useListen. Calls read the live host so async work sees the current session.
import { afterFirstPaint } from './after-first-paint'
import { ensureWhisperWorkerProfile } from './whisper-profile-admission'
import type { EnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { resolveNova3LanguageQuery } from '@shared/cloud-stt-language'
import { canUpgradeSpeakerLabel } from '@shared/speaker-names'
import { rememberFeedVoice } from './speaker-voice-memory'
import {
  listenSpeechEngine,
  speakerEmbedResultIsStale,
  type CaptureDegraded,
  type CaptureHealth
} from './listen-capture-state'
import { settleStopCallbacks } from './listen-stop-drain'
import { releaseBrokerRetainedCapture, type BrokerRetainedCapture } from './listen-audio-channels'
import {
  CLOUD_LANGUAGE_NEXT_START_MSG,
  OFFLINE_MSG,
  RECONNECTING_MSG,
  looksLikeNetworkError,
  noteAfterDecodedWindow
} from './listen-notes'
import { cloudTrackListeners } from './listen-cloud-track'
import { onCloudTrack } from './listen-queue-policy'
import { releaseAdmittedQueue } from './listen-admitted-queue'
import { loadParakeet, whisperFallbackGate } from './listen-engine-fallback'
import { legacyStartRefusal } from './listen-on-device-switch'
import type { MeetingPhase } from '@shared/meeting-phase'
import { recognizerStatusFor, statusAfterLanguageChange, type RecognizerStatus } from './listen-recognizer-status'
import { bootCohereSherpaSession, hasCohereSherpaBoot } from './listen-cohere-sherpa'
import { bootTinyAsrSession, hasTinyAsrBoot, tinyAsrCovers } from './listen-tinyasr'
import { bootWhisperSherpaSession, claimBundledWhisper, hasWhisperSherpaBoot } from './listen-whisper-sherpa'
type Speaker = 'them' | 'you'
export function createListenWorkerHost(getHost: () => Record<string, any>) {
  const workerRef = getHost().workerRef
  const loadedQualityRef = getHost().loadedQualityRef
  const requestedQualityRef = getHost().requestedQualityRef
  const asrLanguageRef = getHost().asrLanguageRef as { current: string }
  const cloudSttNovaLangRef = getHost().cloudSttNovaLangRef
  const engineRef = getHost().engineRef as {
    current: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud'
  }
  const enterpriseLiveRef = getHost().enterpriseLiveRef
  const micProfileNameRef = getHost().micProfileNameRef
  const cloudSttUnsubRef = getHost().cloudSttUnsubRef
  const cloudCaptureIdRef = getHost().cloudCaptureIdRef
  const cloudSttFinalizingRef = getHost().cloudSttFinalizingRef
  const activeBrokerSpeechRef = getHost().activeBrokerSpeechRef
  const brokerRetainedStreamsRef = getHost().brokerRetainedStreamsRef as {
    current: Partial<Record<string, BrokerRetainedCapture>>
  }
  const getAsrBundled = (): Promise<boolean> => getHost().getAsrBundled()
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
  const setReadyNow = (...args: any[]): any => getHost().setReadyNow(...args)
  const readyNow = (...args: any[]): any => getHost().readyNow(...args)
  const liveNow = (...args: any[]): any => getHost().liveNow(...args)
  const captureStateRef = getHost().captureStateRef
  const sessionStartedAtRef = getHost().sessionStartedAtRef
  const queue = getHost().queue
  const busy = getHost().busy
  const loadFailedRef = getHost().loadFailedRef
  const decodeNoteRef = getHost().decodeNoteRef
  const captureSessionIsOpen = (...args: any[]): any => getHost().captureSessionIsOpen(...args)
  const captureAdmissionIsOpen = (...args: any[]): any => getHost().captureAdmissionIsOpen(...args)
  const updateCaptureEngine = (...args: any[]): any => getHost().updateCaptureEngine(...args)
  const themDegradedRef = getHost().themDegradedRef
  const linesRef = getHost().linesRef as { current: Array<{ provisional?: boolean }> }
  const setLines = (next: Array<{ provisional?: boolean }>): void => {
    getHost().setLines(next)
  }
  const pendingWhisperEmbedRef = getHost().pendingWhisperEmbedRef
  const pendingWhisperEpochRef = getHost().pendingWhisperEpochRef
  const pendingWhisperStartedAtRef = getHost().pendingWhisperStartedAtRef
  const lastThemEmbedRef = getHost().lastThemEmbedRef
  const themRunRef = getHost().themRunRef
  const probePinnedRef = getHost().probePinnedRef
  const pinnedLangRef = getHost().pinnedLangRef
  const probeWindowCountRef = getHost().probeWindowCountRef
  const probeSwitchRunRef = getHost().probeSwitchRunRef
  const closeChannel = (...args: any[]): any => getHost().closeChannel(...args)
  const clearProvisional = (...args: any[]): any => getHost().clearProvisional(...args)
  const attachSpeakerName = (...args: any[]): any => getHost().attachSpeakerName(...args)
  const dropCommittedLine = (...args: any[]): any => getHost().dropCommittedLine(...args)
  const commitLine = (...args: any[]): any => getHost().commitLine(...args)
  const pump = (...args: any[]): any => getHost().pump(...args)
  const failAdmittedCapture = (...args: any[]): any => getHost().failAdmittedCapture(...args)
  const notifyMeetingPhase = (...args: any[]): any => getHost().notifyMeetingPhase(...args)
  const releaseMeetingAdmission = (...args: any[]): any => getHost().releaseMeetingAdmission(...args)
  const onDevice = new Proxy({} as Record<string, any>, {
    get(_target, prop) {
      const real = getHost().onDevice
      const value = real?.[prop]
      return typeof value === 'function' ? value.bind(real) : value
    }
  })
  const ensureWorker = (): Worker => {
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
        const committedAt = commitLine(m.text || '', (m.speaker as Speaker) || 'you', undefined, !!m.partial)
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
              if (res?.cluster) rememberFeedVoice(res)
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
      // A live crash is a Stop. An in-flight Stop already told main, so it must not be told again.
      if (ownedSession && !activeStop) notifyMeetingPhase('stopping')
      if (activeStop) {
        if (activeStop.ackTimer) clearTimeout(activeStop.ackTimer)
        if (drainTimerRef.current) clearTimeout(drainTimerRef.current)
        activeStop.phase = 'finished'
        activeStop.ackTimer = null
        drainTimerRef.current = null
        stopDrainRef.current = null
      }
      queue.current = []
      releaseAdmittedQueue(queue)
      clearProvisional() // drop the in-flight "…" and forget its ref
      const kept = linesRef.current.filter((line) => line.provisional !== true)
      if (kept.length !== linesRef.current.length) {
        linesRef.current = kept
        setLines(kept)
      }
      pendingWhisperEmbedRef.current = null
      pendingWhisperStartedAtRef.current = undefined
      themRunRef.current = '' // crash wipes the in-progress 'them' question turn (parity with stop()/start())
      closeChannel('you')
      closeChannel('them')
      for (const capture of Object.values(brokerRetainedStreamsRef.current)) releaseBrokerRetainedCapture(capture)
      brokerRetainedStreamsRef.current = {}
      captureStateRef.current.clear(sessionEpochRef.current)
      if (ownedSession) releaseMeetingAdmission(startedAt)
      busy.current = false
      workerRef.current?.terminate()
      workerRef.current = null
      commitSession({ type: 'WORKER_CRASH', error: err.message?.trim() || 'transcription worker error' })
      if (activeStop) settleStopCallbacks(activeStop, 'aborted')
    }
    workerRef.current = w
    return w
  }

  // Replace the pending 'online' retry listener on another load failure or fresh session; never stack them.
  const networkRetryCleanupRef: { current: (() => void) | null } = { current: null }
  const disarmNetworkRetry = (): void => {
    networkRetryCleanupRef.current?.()
    networkRetryCleanupRef.current = null
  }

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
  const armNetworkRetry = (rawMessage: string): boolean => {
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
  }
  const bootSessionEngines = async (
    quality: 'best' | 'fast',
    engine: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud',
    language: string,
    startedAt: number | undefined,
    cloudProvider: any,
    myEpoch: number,
    cloudCaptureId: string
  ): Promise<void> => {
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
      // Cloud STT: capture stays local; inference is a live Nova-3 socket in main.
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
          if (emb?.ring.length && !speakerEmbedResultIsStale(emb.epoch, sessionEpochRef.current)) {
            const speakerEpoch = emb.epoch
            void window.toto
              .speakerEmbed(emb.ring.read(), 'them', emb.startedAt)
              .then((res) => {
                if (speakerEmbedResultIsStale(speakerEpoch, sessionEpochRef.current)) return
                if (res?.echo) {
                  dropCommittedLine(committedAt)
                  return
                }
                if (res?.cluster) rememberFeedVoice(res)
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
        (channel, recovering) =>
          onCloudTrack(themDegradedRef, queue.current, channel, recovering, pump, myEpoch, {
            attempt: (code, epoch, otherwise) => onDevice.attempt(code, epoch, otherwise)
          })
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
          onDevice.attempt(legacyStartRefusal(started?.code), myEpoch, (lean: string | null) =>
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

    if (engine === 'cohere' || engine === 'tinyasr') {
      const tiny = engine === 'tinyasr'
      const boot = tiny ? bootTinyAsrSession : bootCohereSherpaSession
      if (workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
      }
      loadedQualityRef.current = null
      let loadFailed: string | null = null
      if (tiny ? hasTinyAsrBoot() : hasCohereSherpaBoot()) {
        await boot({
          language: asrLanguageRef.current,
          isOpen: () => captureAdmissionIsOpen(myEpoch),
          setReadyNow,
          onLoading: (pct) => setState((s) => ({ ...s, loading: true, loadingPct: pct })),
          onReady: (status) =>
            setState((s) => ({
              ...s,
              ready: true,
              loading: false,
              loadingPct: null,
              qualityDegraded: false,
              recognizerStatus: status
            })),
          onFail: (message) => {
            loadFailed = message
          },
          pump
        })
      } else {
        loadFailed = `${tiny ? 'TinyASR' : 'Cohere Transcribe 2'} is not available on this install.`
      }
      if (!captureAdmissionIsOpen(myEpoch)) return
      if (loadFailed === null) return
      const whisperGate = whisperFallbackGate(enterpriseLiveRef.current)
      if (!whisperGate.ok) {
        console.warn(`[listen] ${engine} unavailable; CLOUD_ONLY blocks Whisper fallback`)
        failAdmittedCapture(whisperGate.error)
        return
      }
      console.warn(`[listen] ${engine} unavailable, using whisper:`, loadFailed)
      if (!updateCaptureEngine(myEpoch, 'whisper')) return
      engineRef.current = 'whisper'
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
      if (asrLanguageRef.current !== 'auto') {
        await claimBundledWhisper(asrLanguageRef.current)
        if (!captureAdmissionIsOpen(myEpoch)) return
      }
      if (hasWhisperSherpaBoot()) {
        if (workerRef.current) {
          workerRef.current.terminate()
          workerRef.current = null
        }
        loadedQualityRef.current = null
        await bootWhisperSherpaSession({
          language: asrLanguageRef.current,
          isOpen: () => captureAdmissionIsOpen(myEpoch),
          setReadyNow,
          onLoading: (pct) => setState((s) => ({ ...s, loading: true, loadingPct: pct })),
          onReady: (status) =>
            setState((s) => ({
              ...s,
              ready: true,
              loading: false,
              loadingPct: null,
              qualityDegraded: false,
              recognizerStatus: status
            })),
          onFail: (message) => failAdmittedCapture(message),
          pump
        })
        return
      }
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
  }
  // MQA-285: once Settings has resolved a concrete Whisper choice, prewarm it after first paint so Listen
  // finds ASR already running. No 4s delay, requestIdleCallback, or idle-unload of that hot worker.
  // Unknown must not guess: App's first render has settings=null, and guessing Whisper there used to
  // load it before a <=8 GiB fresh profile resolved to Parakeet. Parakeet is intentionally cold until
  // capture starts: its isolated recognizer is a large native allocation, while start() already begins
  // capture before engine readiness and queues bounded worklet windows until pump() can consume them.
  //
  // MQA-270 (B7) still holds for engine gating: unknown/Parakeet/Apple must not pay for a Whisper worker
  // at boot. The idle-release half applies only to the deliberately prewarmed concrete Whisper choice.

  const installPrewarm = (
    asrEngine: string | undefined,
    asrQuality: 'best' | 'fast' | undefined,
    enterpriseLive: EnterpriseLiveProfile | undefined
  ): (() => void) | void => {
    if (asrEngine !== 'whisper') return
    // CLOUD_ONLY managed profiles must not boot a local Whisper worker even for prewarm.
    if (!whisperFallbackGate(enterpriseLive).ok) return
    let cancelled = false
    let warmed = false
    const warm = async (): Promise<void> => {
      if (warmed) return
      warmed = true
      try {
        if (hasWhisperSherpaBoot()) {
          void window.toto.whisperTierState().catch(() => {})
          return
        }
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
  }

  // TinyASR's files follow the language: windows wait while the new ones are fetched and loaded. A language it does
  // not know has none, and the pump takes such a meeting to Whisper.
  const reloadTinyAsr = async (language: string): Promise<void> => {
    const epoch = sessionEpochRef.current
    if (!tinyAsrCovers(language)) {
      setReadyNow(true)
      pump()
      return
    }
    await bootTinyAsrSession({
      language,
      isOpen: () =>
        captureAdmissionIsOpen(epoch) && engineRef.current === 'tinyasr' && asrLanguageRef.current === language,
      setReadyNow,
      onLoading: (pct) => setState((s) => ({ ...s, loading: true, loadingPct: pct })),
      onReady: (status) =>
        setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null, recognizerStatus: status })),
      onFail: (message) => {
        console.warn('[listen] tinyasr unavailable, using whisper:', message)
        getHost().fallBackToWhisper()
      },
      pump
    })
  }

  // Mid-session spoken-language change (Settings → Audio while listening). The ref update covers every
  // engine's future reads; only a live Whisper worker needs an explicit nudge — a warm re-init whose
  // language lands before the worker's already-loaded early return (see whisper.worker.ts).
  const setLanguage = async (language: string): Promise<void> => {
    if (asrLanguageRef.current === language) return
    asrLanguageRef.current = language
    cloudSttNovaLangRef.current = resolveNova3LanguageQuery(language)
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
    if (engineRef.current === 'tinyasr' && liveNow()) return reloadTinyAsr(language)
    if (engineRef.current !== 'whisper' || !workerRef.current || !liveNow()) return
    try {
      const bundled = await getAsrBundled()
      workerRef.current.postMessage({ type: 'init', quality: requestedQualityRef.current, bundled, language })
    } catch {
      /* best-effort: the next session's start() re-sends the language anyway */
    }
  }
  return {
    ensureWorker,
    armNetworkRetry,
    disarmNetworkRetry,
    installPrewarm,
    setLanguage,
    bootSessionEngines
  }
}
