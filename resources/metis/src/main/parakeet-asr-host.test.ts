import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { ensureLevel, mixAtSnr, pinkNoise } from '../../scripts/asr-bench/audio.mjs'
import { readModuleSource } from '../test-helpers/module-source'
import { parakeetRecognizerConfig } from './parakeet-decode-config'
import { attachParakeetHost, PARAKEET_BLANK_PENALTY, type ParakeetHostPort } from './parakeet-asr-host'

class FakePort extends EventEmitter implements ParakeetHostPort {
  readonly sent: Array<Record<string, unknown>> = []
  postMessage(message: Record<string, unknown>): void {
    this.sent.push(message)
  }
  start(): void {}
}

const files = {
  encoder: '/models/encoder.int8.onnx',
  decoder: '/models/decoder.int8.onnx',
  joiner: '/models/joiner.int8.onnx',
  tokens: '/models/tokens.txt'
}

async function waitForCount(port: FakePort, count: number): Promise<void> {
  for (let i = 0; i < 50 && port.sent.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('parakeet-asr-host native boundary', () => {
  it('probe loads the addon but never constructs model weights', async () => {
    const port = new FakePort()
    const construct = vi.fn()
    const loadSherpa = vi.fn(() => ({ OfflineRecognizer: construct }))
    attachParakeetHost(port, { loadSherpa, logError: vi.fn() })

    port.emit('message', { data: { type: 'probe', id: 'g1:r1' } })
    await waitForCount(port, 1)

    expect(loadSherpa).toHaveBeenCalledTimes(1)
    expect(construct).not.toHaveBeenCalled()
    expect(port.sent[0]).toEqual({ type: 'result', id: 'g1:r1' })
  })

  it('warmup builds the measured recognizer config and does not attach hotwords', async () => {
    const port = new FakePort()
    const construct = vi.fn(function () {
      return {}
    })
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: construct }), logError: vi.fn() })
    port.emit('message', { data: { type: 'warmup', id: 'cfg', files } })
    await waitForCount(port, 1)
    expect(construct).toHaveBeenCalledTimes(1)
    const calls = construct.mock.calls as unknown as Array<[ReturnType<typeof parakeetRecognizerConfig>]>
    const config = calls[0]?.[0]
    if (!config) throw new Error('recognizer was not constructed')
    expect(config.decodingMethod).toBe('greedy_search')
    expect(config.modelConfig.provider).toBe('cpu')
    expect(config.modelConfig.transducer.encoder).toBe(files.encoder)
    expect('hotwordsFile' in config).toBe(false)
  })

  it('serializes construction and decode in request order, constructs once, and trims only real text', async () => {
    const port = new FakePort()
    const events: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    class Recognizer {
      createStream() {
        const stream: {
          samples: Float32Array<ArrayBufferLike>
          acceptWaveform: (input: { samples: Float32Array<ArrayBufferLike> }) => void
        } = {
          samples: new Float32Array(),
          acceptWaveform: ({ samples }) => {
            stream.samples = samples
          }
        }
        return stream
      }
      async decodeAsync(stream: { samples: Float32Array }) {
        events.push(`start:${stream.samples[0]}`)
        if (stream.samples[0] === 1) await firstGate
        events.push(`end:${stream.samples[0]}`)
      }
      getResult(stream: { samples: Float32Array }) {
        return { text: stream.samples[0] === 1 ? '  hello  ' : '' }
      }
    }
    const construct = vi.fn(function () {
      return new Recognizer()
    })
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: construct }), logError: vi.fn() })

    port.emit('message', { data: { type: 'transcribe', id: 'g1:r1', files, pcm: Float32Array.from([1]).buffer } })
    port.emit('message', { data: { type: 'transcribe', id: 'g1:r2', files, pcm: Float32Array.from([2]).buffer } })
    for (let i = 0; i < 50 && events.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['start:1'])
    releaseFirst()
    await waitForCount(port, 2)

    expect(events).toEqual(['start:1', 'end:1', 'start:2', 'end:2'])
    expect(construct).toHaveBeenCalledTimes(1)
    expect(port.sent).toEqual([
      { type: 'result', id: 'g1:r1', text: 'hello' },
      { type: 'result', id: 'g1:r2', text: '' }
    ])
  })

  it('reports native construction and decode failures per request instead of returning false silence', async () => {
    const constructPort = new FakePort()
    attachParakeetHost(constructPort, {
      loadSherpa: () => ({
        OfflineRecognizer: class {
          constructor() {
            throw new Error('Ort failed')
          }
        }
      }),
      logError: vi.fn()
    })
    constructPort.emit('message', { data: { type: 'warmup', id: 'g1:r1', files } })
    await waitForCount(constructPort, 1)
    expect(constructPort.sent[0]).toMatchObject({ type: 'error', id: 'g1:r1', message: 'Ort failed' })

    const decodePort = new FakePort()
    class BrokenRecognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        throw new Error('decode failed')
      }
      getResult() {
        return { text: '' }
      }
    }
    attachParakeetHost(decodePort, {
      loadSherpa: () => ({
        OfflineRecognizer: class {
          constructor() {
            return new BrokenRecognizer()
          }
        }
      }),
      logError: vi.fn()
    })
    decodePort.emit('message', { data: { type: 'transcribe', id: 'g1:r2', files, pcm: new Float32Array(1).buffer } })
    await waitForCount(decodePort, 1)
    expect(decodePort.sent[0]).toMatchObject({ type: 'error', id: 'g1:r2', message: 'decode failed' })
  })

  it('rejects malformed or oversized PCM at the child boundary', async () => {
    const port = new FakePort()
    attachParakeetHost(port, { loadSherpa: vi.fn(), logError: vi.fn() })
    port.emit('message', { data: { type: 'transcribe', id: 'g1:r1', files, pcm: new ArrayBuffer(3) } })
    port.emit('message', {
      data: { type: 'transcribe', id: 'g1:r2', files, pcm: new ArrayBuffer((16_000 * 30 + 1) * 4) }
    })
    await waitForCount(port, 2)
    expect(port.sent[0]).toMatchObject({ type: 'error', id: 'g1:r1' })
    expect(port.sent[1]).toMatchObject({ type: 'error', id: 'g1:r2' })
  })

  it('applies supplied vocabulary to repair near-miss terms and drop faint-audio vocabulary echoes', async () => {
    const port = new FakePort()
    const texts = ['Meeting with Mantue and Maridu Pont today.', 'Mantu, Marie Dupont.']
    let idx = 0
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {}
      getResult() {
        return { text: texts[idx++] ?? '' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })

    const normal = new Float32Array(1600).fill(0.1).buffer
    const faint = new Float32Array(1600).fill(0.004).buffer
    port.emit('message', {
      data: { type: 'transcribe', id: 'v1', files, pcm: normal, vocabulary: ['Marie Dupont', 'Mantu'] }
    })
    port.emit('message', {
      data: { type: 'transcribe', id: 'v2', files, pcm: faint, vocabulary: ['Marie Dupont', 'Mantu'] }
    })
    await waitForCount(port, 2)

    expect(port.sent[0]).toEqual({ type: 'result', id: 'v1', text: 'Meeting with Mantu and Marie Dupont today.' })
    expect(port.sent[1]).toEqual({ type: 'result', id: 'v2', text: '' })
  })

  it('decodes steady room noise even when the request still carries a speech-like gate', async () => {
    const port = new FakePort()
    const decodeSpy = vi.fn()
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        decodeSpy()
      }
      getResult() {
        return { text: "It's" }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })

    // 1.5 s of steady -45 dBFS noise (passes the -60 dBFS RMS silence gate, fails speech-likeness).
    let seed = 7
    const noise = new Float32Array(16_000 * 1.5)
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      noise[i] = ((seed / 0xffffffff) * 2 - 1) * 0.0056 * Math.sqrt(3)
    }
    port.emit('message', {
      data: { type: 'transcribe', id: 'n1', files, pcm: noise.buffer, gate: 'speech-like' }
    })
    await waitForCount(port, 1)

    expect(decodeSpy).toHaveBeenCalled()
    expect(port.sent[0]).toEqual({ type: 'result', id: 'n1', text: "It's" })
  })

  it('decodes a short reply in noise even when a caller passes the speech-like gate', async () => {
    const decodeSpy = vi.fn()
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        decodeSpy()
      }
      getResult() {
        return { text: 'No' }
      }
    }
    const noiseRms = 10 ** (-50 / 20)
    const toneRms = 10 ** (-20 / 20)
    const pcm = new Float32Array(16_000 * 3)
    let seed = 11
    for (let i = 0; i < pcm.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      pcm[i] = ((seed / 0xffffffff) * 2 - 1) * noiseRms * Math.sqrt(3)
    }
    const toneStart = 16_000
    const toneEnd = toneStart + Math.round(16_000 * 0.25)
    for (let i = toneStart; i < toneEnd; i++) {
      const t = i / 16_000
      pcm[i] = toneRms * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
    }

    const open = new FakePort()
    attachParakeetHost(open, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    open.emit('message', { data: { type: 'transcribe', id: 'short', files, pcm: pcm.buffer } })
    await waitForCount(open, 1)
    expect(decodeSpy).toHaveBeenCalledTimes(1)

    decodeSpy.mockClear()
    const gated = new FakePort()
    attachParakeetHost(gated, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    gated.emit('message', {
      data: { type: 'transcribe', id: 'gated', files, pcm: pcm.slice().buffer, gate: 'speech-like' }
    })
    await waitForCount(gated, 1)
    expect(decodeSpy).toHaveBeenCalled()
    expect(gated.sent[0]).toEqual({ type: 'result', id: 'gated', text: 'No' })
  })

  it('decodes a dictation before queued live windows and does not cut off the one in flight', async () => {
    const port = new FakePort()
    const events: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    class Recognizer {
      createStream() {
        const stream: { samples: Float32Array; acceptWaveform: (input: { samples: Float32Array }) => void } = {
          samples: new Float32Array(),
          acceptWaveform: ({ samples }) => {
            stream.samples = samples
          }
        }
        return stream
      }
      async decodeAsync(stream: { samples: Float32Array }) {
        events.push(`start:${stream.samples[0]}`)
        if (stream.samples[0] === 1) await firstGate
        events.push(`end:${stream.samples[0]}`)
      }
      getResult() {
        return { text: 'ok' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    const send = (id: string, marker: number, priority?: string): void => {
      port.emit('message', {
        data: {
          type: 'transcribe',
          id,
          files,
          pcm: Float32Array.from([marker]).buffer,
          ...(priority === undefined ? {} : { priority })
        }
      })
    }
    send('live-1', 1)
    for (let i = 0; i < 50 && !events.includes('start:1'); i++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['start:1'])
    send('live-2', 2)
    send('live-3', 3)
    send('live-4', 4)
    send('dict', 5, 'dictation')
    expect(events).toEqual(['start:1'])
    releaseFirst()
    await waitForCount(port, 5)
    expect(events.filter((event) => event.startsWith('start:'))).toEqual([
      'start:1',
      'start:5',
      'start:2',
      'start:3',
      'start:4'
    ])
  })

  it('keeps dictation requests in arrival order and leaves an unknown priority on the live queue', async () => {
    const port = new FakePort()
    const events: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    class Recognizer {
      createStream() {
        const stream: { samples: Float32Array; acceptWaveform: (input: { samples: Float32Array }) => void } = {
          samples: new Float32Array(),
          acceptWaveform: ({ samples }) => {
            stream.samples = samples
          }
        }
        return stream
      }
      async decodeAsync(stream: { samples: Float32Array }) {
        events.push(`start:${stream.samples[0]}`)
        if (stream.samples[0] === 1) await firstGate
        events.push(`end:${stream.samples[0]}`)
      }
      getResult() {
        return { text: 'ok' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    const send = (id: string, marker: number, priority?: string): void => {
      port.emit('message', {
        data: {
          type: 'transcribe',
          id,
          files,
          pcm: Float32Array.from([marker]).buffer,
          ...(priority === undefined ? {} : { priority })
        }
      })
    }
    send('live-1', 1)
    for (let i = 0; i < 50 && !events.includes('start:1'); i++) await new Promise((resolve) => setTimeout(resolve, 0))
    send('dict-a', 5, 'dictation')
    send('live-2', 2)
    send('dict-b', 6, 'dictation')
    send('rush', 9, 'rush')
    releaseFirst()
    await waitForCount(port, 5)
    expect(events.filter((event) => event.startsWith('start:'))).toEqual([
      'start:1',
      'start:5',
      'start:6',
      'start:2',
      'start:9'
    ])
  })

  it('builds one greedy recognizer with the measured blank penalty and no beam width', async () => {
    const port = new FakePort()
    type DecodeConfig = {
      decodingMethod?: string
      blankPenalty?: number
      maxActivePaths?: number
    }
    const construct = vi.fn(function (_config: DecodeConfig) {
      return {
        createStream() {
          return { acceptWaveform() {} }
        },
        async decodeAsync() {},
        getResult() {
          return { text: '' }
        }
      }
    })
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: construct }), logError: vi.fn() })
    port.emit('message', { data: { type: 'warmup', id: 'blank', files } })
    await waitForCount(port, 1)
    expect(construct).toHaveBeenCalledTimes(1)
    const config = construct.mock.calls[0][0]
    expect(config.decodingMethod).toBe('greedy_search')
    expect(config.blankPenalty).toBe(PARAKEET_BLANK_PENALTY)
    expect(PARAKEET_BLANK_PENALTY).toBe(0.5)
    expect(config.maxActivePaths).toBeUndefined()
  })

  it('gates a loud pink bed before decode and leaves a steady tone untouched', async () => {
    const sr = 16_000
    const n = sr * 2
    const clean = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const t = i / sr
      const gap = t % 0.4 < 0.12
      const env = gap ? 0 : 0.55 + 0.45 * Math.sin(2 * Math.PI * 3 * t)
      clean[i] =
        env *
        (0.5 * Math.sin(2 * Math.PI * 170 * t) +
          0.28 * Math.sin(2 * Math.PI * 340 * t) +
          0.14 * Math.sin(2 * Math.PI * 510 * t))
    }
    const speech = ensureLevel(clean)
    const mixed = mixAtSnr(speech, pinkNoise(speech.length, 5), 0)
    const tone = new Float32Array(sr * 2)
    for (let i = 0; i < tone.length; i++) tone[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / sr)
    const corr = (a: Float32Array, b: Float32Array): number => {
      let dot = 0
      let aa = 0
      let bb = 0
      const len = Math.min(a.length, b.length)
      for (let i = 0; i < len; i++) {
        dot += a[i] * b[i]
        aa += a[i] * a[i]
        bb += b[i] * b[i]
      }
      return dot / Math.sqrt(aa * bb)
    }
    const decodeOf = async (pcm: Float32Array): Promise<Float32Array> => {
      const port = new FakePort()
      const seen: Float32Array[] = []
      class Recognizer {
        createStream() {
          return {
            acceptWaveform: ({ samples }: { samples: Float32Array }) => {
              seen.push(Float32Array.from(samples))
            }
          }
        }
        async decodeAsync() {}
        getResult() {
          return { text: 'ok' }
        }
      }
      attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
      const owned = Float32Array.from(pcm)
      port.emit('message', { data: { type: 'transcribe', id: 'bed', files, pcm: owned.buffer } })
      await waitForCount(port, 1)
      expect(port.sent[0]).toEqual({ type: 'result', id: 'bed', text: 'ok' })
      return seen[0].subarray(0, owned.length)
    }
    const toneSeen = await decodeOf(tone)
    expect(Array.from(toneSeen)).toEqual(Array.from(tone))
    const pinkSeen = await decodeOf(mixed)
    expect(corr(pinkSeen, speech)).toBeGreaterThan(corr(mixed, speech) + 0.05)
  })

  it('keeps greedy search when the token table cannot encode a hotword', async () => {
    const port = new FakePort()
    const configs: Array<Record<string, unknown>> = []
    class Recognizer {
      constructor(config: Record<string, unknown>) {
        configs.push(config)
      }
      createStream() {
        return { acceptWaveform: () => {}, setOption: () => {} }
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'hello' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    port.emit('message', { data: { type: 'transcribe', id: 'g', files, pcm: Float32Array.from([0.2]).buffer } })
    await waitForCount(port, 1)
    expect(configs).toHaveLength(1)
    expect(configs[0].decodingMethod).toBe('greedy_search')
    expect(configs[0]).not.toHaveProperty('hotwordsFile')
    expect(configs[0].modelConfig).not.toHaveProperty('modelingUnit')
    expect(configs[0].modelConfig).not.toHaveProperty('bpeVocab')
    expect(port.sent[0]).toEqual({ type: 'result', id: 'g', text: 'hello' })
  })

  it('stays on greedy search when hotwords could be encoded and still repairs the post-pass', async () => {
    const port = new FakePort()
    const configs: Array<Record<string, unknown>> = []
    const options: Array<[string, string]> = []
    class Recognizer {
      constructor(config: Record<string, unknown>) {
        configs.push(config)
      }
      createStream() {
        return {
          acceptWaveform: () => {},
          setOption: (key: string, value: string) => options.push([key, value])
        }
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'Meeting with Mantue today.' }
      }
    }
    attachParakeetHost(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer }),
      logError: vi.fn()
    })
    const pcm = new Float32Array(1600).fill(0.1).buffer
    port.emit('message', {
      data: { type: 'transcribe', id: 'hw', files, pcm, vocabulary: ['Mantu'], language: 'fr-CA' }
    })
    port.emit('message', {
      data: { type: 'transcribe', id: 'hw2', files, pcm: pcm.slice(0), vocabulary: [], language: 'fr' }
    })
    await waitForCount(port, 2)
    expect(configs).toHaveLength(1)
    expect(configs[0].decodingMethod).toBe('greedy_search')
    expect(configs[0].blankPenalty).toBe(PARAKEET_BLANK_PENALTY)
    expect(configs[0]).not.toHaveProperty('hotwordsFile')
    expect(configs[0]).not.toHaveProperty('hotwordsScore')
    expect(configs[0]).not.toHaveProperty('maxActivePaths')
    expect(configs[0].modelConfig).not.toHaveProperty('modelingUnit')
    expect(configs[0].modelConfig).not.toHaveProperty('bpeVocab')
    expect(options).toEqual([])
    expect(port.sent[0]).toEqual({ type: 'result', id: 'hw', text: 'Meeting with Mantu today.' })
    expect(port.sent[1]).toMatchObject({ type: 'result', id: 'hw2' })
  })

  it('drops a bad language tag and does not write a hotword file', async () => {
    const port = new FakePort()
    const configs: Array<Record<string, unknown>> = []
    const options: string[] = []
    class Recognizer {
      constructor(config: Record<string, unknown>) {
        configs.push(config)
      }
      createStream() {
        return {
          acceptWaveform: () => {},
          setOption: (key: string) => options.push(key)
        }
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'Mantue' }
      }
    }
    attachParakeetHost(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer }),
      logError: vi.fn()
    })
    port.emit('message', {
      data: {
        type: 'transcribe',
        id: 'bad',
        files,
        pcm: new Float32Array(1600).fill(0.1).buffer,
        vocabulary: ['Mantu'],
        language: 'fr\nfr'
      }
    })
    await waitForCount(port, 1)
    expect(configs[0].decodingMethod).toBe('greedy_search')
    expect(configs[0]).not.toHaveProperty('hotwordsFile')
    expect(options).toEqual([])
    expect(port.sent[0]).toEqual({ type: 'result', id: 'bad', text: 'Mantu' })
  })

  it('does not call setOption for a French request and still returns the transcript', async () => {
    const port = new FakePort()
    let calls = 0
    class Recognizer {
      createStream() {
        return {
          acceptWaveform: () => {},
          setOption: () => {
            calls += 1
            throw new Error('unknown option')
          }
        }
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'bonjour' }
      }
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: Recognizer }), logError: vi.fn() })
    port.emit('message', {
      data: {
        type: 'transcribe',
        id: 'opt',
        files,
        pcm: Float32Array.from([0.2]).buffer,
        language: 'fr'
      }
    })
    await waitForCount(port, 1)
    expect(calls).toBe(0)
    expect(port.sent[0]).toEqual({ type: 'result', id: 'opt', text: 'bonjour' })
  })

  it('does not log vocabulary terms or open a network connection from the host', () => {
    const { text } = readModuleSource(__dirname, './parakeet-asr-host')
    const hotwords = readModuleSource(__dirname, './parakeet-hotwords').text
    expect(text).toContain('decodingMethod,')
    expect(text).toContain('parakeetDecodeConfig')
    expect(text).toContain('blankPenalty: PARAKEET_BLANK_PENALTY')
    expect(text).not.toContain('setOption')
    expect(text).not.toMatch(/hotwordsFile|modelingUnit|bpeVocab:/)
    expect(hotwords).toContain("decodingMethod: 'greedy_search'")
    expect(hotwords).not.toContain('modified_beam_search')
    expect(hotwords).not.toContain('hotwordsFile')
    expect(text).not.toMatch(/console\.(log|info|debug|warn)\(/)
    expect(hotwords).not.toMatch(/console\.(log|info|debug|warn)\(/)
    expect(text).not.toMatch(/\bfetch\(|net\.request|http\.request/)
    expect(hotwords).not.toMatch(/\bfetch\(|net\.request|http\.request/)
  })

  it('skips decodeAsync and returns empty text when vadGate reports no speech on a live window', async () => {
    const port = new FakePort()
    const decodeSpy = vi.fn()
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        decodeSpy()
      }
      getResult() {
        return { text: 'hallucination' }
      }
    }
    const vadAnalyze = vi.fn(() => ({
      hasSpeech: false,
      samples: new Float32Array(0),
      bypassed: false,
      reason: 'no-speech' as const
    }))
    attachParakeetHost(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer }),
      vadGate: { analyze: vadAnalyze },
      logError: vi.fn()
    })
    const pcm = new Float32Array(16_000 * 2).fill(0.02).buffer
    port.emit('message', { data: { type: 'transcribe', id: 'vad-drop', files, pcm } })
    await waitForCount(port, 1)
    expect(vadAnalyze).toHaveBeenCalledTimes(1)
    expect(decodeSpy).not.toHaveBeenCalled()
    expect(port.sent[0]).toEqual({ type: 'result', id: 'vad-drop', text: '' })
  })

  it('always bypasses Silero VAD for dictation priority and runs decodeAsync', async () => {
    const port = new FakePort()
    const decodeSpy = vi.fn()
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        decodeSpy()
      }
      getResult() {
        return { text: 'ship it' }
      }
    }
    const vadAnalyze = vi.fn((samples: Float32Array, opts?: { priority?: string }) =>
      opts?.priority === 'dictation'
        ? { hasSpeech: true, samples, bypassed: true, reason: 'dictation' as const }
        : { hasSpeech: false, samples: new Float32Array(0), bypassed: false, reason: 'no-speech' as const }
    )
    attachParakeetHost(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer }),
      vadGate: { analyze: vadAnalyze },
      logError: vi.fn()
    })
    const pcm = new Float32Array(16_000 * 2).fill(0.02).buffer
    port.emit('message', {
      data: { type: 'transcribe', id: 'dict-vad', files, pcm, priority: 'dictation' }
    })
    await waitForCount(port, 1)
    expect(vadAnalyze).toHaveBeenCalledWith(expect.any(Float32Array), { priority: 'dictation' })
    expect(decodeSpy).toHaveBeenCalledTimes(1)
    expect(port.sent[0]).toEqual({ type: 'result', id: 'dict-vad', text: 'ship it' })
  })

  it('re-probes silero_vad.onnx after 30s or encoder dir change instead of latching null forever', async () => {
    const port = new FakePort()
    const decodeSpy = vi.fn()
    const probedDirs: Array<readonly string[] | undefined> = []
    let nowMs = 1_000
    let availableModel: string | null = null
    class Recognizer {
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {
        decodeSpy()
      }
      getResult() {
        return { text: 'noise' }
      }
    }
    class SilentVad {
      acceptWaveform() {}
      flush() {}
      isEmpty() {
        return true
      }
      front() {
        throw new Error('unreachable')
      }
      pop() {}
      reset() {}
    }
    ;(attachParakeetHost as (p: FakePort, deps: Record<string, unknown>) => void)(port, {
      loadSherpa: () => ({ OfflineRecognizer: Recognizer, Vad: SilentVad }),
      probeVadModelPath: async (extraDirs?: readonly string[]) => {
        probedDirs.push(extraDirs)
        return availableModel
      },
      now: () => nowMs,
      logError: vi.fn()
    })
    const pcm = () => new Float32Array(16_000 * 2).fill(0.02).buffer
    port.emit('message', { data: { type: 'transcribe', id: 'r1', files, pcm: pcm() } })
    await waitForCount(port, 1)
    expect(probedDirs).toEqual([['/models']])
    expect(decodeSpy).toHaveBeenCalledTimes(1)

    availableModel = '/models/silero_vad.onnx'
    nowMs += 10_000
    port.emit('message', { data: { type: 'transcribe', id: 'r2', files, pcm: pcm() } })
    await waitForCount(port, 2)
    expect(probedDirs).toHaveLength(1)

    nowMs += 25_000
    port.emit('message', { data: { type: 'transcribe', id: 'r3', files, pcm: pcm() } })
    await waitForCount(port, 3)
    expect(probedDirs).toEqual([['/models'], ['/models']])
    expect(decodeSpy).toHaveBeenCalledTimes(2)
    expect(port.sent[2]).toEqual({ type: 'result', id: 'r3', text: '' })
  })

  it('constructs sherpa-onnx OfflineWhisperModelConfig and updates language via setConfig on kind=whisper', async () => {
    const port = new FakePort()
    const configs: Array<Record<string, any>> = []
    const setConfigs: Array<Record<string, any>> = []
    class WhisperRecognizer {
      constructor(config: Record<string, any>) {
        configs.push(config)
      }
      setConfig(config: Record<string, any>) {
        setConfigs.push(config)
      }
      createStream() {
        return { acceptWaveform: () => {} }
      }
      async decodeAsync() {}
      getResult() {
        return { text: 'Bonjour from Mantu' }
      }
    }
    const whisperFiles = {
      kind: 'whisper' as const,
      encoder: '/models/whisper-turbo/turbo-encoder.int8.onnx',
      decoder: '/models/whisper-turbo/turbo-decoder.int8.onnx',
      tokens: '/models/whisper-turbo/turbo-tokens.txt'
    }
    attachParakeetHost(port, { loadSherpa: () => ({ OfflineRecognizer: WhisperRecognizer }), logError: vi.fn() })
    const pcm = new Float32Array(1600).fill(0.1).buffer
    port.emit('message', {
      data: { type: 'transcribe', id: 'w1', files: whisperFiles, pcm, language: 'auto', vocabulary: ['Mantu'] }
    })
    port.emit('message', {
      data: {
        type: 'transcribe',
        id: 'w2',
        files: whisperFiles,
        pcm: pcm.slice(0),
        language: 'French',
        vocabulary: ['Mantu']
      }
    })
    await waitForCount(port, 2)
    expect(configs).toHaveLength(1)
    expect(configs[0].featConfig).toEqual({ sampleRate: 16_000, featureDim: 80 })
    expect(configs[0].modelConfig.whisper).toEqual({
      encoder: whisperFiles.encoder,
      decoder: whisperFiles.decoder,
      language: '',
      task: 'transcribe',
      tailPaddings: -1
    })
    expect(configs[0].modelConfig.tokens).toBe(whisperFiles.tokens)
    expect(configs[0].modelConfig.provider).toBe('cpu')
    expect(configs[0].modelConfig.debug).toBe(0)
    expect(setConfigs).toHaveLength(1)
    expect(setConfigs[0].modelConfig.whisper.language).toBe('fr')
    expect(port.sent[0]).toEqual({ type: 'result', id: 'w1', text: 'Bonjour from Mantu' })
    expect(port.sent[1]).toEqual({ type: 'result', id: 'w2', text: 'Bonjour from Mantu' })
  })
})
