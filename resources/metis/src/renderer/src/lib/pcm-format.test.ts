import { describe, expect, it } from 'vitest'
import { PCM_16K_RESAMPLER_SRC, Pcm16kResampler } from './pcm-format'

describe('Pcm16kResampler', () => {
  it('passes a 16 kHz mono frame through without changing its samples', () => {
    const input = Float32Array.from([0.1, -0.2, 0.3])
    const output = new Float32Array(input.length)

    expect(new Pcm16kResampler(16000).write(input, output)).toBe(input.length)
    expect(Array.from(output)).toEqual(Array.from(input))
  })

  it('converts a 48 kHz mono frame to one valid 16 kHz sample per three source samples', () => {
    const output = new Float32Array(2)
    const written = new Pcm16kResampler(48000).write(Float32Array.from([0, 0.3, 0.6, 0.6, 0.3, 0]), output)

    expect(written).toBe(2)
    expect(Array.from(output)).toEqual([expect.closeTo(0.3), expect.closeTo(0.3)])
  })

  it('converts a 44.1 kHz frame with exact cumulative duration', () => {
    const input = new Float32Array(441).fill(0.25)
    const output = new Float32Array(160)

    expect(new Pcm16kResampler(44100).write(input, output)).toBe(160)
    expect(Array.from(output).every((sample) => sample === 0.25)).toBe(true)
  })

  it('fails safely for invalid source formats or malformed PCM', () => {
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
  })

  it('upsamples a 15999 Hz quantum instead of treating it as silence', () => {
    const resampler = new Pcm16kResampler(15999)
    const output = new Float32Array(2)
    expect(resampler.valid).toBe(true)
    expect(resampler.write(Float32Array.from([0.5]), output)).toBe(1)
    expect(output[0]).toBe(0.5)
  })

  it('upsamples an 8 kHz Bluetooth hands-free quantum to 16 kHz by holding each sample', () => {
    const resampler = new Pcm16kResampler(8000)
    const output = new Float32Array(4)
    expect(resampler.valid).toBe(true)
    expect(resampler.write(Float32Array.from([0.5, -0.25]), output)).toBe(4)
    expect(Array.from(output)).toEqual([0.5, 0.5, -0.25, -0.25])
  })

  it('keeps 8 kHz state across quanta and ignores a short output buffer', () => {
    const resampler = new Pcm16kResampler(8000)
    const short = new Float32Array(1)
    expect(resampler.write(Float32Array.from([0.5]), short)).toBe(0)
    const output = new Float32Array(4)
    expect(resampler.write(Float32Array.from([0.5, -0.25]), output)).toBe(4)
    expect(Array.from(output)).toEqual([0.5, 0.5, -0.25, -0.25])
  })

  it('turns one second of 8 kHz, 11.025 kHz and 12 kHz audio into one second at 16 kHz', () => {
    for (const rate of [8000, 11025, 12000]) {
      const input = new Float32Array(rate).fill(0.25)
      const output = new Float32Array(16000)
      expect(new Pcm16kResampler(rate).write(input, output)).toBe(16000)
      expect(output.every((sample) => sample === 0.25)).toBe(true)
    }
  })

  it('streams 128-sample quanta at 8 kHz without dropping or stretching a second', () => {
    const resampler = new Pcm16kResampler(8000)
    const output = new Float32Array(256)
    let written = 0
    let remaining = 8000
    while (remaining > 0) {
      const take = Math.min(128, remaining)
      const input = new Float32Array(take).fill(0.125)
      const count = resampler.write(input, output)
      expect(count).toBe(take * 2)
      expect(output.subarray(0, count).every((sample) => sample === 0.125)).toBe(true)
      written += count
      remaining -= take
    }
    expect(written).toBe(16000)
  })

  it('embeds the 8 kHz floor as a literal so the worklet source stays self-contained', () => {
    // The bundler may print 8000 as 8e3. Either form is a literal; a captured name is not.
    expect(PCM_16K_RESAMPLER_SRC).toMatch(/sourceSampleRate >= (?:8000|8e3)\b/)
    expect(PCM_16K_RESAMPLER_SRC).toMatch(/sourceSampleRate <= (?:192000|192e3)\b/)
    expect(PCM_16K_RESAMPLER_SRC).not.toContain('sourceSampleRate >= targetSampleRate')
    expect(PCM_16K_RESAMPLER_SRC).not.toContain('PCM_SOURCE_RATE')
    const ctor = new Function(`return (${PCM_16K_RESAMPLER_SRC})`)() as new (rate: number) => {
      valid: boolean
    }
    expect(new ctor(8000).valid).toBe(true)
    expect(new ctor(7999).valid).toBe(false)
    expect(new ctor(192000).valid).toBe(true)
    expect(new ctor(192001).valid).toBe(false)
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
})
