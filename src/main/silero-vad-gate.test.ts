import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  createSileroVadGate,
  extractSpeechSpan,
  resolveSileroVadModelPath,
  SILERO_VAD_HEAD_PAD_SAMPLES,
  SILERO_VAD_KILL_SWITCH,
  SILERO_VAD_MIN_WINDOW_SAMPLES,
  SILERO_VAD_SAMPLE_RATE,
  SILERO_VAD_TAIL_PAD_SAMPLES,
  SILERO_VAD_WINDOW_SIZE,
  type SileroSpeechSegment
} from './silero-vad-gate'

const SEED = 20261129

function makeSamples(length: number): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i += 1) out[i] = ((i % 97) - 48) / 100
  return out
}

describe('silero-vad-gate', () => {
  it('exports the pinned 16 kHz Silero v5 constants', () => {
    expect(SILERO_VAD_SAMPLE_RATE).toBe(16_000)
    expect(SILERO_VAD_WINDOW_SIZE).toBe(512)
    expect(SILERO_VAD_MIN_WINDOW_SAMPLES).toBe(8_000)
    expect(SILERO_VAD_HEAD_PAD_SAMPLES).toBe(2_560)
    expect(SILERO_VAD_TAIL_PAD_SAMPLES).toBe(3_840)
    expect(SILERO_VAD_KILL_SWITCH).toBe('METIS_SILERO_VAD_OFF')
  })

  it('always bypasses VAD for dictation priority without touching sherpa or filesystem', () => {
    const existsSync = vi.fn(() => true)
    const loadSherpa = vi.fn()
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync,
      loadSherpa,
      env: {}
    })
    const samples = makeSamples(SILERO_VAD_SAMPLE_RATE * 2)
    const result = gate.analyze(samples, { priority: 'dictation' })
    expect(result).toEqual({ hasSpeech: true, samples, bypassed: true, reason: 'dictation' })
    expect(result.samples).toBe(samples)
    expect(existsSync).not.toHaveBeenCalled()
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('fails open on windows shorter than 500 ms', () => {
    const loadSherpa = vi.fn()
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa,
      env: {}
    })
    const shortSamples = makeSamples(SILERO_VAD_MIN_WINDOW_SAMPLES - 1)
    const result = gate.analyze(shortSamples)
    expect(result).toEqual({ hasSpeech: true, samples: shortSamples, bypassed: true, reason: 'short-window' })
    expect(result.samples).toBe(shortSamples)
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('fails open when METIS_SILERO_VAD_OFF=1 is set', () => {
    const loadSherpa = vi.fn()
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa,
      env: { [SILERO_VAD_KILL_SWITCH]: '1' }
    })
    const samples = makeSamples(SILERO_VAD_SAMPLE_RATE * 2)
    const result = gate.analyze(samples)
    expect(result).toEqual({ hasSpeech: true, samples, bypassed: true, reason: 'kill-switch' })
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('fails open when the model path is absent or missing on disk', () => {
    const loadSherpa = vi.fn()
    const samples = makeSamples(SILERO_VAD_SAMPLE_RATE * 2)

    const noPath = createSileroVadGate({ modelPath: null, loadSherpa, env: {} })
    expect(noPath.analyze(samples)).toEqual({
      hasSpeech: true,
      samples,
      bypassed: true,
      reason: 'model-missing'
    })

    const missingFile = createSileroVadGate({
      modelPath: '/missing/silero_vad.onnx',
      existsSync: () => false,
      loadSherpa,
      env: {}
    })
    expect(missingFile.analyze(samples)).toEqual({
      hasSpeech: true,
      samples,
      bypassed: true,
      reason: 'model-missing'
    })
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('logs once, latches disabled, and fails open when native Vad throws', () => {
    const log = vi.fn()
    let constructs = 0
    class BrokenVad {
      constructor() {
        constructs += 1
        throw new Error('ORT vad init failed')
      }
    }
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa: () => ({ Vad: BrokenVad }),
      env: {},
      log
    })
    const samples = makeSamples(SILERO_VAD_SAMPLE_RATE * 2)
    expect(gate.analyze(samples)).toEqual({ hasSpeech: true, samples, bypassed: true, reason: 'error' })
    expect(gate.analyze(samples)).toEqual({ hasSpeech: true, samples, bypassed: true, reason: 'error' })
    expect(constructs).toBe(1)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('drops decode on a pure-noise window with 0 segments and zero-pads the final 512-sample chunk', () => {
    const chunkLengths: number[] = []
    const lastChunk: { value: Float32Array | null } = { value: null }
    const flushed = vi.fn()
    const reset = vi.fn()
    let vadConfig: unknown
    let bufferSec: unknown
    class EmptyVad {
      constructor(cfg: unknown, sec: unknown) {
        vadConfig = cfg
        bufferSec = sec
      }
      acceptWaveform(chunk: Float32Array) {
        chunkLengths.push(chunk.length)
        lastChunk.value = Float32Array.from(chunk)
      }
      flush() {
        flushed()
      }
      isEmpty() {
        return true
      }
      front(): SileroSpeechSegment {
        throw new Error('unreachable')
      }
      pop() {}
      reset() {
        reset()
      }
    }
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa: () => ({ Vad: EmptyVad }),
      env: {}
    })
    const samples = new Float32Array(16_100).fill(0.25)
    const result = gate.analyze(samples)
    expect(result.hasSpeech).toBe(false)
    expect(result.bypassed).toBe(false)
    expect(result.reason).toBe('no-speech')
    expect(result.samples).toHaveLength(0)
    expect(chunkLengths.every((len) => len === SILERO_VAD_WINDOW_SIZE)).toBe(true)
    expect(chunkLengths).toHaveLength(Math.ceil(16_100 / SILERO_VAD_WINDOW_SIZE))
    const remainder = 16_100 % SILERO_VAD_WINDOW_SIZE
    const tail = lastChunk.value as Float32Array
    expect(tail.subarray(0, remainder).every((v) => v === 0.25)).toBe(true)
    expect(tail.subarray(remainder).every((v) => v === 0)).toBe(true)
    expect(flushed).toHaveBeenCalledTimes(1)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(bufferSec).toBe(35)
    expect(vadConfig).toMatchObject({
      sileroVad: {
        model: '/models/silero_vad.onnx',
        threshold: 0.45,
        minSilenceDuration: 0.35,
        minSpeechDuration: 0.12,
        maxSpeechDuration: 30,
        windowSize: 512
      },
      sampleRate: 16_000,
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    })
  })

  it('trims a 6 s window with embedded speech to [start - 160 ms, end + 240 ms] clamped to [0, len]', () => {
    const total = SILERO_VAD_SAMPLE_RATE * 6
    const samples = makeSamples(total)
    const queued: SileroSpeechSegment[] = [
      { start: 32_000, samples: new Float32Array(8_000) },
      { start: 42_000, samples: new Float32Array(6_000) }
    ]
    class SpeechVad {
      private pending: SileroSpeechSegment[] = []
      acceptWaveform() {}
      flush() {
        this.pending = [...queued]
      }
      isEmpty() {
        return this.pending.length === 0
      }
      front() {
        return this.pending[0]
      }
      pop() {
        this.pending.shift()
      }
      reset() {}
    }
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa: () => ({ Vad: SpeechVad }),
      env: {}
    })
    const result = gate.analyze(samples)
    const expectedStart = 32_000 - SILERO_VAD_HEAD_PAD_SAMPLES
    const expectedEnd = 48_000 + SILERO_VAD_TAIL_PAD_SAMPLES
    expect(result.hasSpeech).toBe(true)
    expect(result.bypassed).toBe(false)
    expect(result.reason).toBe('speech')
    expect(result.samples.buffer).toBe(samples.buffer)
    expect(result.samples).toEqual(samples.subarray(expectedStart, expectedEnd))

    const edge = extractSpeechSpan(samples, [
      { start: 100, samples: new Float32Array(500) },
      { start: total - 400, samples: new Float32Array(350) }
    ])
    expect(edge.buffer).toBe(samples.buffer)
    expect(edge.byteOffset).toBe(0)
    expect(edge).toHaveLength(total)
  })

  it('resolves silero_vad.onnx under baseDir or resourcesPath', () => {
    const resModel = join('/app/Contents/Resources', 'models', 'vad', 'silero_vad.onnx')
    const hit = resolveSileroVadModelPath('/repo/metis', {
      existsSync: (candidate) => candidate === resModel,
      resourcesPath: '/app/Contents/Resources'
    })
    expect(hit).toBe(resModel)

    const localModel = join('/repo/metis', 'resources', 'models', 'vad', 'silero_vad.onnx')
    const local = resolveSileroVadModelPath('/repo/metis', {
      existsSync: (candidate) => candidate === localModel,
      resourcesPath: '/app/Contents/Resources'
    })
    expect(local).toBe(localModel)
  })

  it('MQA-237: always calls vad.front(false) so Electron never creates N-API external buffers', () => {
    const frontArgs: unknown[][] = []
    const samples = makeSamples(SILERO_VAD_SAMPLE_RATE * 2)
    const queued: SileroSpeechSegment[] = [{ start: 1_000, samples: new Float32Array(4_000) }]
    class ElectronCheckedVad {
      private pending: SileroSpeechSegment[] = []
      acceptWaveform() {}
      flush() {
        this.pending = [...queued]
      }
      isEmpty() {
        return this.pending.length === 0
      }
      front(...args: unknown[]) {
        frontArgs.push(args)
        return this.pending[0]
      }
      pop() {
        this.pending.shift()
      }
      reset() {}
    }
    const gate = createSileroVadGate({
      modelPath: '/models/silero_vad.onnx',
      existsSync: () => true,
      loadSherpa: () => ({ Vad: ElectronCheckedVad }),
      env: {}
    })
    const result = gate.analyze(samples)
    expect(result.hasSpeech).toBe(true)
    expect(frontArgs).toEqual([[false]])
  })

  it('resolves silero_vad.onnx from extraDirs (encoder dir, vad subdir) and ASKTOTO_USERDATA', () => {
    const prevUserData = process.env.ASKTOTO_USERDATA
    process.env.ASKTOTO_USERDATA = '/tmp/metis-userdata'
    try {
      const encoderModel = join('/user/speech-packs/parakeet/1', 'silero_vad.onnx')
      const besideEncoder = (
        resolveSileroVadModelPath as (
          baseDir?: string,
          deps?: {
            existsSync?: (path: string) => boolean
            resourcesPath?: string
            extraDirs?: readonly string[]
          }
        ) => string | null
      )('/repo/metis', {
        existsSync: (candidate) => candidate === encoderModel,
        extraDirs: ['/user/speech-packs/parakeet/1']
      })
      expect(besideEncoder).toBe(encoderModel)

      const vadSubdirModel = join('/user/speech-packs/parakeet/1', 'vad', 'silero_vad.onnx')
      const vadSubdir = (
        resolveSileroVadModelPath as (
          baseDir?: string,
          deps?: {
            existsSync?: (path: string) => boolean
            resourcesPath?: string
            extraDirs?: readonly string[]
          }
        ) => string | null
      )('/repo/metis', {
        existsSync: (candidate) => candidate === vadSubdirModel,
        extraDirs: ['/user/speech-packs/parakeet/1']
      })
      expect(vadSubdir).toBe(vadSubdirModel)

      const userDataModel = join('/tmp/metis-userdata', 'models', 'vad', 'silero_vad.onnx')
      const fromUserData = resolveSileroVadModelPath('/repo/metis', {
        existsSync: (candidate) => candidate === userDataModel
      })
      expect(fromUserData).toBe(userDataModel)
    } finally {
      if (prevUserData === undefined) delete process.env.ASKTOTO_USERDATA
      else process.env.ASKTOTO_USERDATA = prevUserData
    }
  })

  it('extractSpeechSpan satisfies subarray, bound, coverage, and empty invariants across 500 runs', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 32_000 }),
        fc.array(
          fc.record({
            startFrac: fc.double({ min: 0, max: 1, noNaN: true }),
            lenFrac: fc.double({ min: 0, max: 1, noNaN: true })
          }),
          { maxLength: 6 }
        ),
        fc.integer({ min: 0, max: 4_000 }),
        fc.integer({ min: 0, max: 4_000 }),
        (totalLen, rawSegs, headPad, tailPad) => {
          const samples = makeSamples(totalLen)
          const segments: SileroSpeechSegment[] = []
          for (const raw of rawSegs) {
            if (totalLen === 0) continue
            const start = Math.min(totalLen - 1, Math.floor(raw.startFrac * totalLen))
            const segLen = Math.max(1, Math.min(totalLen - start, Math.ceil(raw.lenFrac * (totalLen - start))))
            segments.push({ start, samples: new Float32Array(segLen) })
          }
          const span = extractSpeechSpan(samples, segments, {
            headPadSamples: headPad,
            tailPadSamples: tailPad
          })
          if (span.buffer !== samples.buffer) return false
          if (span.length > samples.length) return false
          if (segments.length === 0) return span.length === 0
          const spanStart = (span.byteOffset - samples.byteOffset) / Float32Array.BYTES_PER_ELEMENT
          const spanEnd = spanStart + span.length
          return segments.every((seg) => spanStart <= seg.start && spanEnd >= seg.start + seg.samples.length)
        }
      ),
      { seed: SEED, numRuns: 500 }
    )
  })
})
