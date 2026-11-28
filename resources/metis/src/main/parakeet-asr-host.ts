/**
 * Utility-process boundary for Parakeet. The sherpa native addon and its ONNX
 * weights live only in this process, isolated from both Electron's main loop
 * and the Whisper/transformers native runtime.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { cpus, freemem, totalmem } from 'node:os'
import { createHotwordController, type HotwordRecognizer } from './parakeet-hotwords-gate'
import { isFaintAudioHallucination } from '../shared/faint-transcript-filter'
import { applyTermCorrector, compileTermCorrector, type TermCorrector } from '../shared/asr-term-corrector'
import { asrThreadsForCpu, listeningAsrThreads, marketedRamGB } from '../shared/device-budget'

const SAMPLE_RATE = 16_000
const MAX_SAMPLES = SAMPLE_RATE * 30
/** A chunk at or above this RMS holds audible sound, so an empty decode of it is suspect. */
const AUDIBLE_RMS = 0.005
/** Shorter chunks are not retried: too little audio for padding to change the outcome. */
const RETRY_MIN_SAMPLES = SAMPLE_RATE * 0.3
const RETRY_PAD_SAMPLES = Math.round(SAMPLE_RATE * 0.6)
/** Silence appended to every window so the last word has trailing context. Head padding measured worse. */
const TAIL_PAD_SAMPLES = Math.round(SAMPLE_RATE * 0.5)
/**
 * Some windows that start mid-word decode to nothing even with padding (about 4% of live windows on read speech),
 * and removing the first 0.1 to 0.4 s brings the words back. Only a window this long that is audible and empty
 * is retried this way; a short one is more likely real silence or a stray syllable.
 */
const HEAD_TRIM_MIN_SAMPLES = Math.round(SAMPLE_RATE * 2.5)
const HEAD_TRIMS_SEC = [0.1, 0.2, 0.3, 0.4]

/** Decode threads: three quarters of the cores, at least 1 and at most 4, so capture and UI keep headroom. */
export function parakeetThreadCount(cpuCount: number = cpus().length): number {
  return asrThreadsForCpu(cpuCount)
}

function rmsOf(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)
}

interface ModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

type HostRequest =
  | { type: 'probe'; id: string }
  | { type: 'warmup'; id: string; files: ModelFiles }
  | {
      type: 'transcribe'
      id: string
      files: ModelFiles
      pcm: ArrayBuffer
      vocabulary?: string[]
    }

export interface ParakeetHostPort {
  on(event: 'message', listener: (event: { data?: unknown } | unknown) => void): unknown
  postMessage(message: Record<string, unknown>): void
  start?(): void
}

interface HostDependencies {
  loadSherpa?: () => any
  logError?: (...args: unknown[]) => void
  ram?: { totalmem: () => number; freemem: () => number }
  createHotwordRecognizer?: (files: ModelFiles, lines: string) => HotwordRecognizer
  idleMs?: number
  scheduleIdle?: (fn: () => void, ms: number) => unknown
  clearIdle?: (timer: unknown) => void
}

function defaultLoadSherpa(): any {
  // Kept inside the utility-process entry: the parent bundle must never load
  // sherpa or its platform ONNX runtime.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('sherpa-onnx-node')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validFiles(value: unknown): value is ModelFiles {
  if (!value || typeof value !== 'object') return false
  const files = value as Partial<ModelFiles>
  return [files.encoder, files.decoder, files.joiner, files.tokens].every(
    (file) => typeof file === 'string' && file.length > 0
  )
}

export function attachParakeetHost(port: ParakeetHostPort, dependencies: HostDependencies = {}): void {
  const loadSherpa = dependencies.loadSherpa ?? defaultLoadSherpa
  const logError = dependencies.logError ?? console.error
  const ram =
    dependencies.ram ??
    (dependencies.loadSherpa ? { totalmem: () => 0, freemem: () => 0 } : { totalmem, freemem })
  let sherpa: any | undefined
  let recognizer: any | null = null
  let recognizerKey: string | null = null
  let hotwordFiles: ModelFiles | null = null
  const hotwords = createHotwordController({
    ram,
    idleMs: dependencies.idleMs,
    schedule: dependencies.scheduleIdle,
    clearTimer: dependencies.clearIdle,
    createRecognizer: (lines) => {
      if (!hotwordFiles) throw new Error('Parakeet hotword files are not loaded.')
      if (dependencies.createHotwordRecognizer) return dependencies.createHotwordRecognizer(hotwordFiles, lines)
      return new (addon().OfflineRecognizer)(hotwordConfig(hotwordFiles, lines))
    }
  })
  let correctorKey = ''
  let corrector: TermCorrector | null = null
  let queue = Promise.resolve()

  function getTermCorrector(vocabulary: readonly string[]): TermCorrector {
    const key = vocabulary.join('\u0000')
    if (corrector && key === correctorKey) return corrector
    correctorKey = key
    corrector = compileTermCorrector(vocabulary)
    return corrector
  }

  function addon(): any {
    if (sherpa === undefined) sherpa = loadSherpa()
    return sherpa
  }

  function hotwordConfig(files: ModelFiles, lines: string): Record<string, unknown> {
    return {
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
        tokens: files.tokens,
        numThreads: parakeetThreadCount(),
        provider: 'cpu',
        modelType: 'nemo_transducer',
        debug: 0
      },
      decodingMethod: 'modified_beam_search',
      maxActivePaths: 4,
      hotwordsScore: 1.5,
      hotwordsBuf: lines
    }
  }

  function getRecognizer(files: ModelFiles): any {
    const key = JSON.stringify(files)
    if (recognizer) {
      if (recognizerKey !== key) throw new Error('Parakeet model files changed while the helper was active.')
      return recognizer
    }
    const native = addon()
    recognizer = new native.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
        tokens: files.tokens,
        numThreads: listeningAsrThreads(cpus().length, marketedRamGB(totalmem())),
        provider: 'cpu',
        modelType: 'nemo_transducer',
        debug: 0
      },
      decodingMethod: 'greedy_search'
    })
    recognizerKey = key
    return recognizer
  }

  async function handle(raw: unknown): Promise<void> {
    const request = raw as Partial<HostRequest>
    if (!request || typeof request !== 'object' || typeof request.id !== 'string') return
    try {
      if (request.type === 'probe') {
        addon()
        port.postMessage({ type: 'result', id: request.id })
        return
      }
      if ((request.type !== 'warmup' && request.type !== 'transcribe') || !validFiles(request.files)) {
        throw new Error('Invalid Parakeet request.')
      }
      if (request.type === 'warmup') {
        getRecognizer(request.files)
        port.postMessage({ type: 'result', id: request.id })
        return
      }
      const pcm = (request as Partial<{ pcm: ArrayBuffer }>).pcm
      if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
        throw new Error('Parakeet PCM must be an aligned Float32 buffer.')
      }
      const samples = new Float32Array(pcm)
      if (samples.length > MAX_SAMPLES) throw new Error('Parakeet PCM is too large.')
      for (const sample of samples) {
        if (!Number.isFinite(sample)) throw new Error('Parakeet PCM samples must be finite.')
      }
      // Always decode. Dropping non-speech windows here ate short dictation and command words.
      const rec = getRecognizer(request.files)
      const decode = async (input: Float32Array): Promise<string> => {
        const stream = rec.createStream()
        stream.acceptWaveform({ samples: input, sampleRate: SAMPLE_RATE })
        await rec.decodeAsync(stream)
        return String(rec.getResult(stream)?.text ?? '').trim()
      }
      const level = rmsOf(samples)
      const withTail = new Float32Array(samples.length + TAIL_PAD_SAMPLES)
      withTail.set(samples)
      let decoded = withTail
      let text = await decode(withTail)
      if (text === '' && level >= AUDIBLE_RMS && samples.length >= RETRY_MIN_SAMPLES) {
        // Audible but empty: the decoder can lose the last word at a hard edge. One padded retry, never a loop.
        const padded = new Float32Array(samples.length + RETRY_PAD_SAMPLES)
        padded.set(samples)
        text = await decode(padded)
        if (text !== '') decoded = padded
      }
      if (text === '' && level >= AUDIBLE_RMS && samples.length >= HEAD_TRIM_MIN_SAMPLES) {
        for (const seconds of HEAD_TRIMS_SEC) {
          const trimmed = samples.subarray(Math.round(SAMPLE_RATE * seconds))
          const padded = new Float32Array(trimmed.length + TAIL_PAD_SAMPLES)
          padded.set(trimmed)
          text = await decode(padded)
          if (text !== '') {
            decoded = padded
            break
          }
        }
      }
      const rawVocab = (request as Partial<{ vocabulary?: unknown }>).vocabulary
      const vocabulary = Array.isArray(rawVocab)
        ? rawVocab.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : []
      if (isFaintAudioHallucination(text, level, vocabulary)) text = ''
      if (text !== '' && vocabulary.length > 0) {
        hotwordFiles = request.files
        const redone = await hotwords.maybeRedecode(text, decoded, vocabulary)
        // The gate may keep the greedy text or an accepted beam line. Correct either one.
        text = applyTermCorrector(getTermCorrector(vocabulary), redone)
      }
      port.postMessage({ type: 'result', id: request.id, text })
    } catch (error) {
      const message = errorMessage(error)
      logError('[parakeet-asr-host]', message)
      port.postMessage({ type: 'error', id: request.id, message })
    }
  }

  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    queue = queue.then(() => handle(raw), () => handle(raw))
  })
  port.start?.()
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParakeetHostPort }).parentPort
if (parentPort) attachParakeetHost(parentPort)
