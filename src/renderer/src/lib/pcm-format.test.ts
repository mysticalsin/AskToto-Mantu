import { describe, expect, it } from 'vitest'
import { PCM_16K_RESAMPLER_SRC, Pcm16kResampler } from './pcm-format'

const TARGET = 16000
/** Outputs discarded while the filter history fills (group delay plus kernel width, with margin). */
const SETTLE = 2000

/** Streams `input` through a fresh resampler in 128-sample render quanta. */
function resample(rate: number, input: Float32Array): Float32Array {
  const resampler = new Pcm16kResampler(rate)
  const output = new Float32Array(Math.ceil((input.length * TARGET) / rate) + 8)
  let written = 0
  for (let i = 0; i < input.length; i += 128) {
    written += resampler.write(input.subarray(i, Math.min(input.length, i + 128)), output.subarray(written))
  }
  return output.subarray(0, written)
}

function tone(rate: number, hz: number, seconds: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds))
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  return out
}

function rms(samples: Float32Array, from = SETTLE): number {
  let sum = 0
  for (let i = from; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return Math.sqrt(sum / (samples.length - from))
}

/** Level of one frequency in a 16 kHz signal, as the amplitude of the matching sinusoid. */
function amplitudeAt(samples: Float32Array, hz: number, from = SETTLE): number {
  let re = 0
  let im = 0
  for (let i = from; i < samples.length; i++) {
    const phase = (2 * Math.PI * hz * i) / TARGET
    re += samples[i]! * Math.cos(phase)
    im += samples[i]! * Math.sin(phase)
  }
  return (2 * Math.hypot(re, im)) / (samples.length - from)
}

const db = (ratio: number): number => 20 * Math.log10(ratio + 1e-20)

describe('Pcm16kResampler', () => {
  it('passes a 16 kHz mono frame through without changing its samples', () => {
    const input = Float32Array.from([0.1, -0.2, 0.3])
    const output = new Float32Array(input.length)

    expect(new Pcm16kResampler(16000).write(input, output)).toBe(input.length)
    expect(Array.from(output)).toEqual(Array.from(input))
  })

  it('004-US3-AS1: keeps tones up to 6 kHz within 1 dB and rejects 9 kHz and above by 40 dB from 48 and 44.1 kHz', () => {
    for (const rate of [48000, 44100]) {
      for (const hz of [1000, 3000, 6000]) {
        const input = tone(rate, hz, 1.5)
        const gain = db(rms(resample(rate, input)) / rms(input, 0))
        expect(Math.abs(gain), `${rate} Hz source, ${hz} Hz tone`).toBeLessThanOrEqual(1)
      }
      for (const hz of [9000, 12000, 20000]) {
        const input = tone(rate, hz, 1.5)
        const gain = db(rms(resample(rate, input)) / rms(input, 0))
        expect(gain, `${rate} Hz source, ${hz} Hz tone`).toBeLessThanOrEqual(-40)
      }
    }
  })

  it('004-US3-AS2: upsamples 8 kHz keeping a 1 kHz tone and suppressing its 7 kHz image by 30 dB', () => {
    const input = tone(8000, 1000, 2)
    const output = resample(8000, input)
    const level = amplitudeAt(output, 1000) / 0.5
    expect(Math.abs(db(level))).toBeLessThanOrEqual(1)
    expect(db(amplitudeAt(output, 7000) / 0.5)).toBeLessThanOrEqual(-30)
    // A 3 kHz tone images at 5 kHz, still above the 4 kHz source Nyquist.
    const high = resample(8000, tone(8000, 3000, 2))
    expect(Math.abs(db(amplitudeAt(high, 3000) / 0.5))).toBeLessThanOrEqual(1)
    expect(db(amplitudeAt(high, 5000) / 0.5)).toBeLessThanOrEqual(-30)
  })

  it('004-US3-AS3: writes the exact cumulative duration for every supported rate in 128-sample quanta', () => {
    for (const rate of [8000, 11025, 12000, 15999, 44100, 48000, 96000, 192000]) {
      const resampler = new Pcm16kResampler(rate)
      const output = new Float32Array(Math.ceil((128 * TARGET) / rate) + 1)
      let remaining = rate
      let fed = 0
      let written = 0
      while (remaining > 0) {
        const take = Math.min(128, remaining)
        const count = resampler.write(new Float32Array(take), output)
        fed += take
        written += count
        // Cumulative floor(samples * 16000 / rate), the same count the box filter produced.
        expect(written, `${rate} Hz after ${fed} samples`).toBe(Math.floor((fed * TARGET) / rate))
        remaining -= take
      }
      expect(written, `${rate} Hz one second`).toBe(TARGET)
    }
  })

  it('004-US3-AS3: invalid rates and malformed PCM write nothing and consume nothing', () => {
    const output = new Float32Array(8)
    expect(new Pcm16kResampler(0).valid).toBe(false)
    expect(new Pcm16kResampler(0).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(7999).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(192001).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(-16000).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(8000.5).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(Number.NaN).write(Float32Array.from([0.1]), output)).toBe(0)
    expect(new Pcm16kResampler(48000).write(Float32Array.from([Number.NaN]), output)).toBe(0)
    expect(new Pcm16kResampler(48000).write(Float32Array.from([Number.POSITIVE_INFINITY]), output)).toBe(0)

    // A rejected NaN quantum must leave the stream exactly where it was.
    const clean = new Pcm16kResampler(48000)
    const poisoned = new Pcm16kResampler(48000)
    const burst = tone(48000, 1000, 0.01)
    const bad = Float32Array.from([0.1, Number.NaN, 0.2])
    expect(poisoned.write(bad, new Float32Array(8))).toBe(0)
    const a = new Float32Array(160)
    const b = new Float32Array(160)
    expect(clean.write(burst, a)).toBe(poisoned.write(burst, b))
    expect(Array.from(b)).toEqual(Array.from(a))
  })

  it('004-US3-AS3: a too-short output buffer writes nothing and consumes nothing', () => {
    for (const rate of [8000, 48000]) {
      const clean = new Pcm16kResampler(rate)
      const refused = new Pcm16kResampler(rate)
      const burst = tone(rate, 1000, 0.01)
      expect(refused.write(burst, new Float32Array(1))).toBe(0)
      const a = new Float32Array(200)
      const b = new Float32Array(200)
      const count = clean.write(burst, a)
      expect(count).toBeGreaterThan(1)
      expect(refused.write(burst, b)).toBe(count)
      expect(Array.from(b)).toEqual(Array.from(a))
    }
    const passthrough = new Pcm16kResampler(16000)
    expect(passthrough.write(Float32Array.from([0.1, 0.2]), new Float32Array(1))).toBe(0)
  })

  it('keeps a constant level through 48 kHz and 44.1 kHz conversion once the filter has settled', () => {
    for (const rate of [48000, 44100]) {
      const output = resample(rate, new Float32Array(rate).fill(0.25))
      expect(output.length).toBe(TARGET)
      for (let i = SETTLE; i < output.length; i++) expect(Math.abs(output[i]! - 0.25)).toBeLessThan(1e-3)
    }
  })

  it('upsamples a 15999 Hz stream to the same duration with its level intact', () => {
    const resampler = new Pcm16kResampler(15999)
    const output = new Float32Array(2)
    expect(resampler.valid).toBe(true)
    expect(resampler.write(Float32Array.from([0.5]), output)).toBe(1)
    const settled = resample(15999, new Float32Array(15999).fill(0.5))
    expect(settled.length).toBe(TARGET)
    for (let i = SETTLE; i < settled.length; i++) expect(Math.abs(settled[i]! - 0.5)).toBeLessThan(1e-3)
  })

  it('upsamples an 8 kHz Bluetooth hands-free stream to two 16 kHz samples per source sample', () => {
    const resampler = new Pcm16kResampler(8000)
    const output = new Float32Array(4)
    expect(resampler.valid).toBe(true)
    expect(resampler.write(Float32Array.from([0.5, -0.25]), output)).toBe(4)
    const settled = resample(8000, new Float32Array(8000).fill(0.25))
    for (let i = SETTLE; i < settled.length; i++) expect(Math.abs(settled[i]! - 0.25)).toBeLessThan(1e-3)
  })

  it('keeps 8 kHz state across quanta and ignores a short output buffer', () => {
    const resampler = new Pcm16kResampler(8000)
    const short = new Float32Array(1)
    expect(resampler.write(Float32Array.from([0.5]), short)).toBe(0)
    const output = new Float32Array(4)
    expect(resampler.write(Float32Array.from([0.5, -0.25]), output)).toBe(4)
  })

  it('turns one second of 8 kHz, 11.025 kHz and 12 kHz audio into one second at 16 kHz', () => {
    for (const rate of [8000, 11025, 12000]) {
      const output = resample(rate, new Float32Array(rate).fill(0.25))
      expect(output.length).toBe(TARGET)
      for (let i = SETTLE; i < output.length; i++) expect(Math.abs(output[i]! - 0.25)).toBeLessThan(1e-3)
    }
  })

  it('streams 128-sample quanta at 8 kHz without dropping or stretching a second', () => {
    const resampler = new Pcm16kResampler(8000)
    const output = new Float32Array(256)
    const settled: number[] = []
    let written = 0
    let remaining = 8000
    while (remaining > 0) {
      const take = Math.min(128, remaining)
      const count = resampler.write(new Float32Array(take).fill(0.125), output)
      expect(count).toBe(take * 2)
      if (written >= SETTLE) for (let i = 0; i < count; i++) settled.push(output[i]!)
      written += count
      remaining -= take
    }
    expect(written).toBe(16000)
    expect(settled.length).toBeGreaterThan(0)
    expect(settled.every((sample) => Math.abs(sample - 0.125) < 1e-3)).toBe(true)
  })

  it('embeds the 8 kHz floor as a literal so the worklet source stays self-contained', () => {
    // The bundler may print 8000 as 8e3. Either form is a literal; a captured name is not.
    expect(PCM_16K_RESAMPLER_SRC).toMatch(/sourceSampleRate >= (?:8000|8e3)\b/)
    expect(PCM_16K_RESAMPLER_SRC).toMatch(/sourceSampleRate <= (?:192000|192e3)\b/)
    expect(PCM_16K_RESAMPLER_SRC).not.toContain('sourceSampleRate >= targetSampleRate')
    expect(PCM_16K_RESAMPLER_SRC).not.toContain('PCM_SOURCE_RATE')
    const ctor = new Function(`return (${PCM_16K_RESAMPLER_SRC})`)() as new (
      rate: number
    ) => {
      valid: boolean
    }
    expect(new ctor(8000).valid).toBe(true)
    expect(new ctor(7999).valid).toBe(false)
    expect(new ctor(192000).valid).toBe(true)
    expect(new ctor(192001).valid).toBe(false)
  })

  it('004-US3-AS3: the stringified class runs on its own and matches the module class', () => {
    // Rebuilt with no access to module scope, exactly as the worklet does.
    const Standalone = new Function(`return (${PCM_16K_RESAMPLER_SRC})`)() as new (
      rate: number
    ) => {
      write: (input: Float32Array, output: Float32Array) => number
    }
    const input = tone(44100, 1000, 0.05)
    const expected = resample(44100, input)
    const standalone = new Standalone(44100)
    const output = new Float32Array(expected.length + 8)
    let written = 0
    for (let i = 0; i < input.length; i += 128) {
      written += standalone.write(input.subarray(i, Math.min(input.length, i + 128)), output.subarray(written))
    }
    expect(written).toBe(expected.length)
    expect(Array.from(output.subarray(0, written))).toEqual(Array.from(expected))
  })

  it('converts one second of 48 kHz and 8 kHz audio inside a realtime budget', () => {
    const rates = [48000, 8000]
    const timings: number[] = []
    for (const rate of rates) {
      const input = new Float32Array(rate)
      for (let i = 0; i < input.length; i++) input[i] = Math.sin(i / 10)
      const output = new Float32Array(16000)
      const start = performance.now()
      const written = new Pcm16kResampler(rate).write(input, output)
      timings.push(performance.now() - start)
      expect(written).toBe(16000)
    }
    // One second of audio must convert well inside a render quantum budget on a loaded runner.
    expect(timings[0]).toBeLessThan(250)
    expect(timings[1]).toBeLessThan(250)
    console.info(`pcm-resample-ms 48k=${timings[0]!.toFixed(3)} 8k=${timings[1]!.toFixed(3)}`)
  })

  it('004-US3-AS3: the polyphase coefficient bank is bit-identical to the interpolated path', () => {
    for (const rate of [8000, 24000, 44100, 48000, 96000]) {
      const input = new Float32Array(rate)
      for (let i = 0; i < input.length; i++) {
        input[i] =
          0.3 * Math.sin((2 * Math.PI * 440 * i) / rate) +
          0.2 * Math.sin((2 * Math.PI * 1777 * i) / rate) +
          0.1 * Math.sin((2 * Math.PI * 3100 * i) / rate)
      }
      const banked = new Pcm16kResampler(rate)
      const interpolated = new Pcm16kResampler(rate, 16000, 0)
      const bankedOut = new Float32Array(512)
      const interpolatedOut = new Float32Array(512)
      let total = 0
      for (let i = 0; i < input.length; i += 128) {
        const quantum = input.subarray(i, Math.min(input.length, i + 128))
        const a = banked.write(quantum, bankedOut)
        const b = interpolated.write(quantum, interpolatedOut)
        expect(a, `${rate} Hz count at ${i}`).toBe(b)
        expect(Array.from(bankedOut.subarray(0, a)), `${rate} Hz samples at ${i}`).toEqual(
          Array.from(interpolatedOut.subarray(0, b))
        )
        total += a
      }
      expect(total).toBe(16000)
    }
  })
})
