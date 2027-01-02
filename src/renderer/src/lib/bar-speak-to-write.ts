/**
 * Press-speak-write controller for the overlay Bar input.
 * Captures mono microphone audio in the renderer, releases every MediaStreamTrack,
 * InputMicAdmission lease, and AudioContext the moment capture stops, downsamples to
 * 16 kHz mono (max 30s), and feeds the active speech engine via window.toto.
 */
import {
  BAR_SPEAK_MAX_SECONDS,
  BAR_SPEAK_TARGET_SAMPLE_RATE,
  closeAudioContext,
  disconnectNode,
  downsampleTo16kMono,
  extractSpeakFeedText,
  mergeChunks,
  quietestCut,
  stopMediaTracks,
  type SpeakFeedReply
} from './bar-speak-audio'
import { createMemoPieces } from './memo-pieces'
import { speechEngines, type SpeechEngineDeps } from './speak-engines'
import { choiceMissed, createMicFollower, listMicrophones, MIC_NOTICES } from './memo-mic'
import { acquireInteractiveMic, isTransientAdmissionFailure, type InputMicAdmission } from './input-mic-admission'

export {
  BAR_SPEAK_MAX_SAMPLES,
  BAR_SPEAK_MAX_SECONDS,
  BAR_SPEAK_TARGET_SAMPLE_RATE,
  appendSpokenText,
  downsampleTo16kMono,
  extractSpeakFeedText,
  type SpeakFeedReply
} from './bar-speak-audio'

export type BarSpeakToWriteState = 'idle' | 'listening' | 'transcribing' | 'error'

export type SpeakPhase =
  | { kind: 'idle' }
  | { kind: 'starting'; runId: number; abort: AbortController }
  | { kind: 'listening'; runId: number; partialInFlight: boolean }
  | { kind: 'transcribing'; runId: number }
  | { kind: 'error'; message: string }
  | { kind: 'disposed' }

export const BAR_SPEAK_MAX_DURATION_MS = BAR_SPEAK_MAX_SECONDS * 1000
const DEFAULT_ERROR_RESET_MS = 2500
const PARTIAL_DECODE_TIMEOUT_MS = 8_000
const FINAL_DECODE_TIMEOUT_MS = 15_000
/** A memo piece is not waited on by anyone speaking, and a cold model on a slow PC needs the time. */
const PIECE_DECODE_TIMEOUT_MS = 60_000

export interface BarSpeakAudioTrack {
  stop: () => void
}

export interface BarSpeakMediaStream {
  getTracks: () => BarSpeakAudioTrack[]
}

export interface BarSpeakAudioNode {
  connect: (destination: unknown) => void
  disconnect?: () => void
}

export interface BarSpeakScriptProcessorNode extends BarSpeakAudioNode {
  onaudioprocess: ((event: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null
}

export interface BarSpeakAudioContext {
  sampleRate: number
  state?: string
  resume?: () => Promise<void> | void
  destination: unknown
  createMediaStreamSource: (stream: BarSpeakMediaStream) => BarSpeakAudioNode
  createScriptProcessor: (
    bufferSize: number,
    inputChannels: number,
    outputChannels: number
  ) => BarSpeakScriptProcessorNode
  /** Optional zero-gain sink so the processor runs without playing the microphone back. */
  createGain?: () => BarSpeakAudioNode & { gain: { value: number } }
  close: () => Promise<void> | void
}

export interface BarSpeakAcquiredMic {
  stream: BarSpeakMediaStream
  admission?: Pick<InputMicAdmission, 'release' | 'onRevoke' | 'revoked'>
}

/** The per-window models (`whisperSherpaFeed`, `cohereSherpaFeed`, `tinyAsrFeed`) are tried when selected. */
export interface BarSpeakToWriteDeps
  extends Pick<SpeechEngineDeps, 'whisperSherpaFeed' | 'cohereSherpaFeed' | 'tinyAsrFeed'> {
  getAsrBackend?: () => string | undefined
  getLanguage?: () => string | undefined
  getMicDeviceId?: () => string | undefined
  /** Test seam: raw stream override. Production uses `acquireMic` (input-session admission lease + getUserMedia). */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<BarSpeakMediaStream>
  /** Production seam: acquires a main-authorized interactive mic lease + MediaStream. */
  acquireMic?: (
    constraints: MediaStreamConstraints,
    signal: AbortSignal,
    onDeviceChange?: () => void
  ) => Promise<BarSpeakAcquiredMic>
  /** Optional OS permission prompt contingency before retrying mic acquisition. */
  requestMicPermission?: () => Promise<{ microphone?: string } | null | undefined>
  createAudioContext?: () => BarSpeakAudioContext
  parakeetFeed?: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number,
    partial?: boolean,
    language?: string
  ) => Promise<SpeakFeedReply>
  appleSpeechFeed?: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number,
    partial?: boolean
  ) => Promise<SpeakFeedReply>
  onStateChange: (state: BarSpeakToWriteState, message?: string | null) => void
  onTranscript: (text: string) => void
  /** Optional live partial callback: streams recognized words into the Bar input while the user speaks. */
  onPartialTranscript?: (text: string) => void
  /** Interval between non-overlapping live streaming decode passes (default 450 ms). */
  partialIntervalMs?: number
  maxDurationMs?: number
  /**
   * Long captures: decode in pieces of this length while recording and keep only the text, so memory does not grow
   * with the recording. A revoked microphone then saves what was said instead of dropping it.
   */
  segmentMs?: number
  /** A piece of a long capture could not be transcribed; the rest was still delivered. */
  onIncomplete?: () => void
  /** One sentence about the microphone: chosen one not found, changed, or lost. */
  onMicNotice?: (notice: string) => void
  listMics?: () => Promise<Array<{ deviceId: string; groupId?: string }>>
  errorResetMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
  now?: () => number
}

export interface BarSpeakToWriteController {
  getState: () => BarSpeakToWriteState
  start: () => Promise<void>
  stop: () => Promise<string>
  toggle: () => Promise<void>
  cancel: () => void
  dispose: () => void
}

function defaultGetUserMedia(constraints: MediaStreamConstraints): Promise<BarSpeakMediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('Microphone access is unavailable in this environment.'))
  }
  return navigator.mediaDevices.getUserMedia(constraints)
}

function defaultAcquireMic(
  constraints: MediaStreamConstraints,
  signal: AbortSignal,
  onDeviceChange?: () => void
): Promise<BarSpeakAcquiredMic> {
  if (typeof window !== 'undefined' && typeof window.toto?.startInputSession === 'function') {
    return acquireInteractiveMic(constraints, 'conversation', 'deliberate-talk', signal, { onDeviceChange })
  }
  return defaultGetUserMedia(constraints).then((stream) => ({ stream }))
}

function defaultRequestMicPermission(): Promise<{ microphone?: string } | null | undefined> {
  if (typeof window !== 'undefined' && typeof window.toto?.requestPermissionsUpfront === 'function') {
    return window.toto.requestPermissionsUpfront('microphone').catch(() => null)
  }
  return Promise.resolve(null)
}

function defaultCreateAudioContext(): BarSpeakAudioContext {
  const Ctor =
    (typeof window !== 'undefined' &&
      (window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)) ||
    (typeof globalThis !== 'undefined' ? globalThis.AudioContext : undefined)
  if (!Ctor) throw new Error('AudioContext is unavailable in this environment.')
  return new Ctor() as unknown as BarSpeakAudioContext
}

export function createBarSpeakToWriteController(deps: BarSpeakToWriteDeps): BarSpeakToWriteController {
  const maxDurationMs = deps.maxDurationMs ?? BAR_SPEAK_MAX_DURATION_MS
  const errorResetMs = deps.errorResetMs ?? DEFAULT_ERROR_RESET_MS
  const partialIntervalMs = deps.partialIntervalMs ?? 450
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id))
  const now = deps.now ?? (() => Date.now())

  let phase: SpeakPhase = { kind: 'idle' }
  let runId = 0
  let stream: BarSpeakMediaStream | null = null
  let admission: Pick<InputMicAdmission, 'release' | 'onRevoke' | 'revoked'> | null = null
  let unsubRevoke: (() => void) | null = null
  let audioCtx: BarSpeakAudioContext | null = null
  let sourceNode: BarSpeakAudioNode | null = null
  let processorNode: BarSpeakScriptProcessorNode | null = null
  let sinkNode: BarSpeakAudioNode | null = null
  let chunks: Float32Array[] = []
  let capturedRawSamples = 0
  let sampleRate = BAR_SPEAK_TARGET_SAMPLE_RATE
  let startedAt = 0
  let autoStopTimer: ReturnType<typeof setTimeout> | null = null
  let errorTimer: ReturnType<typeof setTimeout> | null = null
  let partialTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let resolveRetryWait: (() => void) | null = null
  let abortDecode: (() => void) | null = null
  let lastPartialDecodedSamples = 0
  let lastPartialText = ''
  /** Long captures: samples not yet handed to the engine, the text so far, and the decode queue (one at a time). */
  let pendingSamples = 0
  let pieces: ReturnType<typeof createMemoPieces> | null = null
  let devicesMoved = false

  const publicState = (): BarSpeakToWriteState =>
    phase.kind === 'starting' || phase.kind === 'disposed' ? 'idle' : phase.kind

  const isDisposed = (): boolean => phase.kind === 'disposed'
  const isTranscribingRun = (id: number): boolean => phase.kind === 'transcribing' && phase.runId === id

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimer(retryTimer)
      retryTimer = null
    }
    if (resolveRetryWait) {
      const done = resolveRetryWait
      resolveRetryWait = null
      done()
    }
  }

  const waitRetry = (ms: number, signal: AbortSignal): Promise<void> => {
    clearRetryTimer()
    if (signal.aborted || isDisposed()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        if (retryTimer !== null) {
          clearTimer(retryTimer)
          retryTimer = null
        }
        if (resolveRetryWait === finish) resolveRetryWait = null
        signal.removeEventListener('abort', finish)
        resolve()
      }
      resolveRetryWait = finish
      signal.addEventListener('abort', finish, { once: true })
      retryTimer = setTimer(finish, ms)
    })
  }

  const clearTimers = (): void => {
    clearRetryTimer()
    abortDecode?.()
    if (autoStopTimer !== null) {
      clearTimer(autoStopTimer)
      autoStopTimer = null
    }
    if (partialTimer !== null) {
      clearTimer(partialTimer)
      partialTimer = null
    }
    if (errorTimer !== null) {
      clearTimer(errorTimer)
      errorTimer = null
    }
  }

  const transition = (next: SpeakPhase, message: string | null = null): void => {
    if (phase.kind === 'disposed') return
    phase = next
    if (next.kind !== 'starting' && next.kind !== 'disposed') {
      deps.onStateChange(next.kind, message)
    }
  }

  const emitTemporaryError = (message: string): void => {
    if (errorTimer !== null) {
      clearTimer(errorTimer)
      errorTimer = null
    }
    transition({ kind: 'error', message }, message)
    if (isDisposed()) return
    errorTimer = setTimer(() => {
      errorTimer = null
      if (phase.kind === 'error') transition({ kind: 'idle' }, null)
    }, errorResetMs)
  }

  const releaseCaptureResources = (): void => {
    clearRetryTimer()
    if (autoStopTimer !== null) {
      clearTimer(autoStopTimer)
      autoStopTimer = null
    }
    if (partialTimer !== null) {
      clearTimer(partialTimer)
      partialTimer = null
    }
    if (phase.kind === 'starting') {
      phase.abort.abort()
    }
    if (processorNode) processorNode.onaudioprocess = null
    disconnectNode(processorNode)
    processorNode = null
    disconnectNode(sinkNode)
    sinkNode = null
    disconnectNode(sourceNode)
    sourceNode = null
    stopMediaTracks(stream)
    stream = null
    if (unsubRevoke) {
      try {
        unsubRevoke()
      } catch {
        /* ignore */
      }
      unsubRevoke = null
    }
    if (admission) {
      const toRelease = admission
      admission = null
      try {
        void Promise.resolve(toRelease.release()).catch(() => undefined)
      } catch {
        /* ignore release errors */
      }
    }
    if (audioCtx) {
      const ctxToClose = audioCtx
      audioCtx = null
      closeAudioContext(ctxToClose)
    }
  }

  const start = async (): Promise<void> => {
    if (phase.kind !== 'idle' && phase.kind !== 'error') return
    if (errorTimer !== null) {
      clearTimer(errorTimer)
      errorTimer = null
    }
    const currentRun = ++runId
    const abortController = new AbortController()
    phase = { kind: 'starting', runId: currentRun, abort: abortController }
    chunks = []
    capturedRawSamples = 0
    lastPartialDecodedSamples = 0
    lastPartialText = ''
    pendingSamples = 0
    pieces = deps.segmentMs ? createPieces(currentRun) : null
    devicesMoved = false
    // Without this the admission ends the capture on any device change. A memo carries on instead.
    const onDeviceChange = deps.segmentMs
      ? (): void => {
          devicesMoved = true
          void followDevices()
        }
      : undefined

    const micDeviceId = deps.getMicDeviceId?.()
    const audioConstraint: MediaTrackConstraints | boolean = micDeviceId
      ? { deviceId: { ideal: micDeviceId }, channelCount: 1 }
      : { channelCount: 1 }

    const acquire: NonNullable<BarSpeakToWriteDeps['acquireMic']> =
      deps.acquireMic ??
      (deps.getUserMedia
        ? async (constraints) => ({ stream: await deps.getUserMedia!(constraints) })
        : defaultAcquireMic)
    const requestMicPermission = deps.requestMicPermission ?? defaultRequestMicPermission

    const isStillStarting = (): boolean =>
      phase.kind === 'starting' && phase.runId === currentRun && !abortController.signal.aborted

    let acquired: BarSpeakAcquiredMic
    let lastAcquireErr: unknown = null
    const isBusyOrReserved = (err: unknown): boolean =>
      err instanceof Error &&
      (err.message === 'Microphone admission denied: busy' ||
        err.message === 'Microphone admission denied: meeting_reserved')
    try {
      try {
        acquired = await acquire({ audio: audioConstraint }, abortController.signal, onDeviceChange)
      } catch (firstErr) {
        lastAcquireErr = firstErr
        if (!isStillStarting() || isBusyOrReserved(firstErr)) throw firstErr
        // If OS permission accept or Bluetooth HFP switch fired devicechange during startup,
        // wait briefly for Chromium's audio device list to settle before retrying.
        if (isTransientAdmissionFailure(firstErr)) {
          await waitRetry(120, abortController.signal)
          if (!isStillStarting()) throw firstErr
        }
        try {
          // Disconnected/stale deviceId, strict channelCount, or settled startup devicechange: retry with default mic.
          acquired = await acquire({ audio: true }, abortController.signal, onDeviceChange)
        } catch (secondErr) {
          lastAcquireErr = secondErr
          if (!isStillStarting() || isBusyOrReserved(secondErr)) throw secondErr
          // Self-healing OS permission contingency (macOS TCC not-determined or freshly re-signed app):
          // prompt OS microphone access once, wait for device graph settle if transient, then retry cleanly.
          const perms = await requestMicPermission().catch(() => null)
          if (perms?.microphone === 'denied') throw secondErr
          if (isTransientAdmissionFailure(secondErr)) {
            await waitRetry(120, abortController.signal)
          }
          if (!isStillStarting()) throw secondErr
          acquired = await acquire({ audio: true }, abortController.signal, onDeviceChange)
        }
      }
    } catch (finalErr) {
      const err = finalErr ?? lastAcquireErr
      if (phase.kind !== 'starting' || phase.runId !== currentRun) return
      if (err instanceof Error && err.message === 'Microphone admission denied: meeting_reserved') {
        emitTemporaryError('Microphone is in use by your live meeting.')
      } else if (err instanceof Error && err.message === 'Microphone admission denied: busy') {
        emitTemporaryError('Microphone is already in use.')
      } else {
        emitTemporaryError('Microphone unavailable. Check microphone permission.')
      }
      return
    }

    const acquiredStream = acquired.stream
    const acquiredAdmission = acquired.admission ?? null

    if (phase.kind !== 'starting' || phase.runId !== currentRun || acquiredAdmission?.revoked) {
      if (phase.kind === 'starting' && phase.runId === currentRun) phase = { kind: 'idle' }
      stopMediaTracks(acquiredStream)
      if (acquiredAdmission) void Promise.resolve(acquiredAdmission.release()).catch(() => undefined)
      return
    }

    let createdCtx: BarSpeakAudioContext | null = null
    try {
      const createAudioContext = deps.createAudioContext ?? defaultCreateAudioContext
      const ctx = createAudioContext()
      createdCtx = ctx
      // Electron/Chromium may start AudioContext suspended after an async getUserMedia boundary;
      // resume explicitly so onaudioprocess always fires and never records 0 samples silently.
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await Promise.resolve(ctx.resume())
      }
      if (phase.kind !== 'starting' || phase.runId !== currentRun || acquiredAdmission?.revoked) {
        if (phase.kind === 'starting' && phase.runId === currentRun) phase = { kind: 'idle' }
        stopMediaTracks(acquiredStream)
        if (acquiredAdmission) void Promise.resolve(acquiredAdmission.release()).catch(() => undefined)
        closeAudioContext(ctx)
        return
      }
      const src = ctx.createMediaStreamSource(acquiredStream)
      const proc = ctx.createScriptProcessor(4096, 1, 1)
      const rate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : BAR_SPEAK_TARGET_SAMPLE_RATE
      const maxRawSamples = Math.max(1, Math.ceil((rate * maxDurationMs) / 1000))

      stream = acquiredStream
      admission = acquiredAdmission
      if (acquiredAdmission && typeof acquiredAdmission.onRevoke === 'function') {
        unsubRevoke = acquiredAdmission.onRevoke(() => {
          if (isDisposed() || currentRun !== runId) return
          if (deps.segmentMs && phase.kind === 'listening') void stop()
          else cancel()
        })
      }
      audioCtx = ctx
      sourceNode = src
      processorNode = proc
      sampleRate = rate
      startedAt = now()

      proc.onaudioprocess = (event): void => {
        if (phase.kind !== 'listening' || phase.runId !== currentRun) return
        try {
          const buf = event.inputBuffer
          if (
            !buf ||
            ('numberOfChannels' in buf && typeof buf.numberOfChannels === 'number' && buf.numberOfChannels < 1)
          ) {
            return
          }
          const channel = buf.getChannelData(0)
          if (!channel || channel.length === 0) return
          const remaining = maxRawSamples - capturedRawSamples
          if (remaining <= 0) {
            void stop()
            return
          }
          const slice = channel.length > remaining ? channel.subarray(0, remaining) : channel
          chunks.push(new Float32Array(slice))
          capturedRawSamples += slice.length
          pendingSamples += slice.length
          if (capturedRawSamples >= maxRawSamples) {
            void stop()
          } else if (deps.segmentMs && pendingSamples >= (rate * deps.segmentMs) / 1000) {
            cutSegment(currentRun)
          }
        } catch {
          /* Bluetooth hands-free 0-channel or detached AudioBuffer frame: skip without crashing */
        }
      }

      src.connect(proc)
      // Route through a muted gain node (as MicLevelMeter does) so the graph runs without playing the mic.
      const sink = typeof ctx.createGain === 'function' ? ctx.createGain() : null
      if (sink) {
        sink.gain.value = 0
        proc.connect(sink)
        sink.connect(ctx.destination)
        sinkNode = sink
      } else {
        proc.connect(ctx.destination)
      }
      transition({ kind: 'listening', runId: currentRun, partialInFlight: false }, null)
      schedulePartialPass(currentRun)
      if (choiceMissed(micDeviceId, acquiredStream.getTracks()[0])) deps.onMicNotice?.(MIC_NOTICES.missing)
      if (devicesMoved) void followDevices()

      autoStopTimer = setTimer(() => {
        autoStopTimer = null
        if (phase.kind === 'listening' && phase.runId === currentRun) {
          void stop()
        }
      }, maxDurationMs)
    } catch {
      if (createdCtx && createdCtx !== audioCtx) closeAudioContext(createdCtx)
      stopMediaTracks(acquiredStream)
      if (acquiredAdmission && acquiredAdmission !== admission) {
        void Promise.resolve(acquiredAdmission.release()).catch(() => undefined)
      }
      releaseCaptureResources()
      if (phase.kind === 'starting' && phase.runId === currentRun) {
        emitTemporaryError('Could not start microphone capture.')
      }
    }
  }

  const decodeSamples = async (
    samples: Float32Array,
    partial: boolean,
    currentRun: number
  ): Promise<{ text: string; hadError: boolean; unavailable: boolean }> => {
    const ordered = speechEngines(deps, samples, startedAt, partial)

    if (ordered.length === 0) return { text: '', hadError: false, unavailable: true }

    let text = ''
    let hadError = false
    // Stop was pressed, or a live preview took too long. The engine did not fail, so no other one gets a turn: the
    // speech process holds one model at a time and would load that one in place of the chosen one.
    let givenUp = false
    const finalMs = deps.segmentMs ? PIECE_DECODE_TIMEOUT_MS : FINAL_DECODE_TIMEOUT_MS
    const timeoutMs = partial ? PARTIAL_DECODE_TIMEOUT_MS : finalMs
    const runBounded = (run: () => Promise<SpeakFeedReply>): Promise<SpeakFeedReply> =>
      new Promise<SpeakFeedReply>((resolve, reject) => {
        let settled = false
        const finish = (cb: () => void): void => {
          if (settled) return
          settled = true
          clearTimer(timer)
          if (abortDecode === onAbort) abortDecode = null
          cb()
        }
        const onAbort = (): void => {
          givenUp = true
          finish(() => reject(new Error('Speech decode cancelled.')))
        }
        const onTimeout = (): void => {
          givenUp = partial
          finish(() => reject(new Error('Speech decode timed out.')))
        }
        const timer = setTimer(onTimeout, timeoutMs)
        abortDecode = onAbort
        try {
          run().then(
            (v) => finish(() => resolve(v)),
            (e) => finish(() => reject(e))
          )
        } catch (e) {
          finish(() => reject(e))
        }
      })
    for (const engine of ordered) {
      try {
        const reply = await runBounded(engine.run)
        if (isDisposed() || currentRun !== runId) return { text: '', hadError: false, unavailable: false }
        const candidate = extractSpeakFeedText(reply)
        if (candidate) {
          text = candidate
          break
        }
        if (reply !== null && typeof reply === 'object') break
      } catch {
        if (givenUp || isDisposed() || currentRun !== runId) return { text: '', hadError: false, unavailable: false }
        hadError = true
      }
    }
    return { text, hadError, unavailable: false }
  }

  const createPieces = (currentRun: number): ReturnType<typeof createMemoPieces> =>
    createMemoPieces(
      async (samples) => {
        const { text, hadError, unavailable } = await decodeSamples(samples, false, currentRun)
        return { text, failed: hadError || unavailable }
      },
      () => !isDisposed() && currentRun === runId
    )

  const followDevices = createMicFollower<BarSpeakMediaStream>({
    current: () => (phase.kind === 'listening' ? stream : null),
    list: deps.listMics ?? listMicrophones,
    openDefault: () => (deps.getUserMedia ?? defaultGetUserMedia)({ audio: { channelCount: 1 } }),
    swap: (next) => {
      const source = audioCtx!.createMediaStreamSource(next)
      source.connect(processorNode!)
      disconnectNode(sourceNode)
      stopMediaTracks(stream)
      sourceNode = source
      stream = next
    },
    discard: stopMediaTracks,
    moved: () => deps.onMicNotice?.(MIC_NOTICES.moved),
    lost: () => {
      deps.onMicNotice?.(MIC_NOTICES.lost)
      void stop()
    }
  })

  const cutSegment = (currentRun: number): void => {
    const raw = mergeChunks(chunks, pendingSamples)
    const cut = quietestCut(raw, sampleRate)
    chunks = [raw.slice(cut)]
    pendingSamples = raw.length - cut
    pieces?.add(downsampleTo16kMono(raw.subarray(0, cut), sampleRate))
  }

  const finishSegmented = async (currentRun: number, tail: Float32Array): Promise<string> => {
    const memo = pieces!
    if (tail.length > 0) memo.add(tail)
    transition({ kind: 'transcribing', runId: currentRun }, null)
    const { text, missing } = await memo.finish()
    if (!isTranscribingRun(currentRun)) return ''
    if (!text) {
      emitTemporaryError(missing ? 'Could not transcribe speech. Try again.' : 'No speech detected. Try again.')
      return ''
    }
    if (missing) deps.onIncomplete?.()
    return commitTranscript(text)
  }

  const schedulePartialPass = (currentRun: number): void => {
    if (!deps.onPartialTranscript || phase.kind !== 'listening' || phase.runId !== currentRun) return
    if (partialTimer !== null) {
      clearTimer(partialTimer)
      partialTimer = null
    }
    partialTimer = setTimer(() => {
      partialTimer = null
      if (phase.kind !== 'listening' || phase.runId !== currentRun) return
      const minNewSamples = Math.max(1, Math.floor(sampleRate * 0.25))
      if (phase.partialInFlight || capturedRawSamples - lastPartialDecodedSamples < minNewSamples) {
        schedulePartialPass(currentRun)
        return
      }
      const snapshotCount = capturedRawSamples
      const maxRawSamples = Math.max(1, Math.ceil((sampleRate * maxDurationMs) / 1000))
      const raw = mergeChunks(chunks, maxRawSamples)
      const samples = downsampleTo16kMono(raw, sampleRate)
      if (samples.length < BAR_SPEAK_TARGET_SAMPLE_RATE * 0.25) {
        schedulePartialPass(currentRun)
        return
      }
      phase.partialInFlight = true
      void decodeSamples(samples, true, currentRun)
        .then(({ text }) => {
          if (phase.kind !== 'listening' || phase.runId !== currentRun) return
          phase.partialInFlight = false
          lastPartialDecodedSamples = snapshotCount
          if (text && text !== lastPartialText) {
            lastPartialText = text
            deps.onPartialTranscript?.(text)
          }
          schedulePartialPass(currentRun)
        })
        .catch(() => {
          if (phase.kind !== 'listening' || phase.runId !== currentRun) return
          phase.partialInFlight = false
          schedulePartialPass(currentRun)
        })
    }, partialIntervalMs)
  }

  const commitTranscript = (text: string): string => {
    if (phase.kind === 'disposed') return text
    // Mark idle internally before onTranscript (prevents re-entrant stop errors),
    // then notify onStateChange('idle') after so callers do not clear base input early.
    phase = { kind: 'idle' }
    deps.onTranscript(text)
    if (phase.kind === 'idle') deps.onStateChange('idle', null)
    return text
  }

  const stop = async (): Promise<string> => {
    if (phase.kind !== 'listening') return ''
    const currentRun = phase.runId
    const capturedRate = sampleRate
    const maxRawSamples = Math.max(1, Math.ceil((capturedRate * maxDurationMs) / 1000))
    const raw = mergeChunks(chunks, maxRawSamples)
    const liveText = lastPartialText
    const liveDecodedSamples = lastPartialDecodedSamples
    chunks = []
    capturedRawSamples = 0
    lastPartialDecodedSamples = 0
    lastPartialText = ''
    // Cancel any in-flight partial decode and release microphone/AudioContext immediately.
    if (!deps.segmentMs) abortDecode?.()
    releaseCaptureResources()
    const samples = downsampleTo16kMono(raw, capturedRate)
    if (deps.segmentMs) return finishSegmented(currentRun, samples)
    if (samples.length === 0) {
      if (liveText) return commitTranscript(liveText)
      emitTemporaryError('No speech captured. Try again.')
      return ''
    }
    // If live streaming already decoded up to the end of the utterance, commit immediately with zero loading lag.
    if (deps.onPartialTranscript && liveText && raw.length - liveDecodedSamples < capturedRate * 0.2) {
      return commitTranscript(liveText)
    }
    transition({ kind: 'transcribing', runId: currentRun }, null)
    const { text: decoded, hadError, unavailable } = await decodeSamples(samples, false, currentRun)
    if (!isTranscribingRun(currentRun)) return ''
    if (unavailable) {
      emitTemporaryError('Speech engine is unavailable.')
      return ''
    }
    const finalText = decoded || liveText
    if (!finalText) {
      emitTemporaryError(hadError ? 'Could not transcribe speech. Try again.' : 'No speech detected. Try again.')
      return ''
    }
    return commitTranscript(finalText)
  }

  const toggle = async (): Promise<void> => {
    if (phase.kind === 'disposed') return
    if (phase.kind === 'listening') {
      await stop()
    } else if (phase.kind === 'starting' || phase.kind === 'transcribing') {
      // Second click while mic is still opening or speech is transcribing cancels cleanly.
      cancel()
    } else {
      await start()
    }
  }

  const cancel = (): void => {
    if (phase.kind === 'disposed') return
    const wasPubliclyNonIdle = phase.kind === 'listening' || phase.kind === 'transcribing' || phase.kind === 'error'
    runId += 1
    chunks = []
    capturedRawSamples = 0
    clearTimers()
    releaseCaptureResources()
    if (wasPubliclyNonIdle) {
      transition({ kind: 'idle' }, null)
    } else {
      phase = { kind: 'idle' }
    }
  }

  const dispose = (): void => {
    if (phase.kind === 'disposed') return
    runId += 1
    chunks = []
    capturedRawSamples = 0
    clearTimers()
    releaseCaptureResources()
    phase = { kind: 'disposed' }
  }

  return {
    getState: publicState,
    start,
    stop,
    toggle,
    cancel,
    dispose
  }
}
