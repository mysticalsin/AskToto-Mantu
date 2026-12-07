/* eslint-disable @typescript-eslint/no-explicit-any */
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const SILERO_VAD_SAMPLE_RATE = 16_000
export const SILERO_VAD_WINDOW_SIZE = 512
export const SILERO_VAD_MIN_WINDOW_SAMPLES = 8_000
export const SILERO_VAD_HEAD_PAD_SAMPLES = 2_560
export const SILERO_VAD_TAIL_PAD_SAMPLES = 3_840
export const SILERO_VAD_KILL_SWITCH = 'METIS_SILERO_VAD_OFF'

const SILERO_VAD_BUFFER_SEC = 35

export interface SileroSpeechSegment {
  start: number
  samples: ArrayLike<number>
  end?: number
}

export type SileroVadReason =
  | 'dictation'
  | 'short-window'
  | 'kill-switch'
  | 'model-missing'
  | 'no-speech'
  | 'speech'
  | 'error'

export interface SileroVadResult {
  hasSpeech: boolean
  samples: Float32Array
  bypassed: boolean
  reason: SileroVadReason
}

export interface SileroVadGate {
  analyze(samples: Float32Array, options?: { priority?: string }): SileroVadResult
}

export interface SileroVadGateDeps {
  modelPath?: string | null
  existsSync?: (path: string) => boolean
  loadSherpa?: () => any
  env?: NodeJS.ProcessEnv
  log?: (message: string) => void
}

function defaultLoadSherpa(): any {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('sherpa-onnx-node')
}

export function extractSpeechSpan(
  samples: Float32Array,
  segments: readonly SileroSpeechSegment[],
  opts?: { headPadSamples?: number; tailPadSamples?: number }
): Float32Array {
  if (segments.length === 0 || samples.length === 0) return samples.subarray(0, 0)
  let minStart = Number.POSITIVE_INFINITY
  let maxEnd = 0
  for (const seg of segments) {
    const start = Math.max(0, Math.trunc(seg.start))
    const end = typeof seg.end === 'number' ? Math.trunc(seg.end) : start + (seg.samples?.length ?? 0)
    if (start < minStart) minStart = start
    if (end > maxEnd) maxEnd = end
  }
  if (!Number.isFinite(minStart) || maxEnd <= minStart) return samples.subarray(0, 0)
  const headPad = Math.max(0, Math.trunc(opts?.headPadSamples ?? SILERO_VAD_HEAD_PAD_SAMPLES))
  const tailPad = Math.max(0, Math.trunc(opts?.tailPadSamples ?? SILERO_VAD_TAIL_PAD_SAMPLES))
  const from = Math.max(0, Math.min(samples.length, minStart - headPad))
  const to = Math.max(from, Math.min(samples.length, maxEnd + tailPad))
  return samples.subarray(from, to)
}

function modelCandidates(
  baseDir?: string,
  resourcesPath?: string,
  extraDirs?: readonly string[],
  userDataPath?: string
): string[] {
  const resPath = resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const root = baseDir ?? resolve(__dirname, '..', '..')
  const list: string[] = []
  if (extraDirs) {
    for (const dir of extraDirs) {
      if (!dir) continue
      list.push(join(dir, 'silero_vad.onnx'), join(dir, 'vad', 'silero_vad.onnx'))
    }
  }
  list.push(join(root, 'resources', 'models', 'vad', 'silero_vad.onnx'), join(root, 'models', 'vad', 'silero_vad.onnx'))
  if (resPath) {
    list.push(
      join(resPath, 'models', 'vad', 'silero_vad.onnx'),
      join(resPath, 'resources', 'models', 'vad', 'silero_vad.onnx')
    )
  }
  const userData = userDataPath ?? process.env.ASKTOTO_USERDATA
  if (userData) {
    list.push(join(userData, 'models', 'vad', 'silero_vad.onnx'))
  }
  return [...new Set(list)]
}

export function resolveSileroVadModelPath(
  baseDir?: string,
  deps?: {
    existsSync?: (path: string) => boolean
    resourcesPath?: string
    extraDirs?: readonly string[]
    userDataPath?: string
  }
): string | null {
  const candidates = modelCandidates(baseDir, deps?.resourcesPath, deps?.extraDirs, deps?.userDataPath)
  if (!deps?.existsSync) return candidates[0] ?? null
  for (const candidate of candidates) {
    if (deps.existsSync(candidate)) return candidate
  }
  return null
}

export async function probeSileroVadModelPath(
  baseDir?: string,
  resourcesPath?: string,
  extraDirs?: readonly string[],
  userDataPath?: string
): Promise<string | null> {
  for (const candidate of modelCandidates(baseDir, resourcesPath, extraDirs, userDataPath)) {
    try {
      const info = await stat(candidate)
      if (info.isFile() && info.size > 0) return candidate
    } catch {
      // Try next candidate location.
    }
  }
  return null
}

export function createSileroVadGate(deps: SileroVadGateDeps = {}): SileroVadGate {
  const modelPath = deps.modelPath === undefined ? resolveSileroVadModelPath() : deps.modelPath
  const loadSherpa = deps.loadSherpa ?? defaultLoadSherpa
  const env = deps.env ?? process.env
  const log = deps.log ?? ((message: string) => console.error(message))
  const tailChunk = new Float32Array(SILERO_VAD_WINDOW_SIZE)
  let vad: any = null
  let disabled = false
  let warned = false

  return {
    analyze(samples: Float32Array, options?: { priority?: string }): SileroVadResult {
      if (options?.priority === 'dictation') {
        return { hasSpeech: true, samples, bypassed: true, reason: 'dictation' }
      }
      if (samples.length < SILERO_VAD_MIN_WINDOW_SAMPLES) {
        return { hasSpeech: true, samples, bypassed: true, reason: 'short-window' }
      }
      if (env[SILERO_VAD_KILL_SWITCH] === '1') {
        return { hasSpeech: true, samples, bypassed: true, reason: 'kill-switch' }
      }
      if (!modelPath || (deps.existsSync && !deps.existsSync(modelPath))) {
        return { hasSpeech: true, samples, bypassed: true, reason: 'model-missing' }
      }
      if (disabled) {
        return { hasSpeech: true, samples, bypassed: true, reason: 'error' }
      }
      try {
        if (!vad) {
          const sherpa = loadSherpa()
          if (typeof sherpa?.Vad !== 'function') {
            return { hasSpeech: true, samples, bypassed: true, reason: 'model-missing' }
          }
          vad = new sherpa.Vad(
            {
              sileroVad: {
                model: modelPath,
                threshold: 0.45,
                minSilenceDuration: 0.35,
                minSpeechDuration: 0.12,
                maxSpeechDuration: 30,
                windowSize: SILERO_VAD_WINDOW_SIZE
              },
              sampleRate: SILERO_VAD_SAMPLE_RATE,
              numThreads: 1,
              provider: 'cpu',
              debug: 0
            },
            SILERO_VAD_BUFFER_SEC
          )
          if ('handle' in vad && !vad.handle) throw new Error('Failed to create Silero VAD detector.')
        }
        for (let offset = 0; offset < samples.length; offset += SILERO_VAD_WINDOW_SIZE) {
          const end = offset + SILERO_VAD_WINDOW_SIZE
          if (end <= samples.length) {
            vad.acceptWaveform(samples.subarray(offset, end))
          } else {
            tailChunk.fill(0)
            tailChunk.set(samples.subarray(offset))
            vad.acceptWaveform(tailChunk)
          }
        }
        vad.flush()
        const segments: SileroSpeechSegment[] = []
        while (!vad.isEmpty()) {
          // MQA-237: false forces an ordinary copied ArrayBuffer; Electron forbids N-API external buffers.
          segments.push(vad.front(false))
          vad.pop()
        }
        vad.reset()
        if (segments.length === 0) {
          return { hasSpeech: false, samples: new Float32Array(0), bypassed: false, reason: 'no-speech' }
        }
        return { hasSpeech: true, samples: extractSpeechSpan(samples, segments), bypassed: false, reason: 'speech' }
      } catch (error) {
        disabled = true
        if (!warned) {
          warned = true
          const detail = error instanceof Error ? error.message : String(error)
          log(`[silero-vad-gate] disabled after native error: ${detail}`)
        }
        return { hasSpeech: true, samples, bypassed: true, reason: 'error' }
      }
    }
  }
}
