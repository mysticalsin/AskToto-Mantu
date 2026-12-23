// Factory split out of useListen. Calls read the live host so async work sees the current session.
import { resolveFrenchLanguageHint } from '@shared/asr-decode-bias'
import { METIS_PACKAGE_PROFILE } from '@shared/package-profile'
import { mayDispatchCompanionAsrHost } from './asr-companion-host'
import { detectLanguages } from '@shared/lang-id'
import { resolveNova3LanguageQueryPinned } from '@shared/cloud-stt-language'
import { isWindows } from './keys'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import {
  captureHealthForTrack,
  micSelectionOutcome,
  type CaptureDegraded,
  type CaptureHealth
} from './listen-capture-state'
import { frameIsAudible, type ListenMicCapture } from './listen-audio-channels'
import { acquireLoopback } from './listen-audio-recovery'
import {
  advanceLanguageProbe,
  effectiveSherpaLanguage,
  probeMinWords,
  probeResultIsStale,
  recognizerStatusWithPin,
  shouldProbeLanguageWindow,
  stepStickyDecodedLanguage,
  tentativeLanguageMessage
} from './listen-language-probe'
import { DROPPED_MSG, LOADING_DROPPED_MSG, captureStartFailureMessage, missingSideCapture } from './listen-notes'
import { noteAfterCapture, whisperFallbackGate } from './listen-engine-fallback'
import { feedParakeetWindow, windowHadSpeech, withParakeetStallNote } from './listen-parakeet-window'
import { followWarmingSpeaker } from './listen-speaker-follow-up'
import { rememberFeedVoice } from './speaker-voice-memory'
import type { MeetingPhase } from '@shared/meeting-phase'
import type { AudioSource, BrokerStartInput } from './listen-api-types'
import {
  cloudHold,
  createEmbedRingBuffer,
  dropHeldCloudAudio,
  feedEmptyIsEcho,
  offerWindow,
  takeCloudJob,
  trackCloudPush,
  trimQueue
} from './listen-queue-policy'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
import { dispatchCohereSherpaWindow, hasCohereSherpaFeed } from './listen-cohere-sherpa'
import {
  bootWhisperSherpaSession,
  dispatchWhisperSherpaWindow,
  hasWhisperSherpaBoot,
  hasWhisperSherpaFeed
} from './listen-whisper-sherpa'
import {
  admittedOverflow,
  drainAdmittedOverflow,
  noteAdmittedWindow,
  noteBacklog,
  noteLostWindow,
  takeWindow,
  offerParkedWindow,
  publishAdmittedPlaceholder,
  refillAdmittedLive,
  syncAdmittedEpoch,
  waitingBeyondInFlight
} from './listen-admitted-queue'
// Live decode cap, ~3.2 min of audio (at most 6 s * 16 kHz mono per window, ~12 MB). Speech past it is
// parked in capture order; trimQueue drops previews first.
const MAX_QUEUE = 32
const PROBE_HOLD_MS = 4000 // how long an un-pinned Whisper window waits for the Parakeet language probe
const PARAKEET_FEED_TIMEOUT_MS = 5000 // a single Parakeet window shouldn't take longer than this to transcribe
const PARAKEET_MAX_FAILURES = 3 // consecutive Parakeet failures → fall back to Whisper for the rest of the session
// consecutive '' returns on flowing audio → treat as engine stall, fall back to Whisper
const PARAKEET_EMPTY_RUN_MAX = 5
type Speaker = 'them' | 'you'
type LiveAudioWindow = { audio: Float32Array; speaker: Speaker; partial?: boolean; startedAt?: number }
type MicCapture = ListenMicCapture
export function createListenDecodePump(getHost: () => Record<string, any>) {
  const workerRef = getHost().workerRef
  const requestedQualityRef = getHost().requestedQualityRef
  const asrLanguageRef = getHost().asrLanguageRef as { current: string }
  const cloudSttNovaLangRef = getHost().cloudSttNovaLangRef
  const engineRef = getHost().engineRef as { current: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'cloud' }
  const enterpriseLiveRef = getHost().enterpriseLiveRef
  const cloudCaptureIdRef = getHost().cloudCaptureIdRef
  const cloudSttPushesRef = getHost().cloudSttPushesRef
  const activeBrokerSpeechRef = getHost().activeBrokerSpeechRef
  const startBrokerSessionRef = getHost().startBrokerSessionRef as {
    current: ((input: BrokerStartInput) => Promise<boolean>) | null
  }
  const getAsrBundled = (): Promise<boolean> => getHost().getAsrBundled()
  const sessionEpochRef = getHost().sessionEpochRef
  const retainedLabel = (
    value: unknown
  ): Promise<{ name?: string; displayName?: string; echo?: boolean } | null> | null => {
    if (!value || typeof value !== 'object' || !('pending' in value)) return null
    const pending = (value as { pending?: unknown }).pending
    if (!pending || typeof (pending as { then?: unknown }).then !== 'function') return null
    return pending as Promise<{ name?: string; displayName?: string; echo?: boolean } | null>
  }
  const settleWarming = (
    job: LiveAudioWindow,
    jobEpoch: number,
    committedAt: number | null,
    speakerName: string | undefined,
    echoed = false,
    pending: Promise<{ name?: string; displayName?: string; echo?: boolean } | null> | null = null
  ): void => {
    followWarmingSpeaker({
      name: speakerName,
      committedAt,
      partial: !!job.partial,
      echo: echoed,
      speaker: job.speaker,
      epoch: jobEpoch,
      currentEpoch: () => sessionEpochRef.current,
      pending: pending ?? Promise.resolve(null),
      attach: (name) => getHost().attachSpeakerName?.(committedAt, name),
      drop: () => getHost().dropCommittedLine?.(committedAt)
    })
  }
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
  const pausedNow = (...args: any[]): any => getHost().pausedNow(...args)
  const captureStateRef = getHost().captureStateRef
  const captureStateFailureRef = getHost().captureStateFailureRef as { current: ((epoch: number) => void) | null }
  const queue = getHost().queue
  const busy = getHost().busy
  const captureAdmissionIsOpen = (...args: any[]): any => getHost().captureAdmissionIsOpen(...args)
  const updateCaptureEngine = (...args: any[]): any => getHost().updateCaptureEngine(...args)
  const publishCaptureHealth = (...args: any[]): any => getHost().publishCaptureHealth(...args)
  const markMicSpeechAdmitted = (...args: any[]): any => getHost().markMicSpeechAdmitted(...args)
  const parakeetFailures = getHost().parakeetFailures
  const parakeetEmptyRunRef = getHost().parakeetEmptyRunRef
  const themDegradedRef = getHost().themDegradedRef
  const onFallbackRef = getHost().onFallbackRef
  const micDeviceIdRef = getHost().micDeviceIdRef
  const pendingWhisperEmbedRef = getHost().pendingWhisperEmbedRef
  const pendingWhisperEpochRef = getHost().pendingWhisperEpochRef
  const pendingWhisperStartedAtRef = getHost().pendingWhisperStartedAtRef
  const lastThemEmbedRef = getHost().lastThemEmbedRef
  const probePinnedRef = getHost().probePinnedRef
  const pinnedLangRef = getHost().pinnedLangRef
  const probeWindowCountRef = getHost().probeWindowCountRef
  const probeSwitchRunRef = getHost().probeSwitchRunRef
  const openChannel = (...args: any[]): any => getHost().openChannel(...args)
  const beginProvisional = (...args: any[]): any => getHost().beginProvisional(...args)
  const clearProvisional = (...args: any[]): any => getHost().clearProvisional(...args)
  const dropProvisionalSpeaker = (...args: any[]): any => getHost().dropProvisionalSpeaker(...args)
  const commitLine = (...args: any[]): any => getHost().commitLine(...args)
  const ensureWorker = (...args: any[]): any => getHost().ensureWorker(...args)
  const failAdmittedCapture = (...args: any[]): any => getHost().failAdmittedCapture(...args)
  const observeDecodedLanguage = (text: string, partial: boolean): void => {
    if (!probePinnedRef || !pinnedLangRef || !probeWindowCountRef || !probeSwitchRunRef) return
    const step = stepStickyDecodedLanguage({
      text,
      partial,
      asrLanguage: asrLanguageRef?.current,
      pinned: probePinnedRef.current,
      pinnedLang: pinnedLangRef.current,
      windowCount: probeWindowCountRef.current,
      switchRun: probeSwitchRunRef.current
    })
    probeWindowCountRef.current = step.windowCount
    probeSwitchRunRef.current = step.switchRun
    if (!step.changed || !step.pinnedLang) return
    probePinnedRef.current = true
    pinnedLangRef.current = step.pinnedLang
    const pin = step.pinnedLang
    setState((state) => ({
      ...state,
      recognizerStatus: recognizerStatusWithPin(state.recognizerStatus, engineRef.current, pin, () =>
        recognizerStatusFor(engineRef.current, null, asrLanguageRef.current, pin)
      )
    }))
  }

  // One Parakeet probe pins the live Whisper language. A probe failure must not disturb transcription.
  const probeLanguageWindow = (audio: Float32Array, speaker: Speaker, startedAt?: number): void => {
    const epoch = sessionEpochRef.current
    window.toto
      .parakeetFeed(audio, speaker, startedAt)
      .then((res) => {
        // Epoch, not liveness, rejects a stale probe (MQA-157).
        if (probeResultIsStale(epoch, sessionEpochRef.current, liveNow(), engineRef.current, asrLanguageRef.current))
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
        // One confident reading is enough to unblock the held opening window; the confirmed pin below still decides the
        // session.
        if (!probePinnedRef.current) {
          workerRef.current?.postMessage(tentativeLanguageMessage(detected, found))
        }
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
            recognizerStatus: recognizerStatusWithPin(state.recognizerStatus, engineRef.current, next.pinnedLang!, () =>
              recognizerStatusFor(engineRef.current, null, asrLanguageRef.current, next.pinnedLang!)
            )
          }))
          // Sticky + mid-meeting switch for the cloud Nova path (applies when the socket attaches).
          cloudSttNovaLangRef.current = resolveNova3LanguageQueryPinned(asrLanguageRef.current, next.pinnedLang)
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
  }

  const showNewestWaiting = (): boolean => {
    const admitted = syncAdmittedEpoch(queue, sessionEpochRef.current)
    if (!waitingBeyondInFlight(queue, queue.current.length) || !admitted.newest) return false
    publishAdmittedPlaceholder(getHost().linesRef, getHost().setLines, getHost().provisionalRef, admitted.newest)
    return true
  }

  const pump = (): void => {
    if (engineRef.current === 'cloud') {
      // Live cloud WS: drain capture queue into the main-side Nova PCM stream (no local decode).
      // Parked admitted windows are the tail of the same capture order, so they join before the walk.
      syncAdmittedEpoch(queue, sessionEpochRef.current)
      if (readyNow()) drainAdmittedOverflow(queue.current, admittedOverflow(queue))
      if (!readyNow() || queue.current.length === 0) return
      const held = themDegradedRef ? cloudHold(themDegradedRef) : new Set<string>()
      let job: LiveAudioWindow | undefined
      while ((job = takeCloudJob(queue.current, held))) {
        // Mirror Whisper: keep the latest 'them' audio for post-final speakerEmbed. Short frames
        // stitch; a buffer over 1,600 samples replaces the copy. The pushed audio stays the frame.
        if (job.speaker === 'them') {
          const previous = lastThemEmbedRef.current
          if (previous?.ring && previous.epoch === sessionEpochRef.current) {
            if (job.audio.length <= 1_600) previous.ring.push(job.audio)
            else previous.ring.replace(job.audio)
            previous.startedAt = job.startedAt
          } else {
            const ring = createEmbedRingBuffer(96_000)
            ring.push(job.audio)
            lastThemEmbedRef.current = { ring, startedAt: job.startedAt, epoch: sessionEpochRef.current }
          }
        }
        const pushEpoch = sessionEpochRef.current
        // Capture identity is part of the dispatched PCM request. The main process can then reject an
        // old IPC delivery after this window has started a newer capture in the same webContents.
        const cloudCaptureId = cloudCaptureIdRef.current ?? undefined
        const push = window.toto
          .cloudSttPush(job.audio, job.speaker === 'them' ? 'them' : 'you', cloudCaptureId)
          .catch(() => {})
        trackCloudPush(cloudSttPushesRef.current, pushEpoch, push)
      }
      return
    }

    if (themDegradedRef) dropHeldCloudAudio(queue.current, themDegradedRef)
    syncAdmittedEpoch(queue, sessionEpochRef.current)
    refillAdmittedLive(queue.current, admittedOverflow(queue), MAX_QUEUE)
    noteBacklog(queue, readyNow(), setState, busy.current)
    if (!readyNow() || busy.current || queue.current.length === 0) return
    const job = takeWindow(queue, queue.current) as LiveAudioWindow
    if (!job) return
    busy.current = true
    // Epoch at dequeue stops a late decode from writing into the next meeting (MQA-157).
    const jobEpoch = sessionEpochRef.current
    // Start the decode placeholder, then retarget it when a newer admitted window is waiting.
    beginProvisional(job.speaker)
    showNewestWaiting()
    if (engineRef.current === 'parakeet') {
      // Parakeet runs in the MAIN process (native addon): hand the window over IPC, get text back. Each window
      // is retried once; if it still fails only that window is lost and the session stays on Parakeet (the
      // weaker Whisper path is never entered mid-session). An empty string is genuine silence (phantom-filtered
      // in commitLine), never a failure.
      const language = resolveFrenchLanguageHint({
        session: asrLanguageRef?.current,
        detected: pinnedLangRef?.current,
        osLocale: typeof navigator === 'undefined' ? '' : navigator.language
      })
      void feedParakeetWindow(
        () =>
          language
            ? window.toto.parakeetFeed(job.audio, job.speaker, job.startedAt, job.partial, language)
            : window.toto.parakeetFeed(job.audio, job.speaker, job.startedAt, job.partial),
        PARAKEET_FEED_TIMEOUT_MS
      )
        .then((out) => {
          if (sessionEpochRef.current !== jobEpoch) return // meeting moved on — drop stale text
          clearProvisional() // settle the decode placeholder before a same-timestamp partial is committed
          if (!out.ok) {
            noteLostWindow(queue)
            // a silent or echo-cancelled window lost no speech
            parakeetFailures.current += windowHadSpeech(job.audio) ? 1 : 0
            console.warn(`[listen] parakeet window lost (${parakeetFailures.current}):`, (out.error as Error)?.message)
            if (parakeetFailures.current >= PARAKEET_MAX_FAILURES) parakeetStalled()
            return
          }
          // Normalize both feed shapes: bare string (legacy/error paths) and {text, name?} (Speaker
          // Intelligence labels THEM windows main-side — see SPEAKER-INTELLIGENCE-PLAN §3).
          const res = out.value
          const text = typeof res === 'string' ? res : res.text
          const speakerName = typeof res === 'string' ? undefined : res.name
          if (typeof res !== 'string') rememberFeedVoice(res)
          parakeetFailures.current = 0
          setState((s) => withParakeetStallNote(s, 0))
          const echoed = typeof res !== 'string' && res.echo === true
          if (echoed) dropProvisionalSpeaker(job.speaker)
          const committedAt = text !== '' ? commitLine(text, job.speaker, speakerName, !!job.partial) : null
          if (text !== '' && !echoed) observeDecodedLanguage(text, !!job.partial)
          settleWarming(job, jobEpoch, committedAt, speakerName, echoed, retainedLabel(res))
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
      let appleTimer: ReturnType<typeof setTimeout> | undefined
      const appleLang = effectiveSherpaLanguage(asrLanguageRef?.current, pinnedLangRef?.current ?? null)
      const feed =
        appleLang && appleLang !== 'auto'
          ? window.toto.appleSpeechFeed(job.audio, job.speaker, job.startedAt, job.partial, appleLang)
          : window.toto.appleSpeechFeed(job.audio, job.speaker, job.startedAt, job.partial)
      const timeout = new Promise<string>((_, reject) => {
        appleTimer = setTimeout(() => reject(new Error('apple speech feed timed out')), PARAKEET_FEED_TIMEOUT_MS)
      })
      void Promise.race([feed, timeout])
        .then((res) => {
          if (sessionEpochRef.current !== jobEpoch) return
          clearProvisional() // settle the decode placeholder before a same-timestamp partial is committed
          const text = typeof res === 'string' ? res : res.text
          const speakerName = typeof res === 'string' ? undefined : res.name
          if (typeof res !== 'string') rememberFeedVoice(res)
          parakeetFailures.current = 0 // success (even empty) resets the IPC-failure streak
          if (text === '') {
            if (feedEmptyIsEcho(res)) {
              parakeetEmptyRunRef.current = 0
              dropProvisionalSpeaker(job.speaker)
            } else {
              parakeetEmptyRunRef.current += 1
              if (parakeetEmptyRunRef.current >= PARAKEET_EMPTY_RUN_MAX) {
                console.warn('[listen] apple speech returning empty every window, falling back to Whisper')
                fallBackToWhisper()
              }
            }
          } else {
            parakeetEmptyRunRef.current = 0
            const echoed = typeof res !== 'string' && res.echo === true
            const committedAt = commitLine(text, job.speaker, speakerName, !!job.partial)
            if (!echoed) observeDecodedLanguage(text, !!job.partial)
            settleWarming(job, jobEpoch, committedAt, speakerName, echoed, retainedLabel(res))
          }
        })
        .catch((err) => {
          if (sessionEpochRef.current !== jobEpoch) return
          parakeetFailures.current += 1
          noteLostWindow(queue)
          console.warn(
            `[listen] apple speech window failed (${parakeetFailures.current}/${PARAKEET_MAX_FAILURES}):`,
            (err as Error)?.message
          )
          if (parakeetFailures.current >= PARAKEET_MAX_FAILURES) fallBackToWhisper()
        })
        .finally(() => {
          if (appleTimer) clearTimeout(appleTimer)
          if (sessionEpochRef.current !== jobEpoch) return // a replacement session owns busy/placeholder/queue
          clearProvisional()
          busy.current = false
          pump()
        })
      return
    }
    if (engineRef.current === 'cohere' && hasCohereSherpaFeed()) {
      const osLocale = typeof navigator === 'undefined' ? '' : navigator.language
      const cohereFallback =
        asrLanguageRef?.current === 'auto' && !pinnedLangRef?.current
          ? (resolveFrenchLanguageHint({ session: asrLanguageRef?.current, osLocale }) ?? 'auto')
          : null
      dispatchCohereSherpaWindow({
        audio: job.audio,
        speaker: job.speaker,
        startedAt: job.startedAt,
        partial: job.partial,
        language: effectiveSherpaLanguage(asrLanguageRef?.current, pinnedLangRef?.current ?? cohereFallback),
        jobEpoch,
        currentEpoch: () => sessionEpochRef.current,
        clearProvisional,
        dropProvisionalSpeaker,
        commitLine,
        onTranscript: observeDecodedLanguage,
        settleWarming: (at, name, echoed, res) => settleWarming(job, jobEpoch, at, name, echoed, retainedLabel(res)),
        onSuccess: () => {
          parakeetFailures.current = 0
        },
        onFailure: () => {
          noteLostWindow(queue)
          parakeetFailures.current += 1
          if (parakeetFailures.current >= PARAKEET_MAX_FAILURES) fallBackToWhisper()
        },
        setBusy: (next) => {
          busy.current = next
        },
        pump
      })
      return
    }
    if (engineRef.current === 'whisper' && hasWhisperSherpaFeed()) {
      dispatchWhisperSherpaWindow({
        audio: job.audio,
        speaker: job.speaker,
        startedAt: job.startedAt,
        partial: job.partial,
        // Never the pin: it is read from this recognizer's own text, and Whisper told a language writes that language.
        language: asrLanguageRef?.current ?? 'auto',
        jobEpoch,
        currentEpoch: () => sessionEpochRef.current,
        clearProvisional,
        dropProvisionalSpeaker,
        commitLine,
        onTranscript: observeDecodedLanguage,
        onSuccess: () => {
          parakeetFailures.current = 0
        },
        onFailure: () => {
          noteLostWindow(queue)
          parakeetFailures.current += 1 // Stop reads this: a stuck decoder is not waited for
        },
        settleWarming: (at, name, echoed, res) => settleWarming(job, jobEpoch, at, name, echoed, retainedLabel(res)),
        setBusy: (next) => void (busy.current = next),
        pump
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
    // Un-pinned auto decode is English, so the worker holds this window for the probe's language (see its audio
    // handler).
    const holdForPin = probeExpected ? PROBE_HOLD_MS : 0
    workerRef.current.postMessage(
      { type: 'audio', audio: job.audio, speaker: job.speaker, partial: !!job.partial, holdForPin },
      [job.audio.buffer]
    )
    // fallBackToWhisper (Apple path) and parakeetStalled are forward-declared below and omitted from deps:
    // pump → fallBackToWhisper → ensureWorker → pump is a cycle (TDZ at render). All are stable (created once).
  }

  // Repeated local-engine failures switch the rest of this session to Whisper.
  const fallBackToWhisper = (): void => {
    if (engineRef.current === 'cloud') return

    if (engineRef.current !== 'parakeet' && engineRef.current !== 'apple' && engineRef.current !== 'cohere') return
    const epoch = sessionEpochRef.current
    const failedEngine = engineRef.current
    const gate = whisperFallbackGate(enterpriseLiveRef.current)
    if (!gate.ok) {
      // CLOUD_ONLY: never silently swap to local Whisper, surface the honest refusal.
      console.warn('[listen] CLOUD_ONLY blocked local Whisper fallback')
      failAdmittedCapture(gate.error)
      return
    }
    console.warn(`[listen] ${failedEngine} failing repeatedly, switching to Whisper for the rest of this session`)
    if (!updateCaptureEngine(epoch, 'whisper')) return
    engineRef.current = 'whisper'
    setReadyNow(false)
    parakeetFailures.current = 0
    const failedLabel =
      failedEngine === 'apple' ? 'Apple Speech' : failedEngine === 'cohere' ? 'Cohere Transcribe 2' : 'Parakeet'
    onFallbackRef.current?.(`${failedLabel} failed repeatedly`)
    // Keep fallback silent; onEngineFallback records its Settings footnote.
    setState((s) => ({ ...s, loading: true }))
    if (hasWhisperSherpaBoot()) {
      void bootWhisperSherpaSession({
        language: asrLanguageRef?.current ?? 'auto',
        isOpen: () => sessionEpochRef.current === epoch && engineRef.current === 'whisper',
        setReadyNow,
        onLoading: (pct) => setState((s) => ({ ...s, loading: true, loadingPct: pct })),
        onReady: (status) =>
          setState((s) => ({ ...s, ready: true, loading: false, loadingPct: null, recognizerStatus: status })),
        onFail: (message) => failAdmittedCapture(message),
        pump
      })
      return
    }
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
  }

  // A run of Parakeet windows lost even after their retry. Under CLOUD_ONLY this still refuses with the honest
  // error (never a silent local swap); otherwise the session stays on Parakeet and only shows a quiet note.
  const parakeetStalled = (): void => {
    const gate = whisperFallbackGate(enterpriseLiveRef.current)
    if (!gate.ok) failAdmittedCapture(gate.error)
    else setState((s) => withParakeetStallNote(s, parakeetFailures.current))
  }

  const pushAudio = (sp: Speaker, audio: Float32Array, partial = false, startedAt?: number): void => {
    if (!liveNow() || pausedNow()) return
    // Local windows already passed the worklet gate. Cloud frames also include silence, so only an
    // audible mic frame clears the no-speech cue. Neither path runs per render quantum.
    if (sp === 'you' && frameIsAudible(audio)) markMicSpeechAdmitted()
    // Cloud STT: pump() does not locally decode, but sticky language still needs the same
    // whisper/parakeet probe cadence so the Nova ref pins and follows mid-meeting switches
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
    const speakerHeld = themDegradedRef ? cloudHold(themDegradedRef).has(sp) : false
    const admitted = syncAdmittedEpoch(queue, sessionEpochRef.current)
    noteAdmittedWindow(admitted, sp, Date.now(), audio)
    const parked = admittedOverflow<LiveAudioWindow>(queue)
    offerParkedWindow(
      queue.current,
      parked,
      { audio, speaker: sp, partial, startedAt },
      (engineRef.current === 'cloud' && !readyNow()) || speakerHeld,
      MAX_QUEUE,
      offerWindow,
      admitted
    )
    if (busy.current && waitingBeyondInFlight(queue, queue.current.length) && admitted.newest) {
      publishAdmittedPlaceholder(getHost().linesRef, getHost().setLines, getHost().provisionalRef, admitted.newest)
    }
    if (queue.current.length > MAX_QUEUE) {
      const before = queue.current.length
      // bound memory; drop oldest, but never the newest window of either speaker — see trimQueue.
      queue.current = trimQueue(queue.current, MAX_QUEUE)
      const dropped = before - queue.current.length
      // Parking an admitted window is not a drop. The gap note is only true once trim actually
      // shortens the live queue (silence and below-gate audio still take this path).
      if (dropped > 0) {
        // Backpressure: transcription is falling behind capture, so audio windows are being lost (corrupts
        // the recap). Logged rather than silently swallowed so it's diagnosable instead of an invisible gap.
        console.warn(`[listen] audio backpressure: dropped ${dropped} window(s) (queue > ${MAX_QUEUE})`)
        // Surface it — a silent drop reads as "the transcript stopped" with no explanation. Never
        // clobber a more specific note already showing (offline, device-lost, them-silent).
        const note = readyNow() ? DROPPED_MSG : LOADING_DROPPED_MSG
        setState((s) => (s.error == null ? { ...s, error: note } : s))
      }
    }
    pump()
  }
  const openAdmittedCapture = async (
    source: AudioSource,
    cloudConsent: CloudSpeechConsentAcknowledgement | undefined,
    myEpoch: number,
    cloudCaptureId: string,
    micP: Promise<MicCapture> | null
  ): Promise<void> => {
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
        windows: isWindows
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
    const { note, banner } = missingSideCapture(source, micCaptured, sysCaptured, isSysPermDenied, isWindows)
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
  }
  return {
    pushAudio,
    pump,
    probeLanguageWindow,
    fallBackToWhisper,
    parakeetStalled,
    openAdmittedCapture
  }
}
