/**
 * Scores one buffer of 16 kHz mono PCM the way a meeting is re-read after Stop.
 *
 * `runCarefulPass` cuts the buffer with the production window builder (`vadWindowsFromPcm`, the same
 * state machine Listen's worklet runs). Each window is decoded by `attachParakeetHost`, the seam
 * `parakeetTranscribe` uses for Listen and for the careful pass. The recognizer is injected, so the
 * default suite never loads a model and never reads a fixture text file as the hypothesis.
 */
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CAREFUL_WINDOW_SEC, runCarefulPass } from '../../src/main/careful-pass-runner'
import { attachParakeetHost, type ParakeetHostPort } from '../../src/main/parakeet-asr-host'

const SAMPLE_RATE = 16_000

export interface SpokenWindowRecognizer {
  createStream(): {
    acceptWaveform(input: { samples: Float32Array; sampleRate?: number }): void
  }
  decodeAsync(stream: unknown): Promise<void>
  getResult(stream: unknown): { text?: string } | null | undefined
}

export interface FixtureScore {
  hypothesis: string
  /** Windows handed to the decode seam. Empty text still counts: the recognizer was asked. */
  windowsFed: number
}

interface ModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

const PLACEHOLDER_FILES: ModelFiles = {
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.int8.onnx',
  joiner: 'joiner.int8.onnx',
  tokens: 'tokens.txt'
}

export function liveModelFiles(dir: string): ModelFiles {
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.int8.onnx'),
    joiner: join(dir, 'joiner.int8.onnx'),
    tokens: join(dir, 'tokens.txt')
  }
}

export interface LiveAsrEnv {
  evalFlag?: string
  modelDir?: string
  perfModelDir?: string
}

/** Live scoring stays off unless the eval flag is exactly `1` and all four model files exist. */
export function resolveLiveAsrModelDir(env: LiveAsrEnv, exists: (path: string) => boolean): string | null {
  if (env.evalFlag !== '1') return null
  const dir = (env.modelDir || env.perfModelDir || '').trim()
  if (!dir) return null
  const files = liveModelFiles(dir)
  return Object.values(files).every((file) => exists(file)) ? dir : null
}

export function liveAsrModelDir(): string | null {
  return resolveLiveAsrModelDir(
    {
      evalFlag: process.env.ASKTOTO_ASR_EVAL,
      modelDir: process.env.ASKTOTO_ASR_MODEL_DIR,
      perfModelDir: process.env.METIS_PERF_MODEL_DIR
    },
    existsSync
  )
}

class Port extends EventEmitter implements ParakeetHostPort {
  readonly #waiting = new Map<string, (message: Record<string, unknown>) => void>()
  #next = 0

  postMessage(message: Record<string, unknown>): void {
    const id = String(message.id ?? '')
    const resolve = this.#waiting.get(id)
    if (!resolve) return
    this.#waiting.delete(id)
    resolve(message)
  }

  start(): void {}

  request(body: Record<string, unknown>): Promise<string> {
    const id = `asr-${this.#next}`
    this.#next += 1
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, (message) => {
        if (message.type === 'error') {
          reject(new Error(typeof message.message === 'string' ? message.message : 'Parakeet decode failed.'))
          return
        }
        resolve(String(message.text ?? '').trim())
      })
      this.emit('message', { data: { ...body, id } })
    })
  }
}

async function scoreThroughSeam(
  pcm: Float32Array,
  files: ModelFiles,
  attach: (port: Port) => void
): Promise<FixtureScore> {
  if (!(pcm instanceof Float32Array)) throw new Error('ASR fixture audio must be Float32 PCM.')
  const port = new Port()
  attach(port)
  let windowsFed = 0
  const result = await runCarefulPass({
    pcm,
    sampleRate: SAMPLE_RATE,
    startMs: 0,
    maxWindowSec: CAREFUL_WINDOW_SEC,
    transcribe: async (samples) => {
      windowsFed += 1
      // Copy the view. A subarray's own buffer is the whole slab, and the host decodes that buffer.
      const audio = new Float32Array(samples).buffer
      return port.request({ type: 'transcribe', files, pcm: audio })
    },
    power: () => ({ onBattery: false }),
    yieldToUi: async () => {}
  })
  return {
    hypothesis: result.windows.map((window) => window.text).join(' '),
    windowsFed
  }
}

export async function scoreFixtureAudio(
  pcm: Float32Array,
  Recognizer: new (config: unknown) => SpokenWindowRecognizer
): Promise<FixtureScore> {
  return scoreThroughSeam(pcm, PLACEHOLDER_FILES, (port) => {
    attachParakeetHost(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer }),
      // The thrown error still fails the window. The suite asserts that; it does not need a log line.
      logError: () => undefined
    })
  })
}

export async function scoreFixtureWithLiveModel(pcm: Float32Array, modelDir: string): Promise<FixtureScore> {
  const files = liveModelFiles(modelDir)
  if (!Object.values(files).every((file) => existsSync(file))) {
    throw new Error('Parakeet model directory is incomplete.')
  }
  return scoreThroughSeam(pcm, files, (port) => {
    attachParakeetHost(port)
  })
}
