/**
 * Headless call into the product decoder.
 * The worker is attachParakeetHost. Windows come from runCarefulPass.
 * Each window passes the silence gate, then the same cleanup the saved transcript uses.
 */
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { resolveFrenchLanguageHint } from '../../src/shared/asr-decode-bias'
import { applyTermCorrector, BUILTIN_TERMS, compileTermCorrector } from '../../src/shared/asr-term-corrector'
import { applyTranscriptPostPass } from '../../src/shared/transcript-post-pass'
import { collapseRepeatedPhrase, isNonSpeechLine } from '../../src/shared/transcript-filter'
import { isSilentChunk } from '../../src/main/silence-gate'
import { CAREFUL_WINDOW_SEC, runCarefulPass } from '../../src/main/careful-pass-runner'
import { attachParakeetHost, type ParakeetHostPort } from '../../src/main/parakeet-asr-host'

const SAMPLE_RATE = 16_000
const corrector = compileTermCorrector()

export const PRODUCT_STEPS = [
  'attachParakeetHost',
  'runCarefulPass',
  'isSilentChunk',
  'isNonSpeechLine',
  'collapseRepeatedPhrase',
  'applyTermCorrector'
] as const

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
    const id = `bench-${this.#next}`
    this.#next += 1
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, (message) => {
        if (message.type === 'error') {
          const raw = typeof message.message === 'string' ? message.message : 'Parakeet decode failed.'
          reject(new Error(raw.replace(/\/Users\/[^/\s]+/g, '~').replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~')))
          return
        }
        resolve(String(message.text ?? '').trim())
      })
      this.emit('message', { data: { ...body, id } })
    })
  }
}

let port: Port | null = null

function host(): Port {
  if (!port) {
    port = new Port()
    attachParakeetHost(port, {
      logError: () => undefined
    })
  }
  return port
}

function modelFiles(dir: string) {
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.int8.onnx'),
    joiner: join(dir, 'joiner.int8.onnx'),
    tokens: join(dir, 'tokens.txt')
  }
}

function clean(text: string): string {
  if (!text || isNonSpeechLine(text)) return ''
  return applyTranscriptPostPass(applyTermCorrector(corrector, collapseRepeatedPhrase(text)))
}

export async function warmup(modelDir: string): Promise<void> {
  await host().request({ type: 'warmup', files: modelFiles(modelDir), vocabulary: [...BUILTIN_TERMS] })
}

export async function transcribePcm(
  samples: Float32Array,
  modelDir: string,
  language?: string
): Promise<{ text: string; windows: number }> {
  if (!(samples instanceof Float32Array)) throw new Error('ASR bench audio must be Float32 PCM.')
  const files = modelFiles(modelDir)
  const vocabulary = [...BUILTIN_TERMS]
  const hint = resolveFrenchLanguageHint({ session: language, detected: language })
  let windows = 0
  const result = await runCarefulPass({
    pcm: samples,
    sampleRate: SAMPLE_RATE,
    startMs: 0,
    maxWindowSec: CAREFUL_WINDOW_SEC,
    transcribe: async (window) => {
      windows += 1
      if (window.length > 0 && isSilentChunk(window, undefined, SAMPLE_RATE)) return ''
      const audio = new Float32Array(window)
      const text = await host().request({
        type: 'transcribe',
        files,
        pcm: audio.buffer,
        vocabulary,
        ...(hint ? { language: hint } : {})
      })
      return clean(text)
    },
    power: () => ({ onBattery: false }),
    yieldToUi: async () => {}
  })
  if (result.failedWindows > 0 && result.windows.length === 0) {
    throw new Error('Parakeet decode failed for every window.')
  }
  return { text: result.windows.map((window) => window.text).join(' ').trim(), windows }
}
