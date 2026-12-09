/**
 * Utility-process boundary for Parakeet. The sherpa native addon and its ONNX
 * weights live only in this process, isolated from both Electron's main loop
 * and the Whisper/transformers native runtime.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { cpus, freemem, totalmem } from 'node:os'
import { dirname } from 'node:path'
import { applyAsrNoiseFront } from '../shared/asr-noise-front'
import { applyTermCorrector, compileTermCorrector, type TermCorrector } from '../shared/asr-term-corrector'
import { isFaintAudioHallucination } from '../shared/faint-transcript-filter'
import { cohereIsoLanguageCode, evaluateCohereHardware } from '../shared/cohere-device-tier'
import { asrThreadsForCpu, listeningAsrThreads, marketedRamGB } from '../shared/device-budget'
import { selectHardwareSpeechProfile } from '../shared/speech-hardware-tier'
import { whisperIsoLanguageCode } from '../shared/whisper-device-tier'
import {
  PARAKEET_TAIL_PAD_SECONDS,
  cohereSherpaRecognizerConfig,
  parakeetRecognizerConfig,
  whisperSherpaRecognizerConfig,
  type CohereSherpaModelFiles,
  type ParakeetModelFiles,
  type WhisperSherpaModelFiles
} from './parakeet-decode-config'
import { parakeetDecodeConfig } from './parakeet-hotwords'
import { createSileroVadGate, probeSileroVadModelPath, type SileroVadGate } from './silero-vad-gate'
import { computeSherpaEmbeddingInProcess, warmupSherpaEmbeddingInProcess } from './speaker-embed-sherpa'

const SAMPLE_RATE = 16_000
const MAX_SAMPLES = SAMPLE_RATE * 30
/** A chunk at or above this RMS holds audible sound, so an empty decode of it is suspect. */
const AUDIBLE_RMS = 0.005
/** Shorter chunks are not retried: too little audio for padding to change the outcome. */
const RETRY_MIN_SAMPLES = SAMPLE_RATE * 0.3
const RETRY_PAD_SAMPLES = Math.round(SAMPLE_RATE * 0.6)
/** Silence appended to every window so the last word has trailing context. Head padding measured worse. */
const TAIL_PAD_SAMPLES = Math.round(SAMPLE_RATE * PARAKEET_TAIL_PAD_SECONDS)
/**
 * Some windows that start mid-word decode to nothing even with padding (about 4% of live windows on read speech),
 * and removing the first 0.1 to 0.4 s brings the words back. Only a window this long that is audible and empty
 * is retried this way; a short one is more likely real silence or a stray syllable.
 */
const HEAD_TRIM_MIN_SAMPLES = Math.round(SAMPLE_RATE * 2.5)

/** Strip Windows \\?\ verbatim prefix when below MAX_PATH so sherpa-onnx/ONNX Runtime resolve external .onnx.data. */
function normalizeNativePath(p: string): string {
  if (process.platform !== 'win32') return p
  if (p.startsWith('\\\\?\\UNC\\')) {
    const plain = `\\\\${p.slice(8)}`
    return plain.length < 260 ? plain : p
  }
  if (p.startsWith('\\\\?\\')) {
    const plain = p.slice(4)
    return plain.length < 260 ? plain : p
  }
  return p
}

function normalizeModelFiles<T extends object>(files: T): T {
  const out = { ...files } as Record<string, unknown>
  for (const key of ['encoder', 'decoder', 'joiner', 'tokens']) {
    if (typeof out[key] === 'string') out[key] = normalizeNativePath(out[key] as string)
  }
  return out as unknown as T
}
const HEAD_TRIMS_SEC = [0.1, 0.2, 0.3, 0.4]
/** Blank-step bias from the synthetic bench. Greedy stays; beam and edge overlap measured worse. */
export const PARAKEET_BLANK_PENALTY = 0.5

/** Decode threads: three quarters of the cores, at least 1 and at most 4, so capture and UI keep headroom. */
export function parakeetThreadCount(cpuCount: number = cpus().length): number {
  return asrThreadsForCpu(cpuCount)
}

/**
 * Estimate available memory for ASR thread sizing. On macOS, os.freemem() excludes inactive and
 * purgeable file cache and regularly reports < 1 GB on healthy 16-32 GB Macs, which would
 * otherwise throttle ASR from 4 threads down to 2.
 */
function hostAvailableMemoryBytes(totalMem: number): number {
  return process.platform === 'darwin' ? Math.floor(totalMem * 0.5) : freemem()
}

function rmsOf(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)
}

type ModelFiles = ParakeetModelFiles | WhisperSherpaModelFiles | CohereSherpaModelFiles

function isWhisperFiles(files: ModelFiles): files is WhisperSherpaModelFiles {
  return 'kind' in files && files.kind === 'whisper'
}

function isCohereFiles(files: ModelFiles): files is CohereSherpaModelFiles {
  return 'kind' in files && files.kind === 'cohere'
}

/** `language` is accepted and ignored: this offline recognizer does not change its transcript for a language tag. */
type HostRequest =
  | { type: 'probe'; id: string }
  | { type: 'speaker-warmup'; id: string; model: string }
  | { type: 'speaker-embed'; id: string; model: string; pcm: ArrayBuffer }
  | { type: 'warmup'; id: string; files: ModelFiles; vocabulary?: string[]; language?: string }
  | {
      type: 'transcribe'
      id: string
      files: ModelFiles
      pcm: ArrayBuffer
      vocabulary?: string[]
      language?: string
      priority?: string
    }

export interface ParakeetHostPort {
  on(event: 'message', listener: (event: { data?: unknown } | unknown) => void): unknown
  postMessage(message: Record<string, unknown>): void
  start?(): void
}

const VAD_REPROBE_INTERVAL_MS = 30_000

interface HostDependencies {
  loadSherpa?: () => any
  vadGate?: SileroVadGate
  probeVadModelPath?: (extraDirs?: readonly string[]) => Promise<string | null>
  now?: () => number
  logError?: (...args: unknown[]) => void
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
  const record = value as Record<string, unknown>
  if (record.kind === 'whisper' || record.kind === 'cohere') {
    return [record.encoder, record.decoder, record.tokens].every((file) => typeof file === 'string' && file.length > 0)
  }
  return [record.encoder, record.decoder, record.joiner, record.tokens].every(
    (file) => typeof file === 'string' && file.length > 0
  )
}

export function attachParakeetHost(port: ParakeetHostPort, dependencies: HostDependencies = {}): void {
  const loadSherpa = dependencies.loadSherpa ?? defaultLoadSherpa
  const logError = dependencies.logError ?? console.error
  const probeVadModelPath =
    dependencies.probeVadModelPath ??
    ((extraDirs?: readonly string[]) => probeSileroVadModelPath(undefined, undefined, extraDirs))
  const now = dependencies.now ?? Date.now
  let sherpa: any | undefined
  let recognizer: any | null = null
  let recognizerKey: string | null = null
  let recognizerLanguage: string | null = null
  let correctorKey = ''
  let corrector: TermCorrector | null = null
  let vadGate: SileroVadGate | null = dependencies.vadGate ?? null
  let vadGateModelPath: string | null = dependencies.vadGate ? '<injected>' : null
  let lastVadProbeAt = 0
  let lastVadProbeDir: string | null = null
  const dictationQueue: unknown[] = []
  const liveQueue: unknown[] = []
  let pumping = false
  let chain: Promise<void> = Promise.resolve()

  async function getVadGate(files: ModelFiles): Promise<SileroVadGate> {
    if (vadGate && vadGateModelPath !== null) return vadGate
    const encoderDir = dirname(files.encoder)
    const currentNow = now()
    if (vadGate && encoderDir === lastVadProbeDir && currentNow - lastVadProbeAt < VAD_REPROBE_INTERVAL_MS) {
      return vadGate
    }
    lastVadProbeAt = currentNow
    lastVadProbeDir = encoderDir
    const modelPath = await probeVadModelPath([encoderDir])
    vadGateModelPath = modelPath
    vadGate = createSileroVadGate({
      modelPath,
      loadSherpa: addon,
      log: (message) => logError('[parakeet-asr-host]', message)
    })
    return vadGate
  }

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

  function requestVocabulary(request: Partial<HostRequest>): string[] {
    const raw = (request as Partial<{ vocabulary?: unknown }>).vocabulary
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  }

  function getRecognizer(files: ModelFiles, decodingMethod: 'greedy_search', language?: string): any {
    if (isCohereFiles(files)) {
      const isoLang = cohereIsoLanguageCode(language ?? files.language)
      const key = `cohere:${files.encoder}:${files.decoder}:${files.tokens}`
      if (recognizer && recognizerKey === key && recognizerLanguage === isoLang) {
        return recognizer
      }
      if (recognizer && recognizerKey !== key) {
        throw new Error('Parakeet model files changed while the helper was active.')
      }
      const totalMem = totalmem()
      const threads = evaluateCohereHardware({
        totalMemoryBytes: totalMem,
        availableMemoryBytes: hostAvailableMemoryBytes(totalMem),
        cpuCores: cpus().length,
        arch: process.arch,
        platform: process.platform
      }).threads
      const config = cohereSherpaRecognizerConfig(normalizeModelFiles(files), threads, isoLang)
      if (recognizer) {
        if (typeof recognizer.setConfig === 'function') {
          recognizer.setConfig(config)
        } else {
          try {
            recognizer.free?.()
          } catch {
            /* best effort native release */
          }
          const native = addon()
          recognizer = new native.OfflineRecognizer(config)
        }
        recognizerLanguage = isoLang
        return recognizer
      }
      const native = addon()
      recognizer = new native.OfflineRecognizer(config)
      recognizerKey = key
      recognizerLanguage = isoLang
      return recognizer
    }
    if (isWhisperFiles(files)) {
      const isoLang = whisperIsoLanguageCode(language ?? files.language)
      const key = `whisper:${files.encoder}:${files.decoder}:${files.tokens}`
      // Fast path: return cached recognizer immediately without calling os.cpus()/totalmem()/freemem() per utterance.
      if (recognizer && recognizerKey === key && recognizerLanguage === isoLang) {
        return recognizer
      }
      if (recognizer && recognizerKey !== key) {
        throw new Error('Parakeet model files changed while the helper was active.')
      }
      const totalMem = totalmem()
      const hwThreads = selectHardwareSpeechProfile({
        totalMemoryBytes: totalMem,
        availableMemoryBytes: hostAvailableMemoryBytes(totalMem),
        cpuCores: cpus().length,
        arch: process.arch,
        platform: process.platform
      }).asrThreads
      const threads = Math.min(listeningAsrThreads(cpus().length, marketedRamGB(totalmem())), hwThreads)
      const config = whisperSherpaRecognizerConfig(normalizeModelFiles(files), threads, isoLang)
      if (recognizer) {
        if (typeof recognizer.setConfig === 'function') {
          recognizer.setConfig(config)
        } else {
          // Free the previous Whisper native ONNX arena before allocating the replacement on language switch.
          try {
            recognizer.free?.()
          } catch {
            /* best effort native release */
          }
          const native = addon()
          recognizer = new native.OfflineRecognizer(config)
        }
        recognizerLanguage = isoLang
        return recognizer
      }
      const native = addon()
      recognizer = new native.OfflineRecognizer(config)
      recognizerKey = key
      recognizerLanguage = isoLang
      return recognizer
    }
    const key = JSON.stringify(files)
    if (recognizer) {
      if (recognizerKey !== key) throw new Error('Parakeet model files changed while the helper was active.')
      return recognizer
    }
    const native = addon()
    const totalMem = totalmem()
    const hwThreads = selectHardwareSpeechProfile({
      totalMemoryBytes: totalMem,
      availableMemoryBytes: hostAvailableMemoryBytes(totalMem),
      cpuCores: cpus().length,
      arch: process.arch,
      platform: process.platform
    }).asrThreads
    const threads = Math.min(listeningAsrThreads(cpus().length, marketedRamGB(totalMem)), hwThreads)
    recognizer = new native.OfflineRecognizer({
      ...parakeetRecognizerConfig(normalizeModelFiles(files), threads),
      decodingMethod,
      blankPenalty: PARAKEET_BLANK_PENALTY
    })
    recognizerKey = key
    recognizerLanguage = null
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
      if (request.type === 'speaker-warmup') {
        if (typeof request.model !== 'string' || !request.model.trim()) throw new Error('Invalid speaker model path.')
        warmupSherpaEmbeddingInProcess(addon(), request.model)
        port.postMessage({ type: 'result', id: request.id })
        return
      }
      if (request.type === 'speaker-embed') {
        if (typeof request.model !== 'string' || !request.model.trim()) throw new Error('Invalid speaker model path.')
        const embedding = await computeSherpaEmbeddingInProcess(addon(), request.model, request.pcm as ArrayBuffer)
        port.postMessage({ type: 'result', id: request.id, embedding })
        return
      }
      if ((request.type !== 'warmup' && request.type !== 'transcribe') || !validFiles(request.files)) {
        throw new Error('Invalid Parakeet request.')
      }
      const vocabulary = requestVocabulary(request)
      const decodingMethod =
        isWhisperFiles(request.files) || isCohereFiles(request.files)
          ? ('greedy_search' as const)
          : (await parakeetDecodeConfig(request.files.tokens, vocabulary, request.language)).decodingMethod
      if (request.type === 'warmup') {
        getRecognizer(request.files, decodingMethod, request.language)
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
      const gate = await getVadGate(request.files)
      const priority = (request as { priority?: unknown }).priority
      const vadResult = gate.analyze(samples, { priority: typeof priority === 'string' ? priority : undefined })
      if (!vadResult.hasSpeech) {
        port.postMessage({ type: 'result', id: request.id, text: '' })
        return
      }
      const activeSamples = vadResult.samples
      // Always decode speech and bypassed windows (dictation and short windows never drop here).
      const rec = getRecognizer(request.files, decodingMethod, request.language)
      const decode = async (input: Float32Array): Promise<string> => {
        const stream = rec.createStream()
        stream.acceptWaveform({ samples: input, sampleRate: SAMPLE_RATE })
        await rec.decodeAsync(stream)
        return String(rec.getResult(stream)?.text ?? '').trim()
      }
      const level = rmsOf(activeSamples)
      // Gate before the tail pad. A pad of zeros would look like a quiet bed and skip a loud one.
      // A quiet bed returns the same buffer, so clean windows stay byte-identical into the decoder.
      const prepared = applyAsrNoiseFront(activeSamples)
      const withTail = new Float32Array(prepared.length + TAIL_PAD_SAMPLES)
      withTail.set(prepared)
      let text = await decode(withTail)
      if (text === '' && level >= AUDIBLE_RMS && activeSamples.length >= RETRY_MIN_SAMPLES) {
        // Audible but empty: the decoder can lose the last word at a hard edge. One padded retry, never a loop.
        const padded = new Float32Array(prepared.length + RETRY_PAD_SAMPLES)
        padded.set(prepared)
        text = await decode(padded)
      }
      if (text === '' && level >= AUDIBLE_RMS && activeSamples.length >= HEAD_TRIM_MIN_SAMPLES) {
        for (const seconds of HEAD_TRIMS_SEC) {
          const trimmed = prepared.subarray(Math.round(SAMPLE_RATE * seconds))
          const padded = new Float32Array(trimmed.length + TAIL_PAD_SAMPLES)
          padded.set(trimmed)
          text = await decode(padded)
          if (text !== '') break
        }
      }
      if (isFaintAudioHallucination(text, level, vocabulary)) text = ''
      if (text !== '' && vocabulary.length > 0) {
        text = applyTermCorrector(getTermCorrector(vocabulary), text)
      }
      port.postMessage({ type: 'result', id: request.id, text })
    } catch (error) {
      const message = errorMessage(error)
      logError('[parakeet-asr-host]', message)
      port.postMessage({ type: 'error', id: request.id, message })
    }
  }

  function enqueue(raw: unknown): void {
    const priority = raw && typeof raw === 'object' ? (raw as { priority?: unknown }).priority : undefined
    if (priority === 'dictation') dictationQueue.push(raw)
    else liveQueue.push(raw)
    if (pumping) return
    pumping = true
    chain = chain.then(drain, drain)
  }

  function drain(): Promise<void> {
    const next = dictationQueue.shift() ?? liveQueue.shift()
    if (!next) {
      pumping = false
      if (dictationQueue.length > 0 || liveQueue.length > 0) {
        pumping = true
        chain = chain.then(drain, drain)
      }
      return Promise.resolve()
    }
    return handle(next).then(drain, drain)
  }

  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    enqueue(raw)
  })
  port.start?.()
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParakeetHostPort }).parentPort
if (parentPort) attachParakeetHost(parentPort)
