import { describe, expect, it, vi } from 'vitest'
import { FIRST_PARTIAL_SAMPLES, OPENING_PARTIAL_SAMPLES } from '@shared/asr-latency'
import { WHISPER_WORKLET_SRC } from './whisper-worklet-src'

const SR = 16_000

interface Proc {
  process: (inputs: Float32Array[][]) => boolean
  port: { onmessage: ((event: { data: unknown }) => void) | null; postMessage: ReturnType<typeof vi.fn> }
}

function instantiate(processorOptions: Record<string, unknown> = {}, source = WHISPER_WORKLET_SRC): Proc {
  let ctor: (new (options?: unknown) => unknown) | null = null
  class FakeAudioWorkletProcessor {
    port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn() }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(
    FakeAudioWorkletProcessor,
    (_name: string, klass: new (options?: unknown) => unknown) => {
      ctor = klass
    },
    SR
  )
  if (!ctor) throw new Error('worklet did not register')
  return new ctor({ processorOptions: { sourceSampleRate: SR, ...processorOptions } }) as Proc
}

/** Voiced-looking signal: a tone with a 4 Hz envelope, silent inside each [from, to) gap (seconds). */
function signal(seconds: number, gaps: Array<[number, number]>): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    const t = i / SR
    if (gaps.some(([a, b]) => t >= a && t < b)) continue
    out[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
  }
  return out
}

function feed(proc: Proc, pcm: Float32Array): void {
  for (let i = 0; i < pcm.length; i += 128) proc.process([[pcm.subarray(i, Math.min(pcm.length, i + 128))]])
}

function emitted(proc: Proc): Float32Array[] {
  return proc.port.postMessage.mock.calls
    .map(([message]) => message as { audio?: Float32Array; partial?: boolean })
    .filter((message) => message.audio && !message.partial)
    .map((message) => message.audio as Float32Array)
}

describe('live capture worklet hard-cap cut', () => {
  it('cuts the 6 s window inside the quiet gap, not mid-tone', () => {
    const proc = instantiate()
    // Speech spans the 6 s mark; the only quiet stretch is 4.6 s to 4.9 s.
    feed(proc, signal(7, [[4.6, 4.9]]))
    const chunks = emitted(proc)
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks[0].length).toBeGreaterThanOrEqual(Math.round(4.6 * SR))
    expect(chunks[0].length).toBeLessThanOrEqual(Math.round(4.9 * SR))
  })

  it('keeps the carried remainder for the next window instead of dropping it', () => {
    const proc = instantiate()
    feed(proc, signal(7, [[4.6, 4.9]]))
    proc.port.onmessage?.({ data: 'pause' })
    const total = emitted(proc).reduce((sum, chunk) => sum + chunk.length, 0)
    expect(total).toBe(Math.round(7 * SR))
  })

  it('merges a remainder shorter than 0.5 s into the previous chunk', () => {
    const proc = instantiate()
    // The quietest stretch sits 0.2 s before the cap, so a cut there would leave a sub-0.5 s sliver.
    feed(proc, signal(7, [[5.7, 5.9]]))
    const chunks = emitted(proc)
    expect(chunks[0].length).toBe(6 * SR)
  })
})

/** Speech-like signal at a chosen RMS (tone under a 4 Hz syllable envelope), silent inside each gap (seconds). */
function speechAt(seconds: number, rms: number, gaps: Array<[number, number]> = []): Float32Array {
  const out = signal(seconds, gaps)
  let e = 0
  let n = 0
  for (const v of out)
    if (v !== 0) {
      e += v * v
      n++
    }
  const scale = rms / Math.sqrt(e / Math.max(1, n))
  return out.map((v) => v * scale)
}

function lcg(seconds: number, rms: number): Float32Array {
  let x = 12345
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    x = (x * 1664525 + 1013904223) >>> 0
    out[i] = ((x / 0xffffffff) * 2 - 1) * rms * Math.sqrt(3)
  }
  return out
}

const rms = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length))

describe('live capture worklet automatic gain', () => {
  it('reaches the decoder with speech recorded at -55 dBFS, which the fixed floors used to drop', () => {
    const proc = instantiate()
    feed(proc, speechAt(8, 0.0018, [[3.5, 4.5]]))
    proc.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(proc)
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.reduce((n, c) => n + c.length, 0)).toBeGreaterThan(5 * SR)
    expect(Math.max(...chunks.map(rms))).toBeGreaterThan(0.02)
  })

  it('still drops digital silence, room noise and a steady hum (no hallucinated windows)', () => {
    for (const level of [0, 0.0003, 0.001, 0.003]) {
      const proc = instantiate()
      feed(proc, level === 0 ? new Float32Array(20 * SR) : lcg(20, level))
      proc.port.onmessage?.({ data: 'pause' })
      expect(emitted(proc), `noise rms ${level}`).toHaveLength(0)
    }
  })

  it('does not window a quiet pause between two quiet sentences', () => {
    const proc = instantiate()
    const quiet = speechAt(14, 0.002, [[4, 10]])
    const room = lcg(14, 0.0004)
    feed(
      proc,
      quiet.map((v, i) => v + room[i])
    )
    proc.port.onmessage?.({ data: 'pause' })
    const total = emitted(proc).reduce((n, c) => n + c.length, 0)
    expect(total).toBeLessThan(11 * SR) // the 6 s pause is not carried into windows (14 s in, 8 s of speech)
  })

  it('gives a window to a quiet voice that answers a loud one on the call audio', () => {
    const proc = instantiate({ followQuieter: true })
    const pcm = new Float32Array(10 * SR)
    pcm.set(speechAt(4, 0.1), 0)
    pcm.set(speechAt(4, 0.004), 5 * SR) // -48 dBFS
    feed(proc, pcm)
    proc.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(proc)
    expect(chunks.length).toBe(2)
    expect(rms(chunks[1])).toBeGreaterThan(0.03)
  })

  it('gives no window to the far end left in the microphone after the user spoke', () => {
    const proc = instantiate()
    const pcm = new Float32Array(10 * SR)
    pcm.set(speechAt(4, 0.1), 0)
    pcm.set(speechAt(3, 0.0032), 5 * SR) // -50 dBFS of residual echo
    feed(proc, pcm)
    proc.port.onmessage?.({ data: 'pause' })
    expect(emitted(proc).length).toBe(1)
  })

  it('leaves speech that is already at a normal level untouched', () => {
    const proc = instantiate()
    const pcm = signal(5, [])
    feed(proc, pcm)
    proc.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(proc)
    expect(chunks[0][1000]).toBeCloseTo(pcm[1000], 5)
  })
})

describe('live capture worklet audio spool feed', () => {
  const spools = (proc: Proc): Int16Array[] =>
    proc.port.postMessage.mock.calls
      .map(([message]) => message as { type?: string; pcm?: Int16Array })
      .filter((message) => message.type === 'spool' && message.pcm)
      .map((message) => message.pcm as Int16Array)

  it('posts nothing unless the spool is asked for', () => {
    const proc = instantiate()
    feed(proc, signal(5, []))
    proc.port.onmessage?.({ data: 'pause' })
    expect(spools(proc)).toHaveLength(0)
  })

  it('004-US3-AS4: rounds int16 spool samples to nearest and clamps out-of-range input', () => {
    const proc = instantiate({ spool: true })
    // The spool sees the AGC output. The +/-2 peaks hold its gain at 1 (it never lifts a peak past 0.8) and its
    // soft limiter only bends samples above 0.9, so the values that check rounding stay below that knee.
    const input = Float32Array.from([0.25, -0.25, 2, -2, 0, 0.5])
    proc.process([[input]])
    proc.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'r-round' } })
    const [chunk] = spools(proc)
    // 0.25 * 32767 = 8191.75 and 0.5 * 32767 = 16383.5: truncation gave 8191, -8191 and 16383.
    expect(Array.from(chunk!)).toEqual([8192, -8192, 32767, -32767, 0, 16384])
  })

  it('posts the continuous audio, silence included, in two-second int16 chunks with the tail flushed at stop', () => {
    const proc = instantiate({ spool: true })
    feed(proc, signal(5.3, [[1, 3]]))
    expect(spools(proc).map((c) => c.length)).toEqual([2 * SR, 2 * SR])
    proc.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'r1' } })
    const all = spools(proc)
    expect(all.reduce((n, c) => n + c.length, 0)).toBe(Math.round(5.3 * SR))
    expect(all[0]).toBeInstanceOf(Int16Array)
    // the flush ack comes after the final spool chunk, so the tail is observed before the stop completes
    const kinds = proc.port.postMessage.mock.calls.map(([m]) => (m as { type?: string }).type)
    expect(kinds.lastIndexOf('spool')).toBeLessThan(kinds.indexOf('flush-ack'))
  })
})

describe('live capture worklet pre-roll and post-cut continuity', () => {
  it('keeps a bounded pre-roll during long pauses so a following 4.5 s sentence is not chopped by the 6 s cap', () => {
    const proc = instantiate()
    // 4 s of quiet pause, then a 4.5 s utterance, then 1 s of silence.
    // Without pre-roll compaction, 4 s of silence eats the 6 s cap and slices the utterance in half at 2 s.
    feed(
      proc,
      signal(9.5, [
        [0, 4.0],
        [8.5, 9.5]
      ])
    )
    proc.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(proc)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].length).toBeGreaterThanOrEqual(Math.round(4.5 * SR))
    expect(chunks[0].length).toBeLessThanOrEqual(Math.round(5.9 * SR))
  })

  it('endpoints a short sentence tail shortly after a 6 s hard cap instead of holding it forever', () => {
    const proc = instantiate()
    // 6.2 s continuous speech (hits hard cap at 6 s with a ~1.1 s carried tail), then 1.0 s silence.
    // Carried tail plus 0.2 s more speech must endpoint ~0.6 s after speech stops without waiting for flush.
    feed(
      proc,
      signal(7.2, [
        [4.7, 4.9],
        [6.2, 7.2]
      ])
    )
    const chunks = emitted(proc)
    expect(chunks).toHaveLength(2)
  })

  it('keeps a short reply that is followed by a pause', () => {
    const proc = instantiate()
    // 2 s silence + 0.2 s tone + 1.5 s silence. A sub-0.3 s reply must survive the pause.
    feed(
      proc,
      signal(3.7, [
        [0, 2],
        [2.2, 3.7]
      ])
    )
    proc.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(proc)
    const peak = chunks.reduce((max, chunk) => {
      for (const sample of chunk) max = Math.max(max, Math.abs(sample))
      return max
    }, 0)
    expect(peak).toBeGreaterThanOrEqual(0.1)
  })

  it('a compacted window re-arms the first partial', () => {
    const proc = instantiate()
    // 0.5 s silence + 0.2 s tone + 1.0 s silence, then a separate 1.5 s tone.
    feed(
      proc,
      signal(1.7, [
        [0, 0.5],
        [0.7, 1.7]
      ])
    )
    const callsBeforeSecondTone = proc.port.postMessage.mock.calls.length
    feed(proc, signal(1.5, []))
    const partialDuringSecondTone = proc.port.postMessage.mock.calls
      .slice(callsBeforeSecondTone)
      .some(([message]) => (message as { partial?: boolean }).partial === true)
    expect(partialDuringSecondTone).toBe(true)
  })

  it('a 0.2 s noise burst does not produce a transcript window and a 0.2 s word is kept', () => {
    const noise = instantiate()
    const quiet = lcg(2, 0.002)
    const burst = lcg(0.2, 0.2)
    const tail = new Float32Array(Math.round(1.2 * SR))
    const mixed = new Float32Array(quiet.length + burst.length + tail.length)
    mixed.set(quiet, 0)
    mixed.set(burst, quiet.length)
    mixed.set(tail, quiet.length + burst.length)
    feed(noise, mixed)
    noise.port.onmessage?.({ data: 'pause' })
    const noiseAudio = noise.port.postMessage.mock.calls.filter(
      ([message]) => (message as { audio?: Float32Array }).audio
    )
    expect(noiseAudio).toHaveLength(0)

    const word = instantiate()
    feed(
      word,
      signal(3.4, [
        [0, 2],
        [2.2, 3.4]
      ])
    )
    word.port.onmessage?.({ data: 'pause' })
    const chunks = emitted(word)
    expect(chunks.length).toBeGreaterThan(0)
    let peak = 0
    for (const chunk of chunks) for (const sample of chunk) peak = Math.max(peak, Math.abs(sample))
    expect(peak).toBeGreaterThanOrEqual(0.1)
  })
})

describe('004-US4 skipPartials option', () => {
  const posts = (proc: Proc): Array<{ audio?: Float32Array; partial?: boolean }> =>
    proc.port.postMessage.mock.calls.map(([message]) => message as { audio?: Float32Array; partial?: boolean })
  const partials = (proc: Proc) => posts(proc).filter((message) => message.partial === true)

  it('004-US4-AS1: posts no partial for a short turn with skipPartials: true and still delivers the full final audio', () => {
    const proc = instantiate({ skipPartials: true })
    const speech = signal(3, [[1.8, 3]])
    feed(proc, speech)
    proc.port.onmessage?.({ data: 'pause' })
    expect(partials(proc)).toHaveLength(0)
    const finals = emitted(proc)
    expect(finals).toHaveLength(1)
    expect(finals[0].length).toBeGreaterThanOrEqual(Math.round(1.7 * SR))
    expect(finals[0][100]).toBeCloseTo(speech[100], 5)
  })

  it('posts one partial in the opening turn, as soon as it holds several words, and none after it', () => {
    const proc = instantiate({ skipPartials: true })
    feed(proc, signal(5, []))
    expect(partials(proc)).toHaveLength(1)
    const opening = partials(proc)[0].audio?.length ?? 0
    expect(opening).toBeGreaterThanOrEqual(OPENING_PARTIAL_SAMPLES)
    expect(opening).toBeLessThan(OPENING_PARTIAL_SAMPLES + 128)
    proc.port.onmessage?.({ data: 'pause' })
    proc.port.onmessage?.({ data: 'resume' })
    feed(proc, signal(13, []))
    expect(partials(proc)).toHaveLength(1)
    expect(emitted(proc).length).toBeGreaterThanOrEqual(3)
  })

  it('posts no partial while a turn is dying away, because its final follows at once', () => {
    const proc = instantiate({ skipPartials: true })
    // The voice stops at 2.0 s: at 2.5 s the turn is long enough for a preview, and its final is due at 2.6 s.
    feed(proc, signal(4, [[2, 4]]))
    expect(partials(proc)).toHaveLength(0)
    expect(emitted(proc)).toHaveLength(1)
  })

  it('posts no partial once a short first turn has been sent', () => {
    const proc = instantiate({ skipPartials: true })
    feed(proc, signal(3, [[1.8, 3]]))
    expect(emitted(proc)).toHaveLength(1)
    feed(proc, signal(5, []))
    expect(partials(proc)).toHaveLength(0)
  })

  it('004-US4-AS2: still posts the partial when the option is absent, false or not a boolean', () => {
    for (const options of [{}, { skipPartials: false }, { skipPartials: 'true' }, { skipPartials: 1 }]) {
      const proc = instantiate(options)
      feed(proc, signal(0.7, []))
      const found = partials(proc)
      expect(found, JSON.stringify(options)).toHaveLength(1)
      expect(found[0].audio?.length).toBe(FIRST_PARTIAL_SAMPLES)
    }
  })
})

describe('Pause and Resume', () => {
  const spooled = (proc: Proc): number =>
    proc.port.postMessage.mock.calls
      .map(([message]) => message as { type?: string; pcm?: Int16Array })
      .reduce((n, message) => n + (message.type === 'spool' ? (message.pcm?.length ?? 0) : 0), 0)
  const total = (proc: Proc): number => emitted(proc).reduce((n, chunk) => n + chunk.length, 0)

  it('hands over the words said before Pause and takes in nothing until Resume', () => {
    const proc = instantiate({ spool: true })
    feed(proc, signal(3, []))
    expect(emitted(proc)).toHaveLength(0)
    proc.port.onmessage?.({ data: 'pause' })
    expect(emitted(proc).map((chunk) => chunk.length)).toEqual([3 * SR])
    expect(spooled(proc)).toBe(3 * SR)

    // The audio context can run on for seconds after Pause: none of this may reach a line or the stored audio.
    feed(proc, signal(8, []))
    expect(total(proc)).toBe(3 * SR)
    expect(spooled(proc)).toBe(3 * SR)

    proc.port.onmessage?.({ data: 'resume' })
    feed(proc, signal(2, []))
    proc.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'r-pause' } })
    expect(emitted(proc).map((chunk) => chunk.length)).toEqual([3 * SR, 2 * SR])
    expect(spooled(proc)).toBe(5 * SR)
  })

  it('answers Stop during a pause, and that adds nothing', () => {
    const proc = instantiate({ spool: true })
    feed(proc, signal(3, []))
    proc.port.onmessage?.({ data: 'pause' })
    feed(proc, signal(2, []))
    const before = proc.port.postMessage.mock.calls.length
    proc.port.onmessage?.({ data: { type: 'seal-and-flush', requestId: 'r-stop' } })
    const after = proc.port.postMessage.mock.calls.slice(before).map(([message]) => (message as { type?: string }).type)
    expect(after).toEqual(['flush-ack'])
  })

  it('always ends a turn whose preview was shown with a final, even when the whole turn would be refused', () => {
    // The preview is judged on its own samples, the final on all of them: refusing the final would lose shown words.
    const picky = WHISPER_WORKLET_SRC.replace(
      'if (!isSpeechLikeWindow(this.buf, n)) return false',
      'if (n > PARTIAL_SAMPLES + 128) return false'
    )
    expect(picky).not.toBe(WHISPER_WORKLET_SRC)
    const proc = instantiate({}, picky)
    feed(proc, signal(3, []))
    const shown = proc.port.postMessage.mock.calls.filter(([message]) => (message as { partial?: boolean }).partial)
    expect(shown).toHaveLength(1)
    proc.port.onmessage?.({ data: 'pause' })
    expect(emitted(proc)).toHaveLength(1)
  })
})

describe('noisy-bed partial re-check', () => {
  const callsOf = (): number => Number((globalThis as { __speechLikeCalls?: number }).__speechLikeCalls ?? 0)

  function counted(): Proc {
    ;(globalThis as { __speechLikeCalls?: number }).__speechLikeCalls = 0
    const needle = 'if (!isSpeechLikeWindow(this.buf, n)) return false'
    const source = WHISPER_WORKLET_SRC.replace(
      needle,
      `globalThis.__speechLikeCalls = (globalThis.__speechLikeCalls || 0) + 1; ${needle}`
    )
    return instantiate({}, source)
  }

  function audioPosts(proc: Proc): Array<{ audio: Float32Array; partial?: boolean }> {
    return proc.port.postMessage.mock.calls
      .map(([message]) => message as { audio?: Float32Array; partial?: boolean })
      .filter((message): message is { audio: Float32Array; partial?: boolean } => message.audio instanceof Float32Array)
  }

  it('rechecks a steady bed at most once per 800 new samples and keeps the same emitted windows', () => {
    expect(WHISPER_WORKLET_SRC).toContain('const PARTIAL_RECHECK_SAMPLES = 800')
    const bed = lcg(2, 0.02)
    const proc = counted()
    feed(proc, bed)
    const after = bed.length - FIRST_PARTIAL_SAMPLES
    const cap = 1 + Math.floor(after / 800)
    expect(callsOf()).toBeGreaterThan(0)
    expect(callsOf()).toBeLessThanOrEqual(cap)
    expect(audioPosts(proc)).toEqual([])

    const speech = signal(0.7, [])
    const voiced = instantiate()
    feed(voiced, speech)
    const partials = audioPosts(voiced).filter((message) => message.partial === true)
    expect(partials).toHaveLength(1)
    expect(partials[0].audio.length).toBe(FIRST_PARTIAL_SAMPLES)
    expect(partials[0].audio[100]).toBeCloseTo(speech[100], 5)
  })
})
