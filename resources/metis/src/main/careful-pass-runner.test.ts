import { describe, expect, it, vi } from 'vitest'
import { carefulPassAllowed, runCarefulPass, type PowerSnapshot } from './careful-pass-runner'

const AC: PowerSnapshot = { onBattery: false }
const SR = 16_000
// Syllable-modulated tone (3 Hz envelope): a steady tone is rejected by the speech-likeness gate, like a fan would be.
const speech = (sec: number, level = 0.1): Float32Array =>
  Float32Array.from({ length: Math.round(SR * sec) }, (_, i) =>
    Math.sin(i / 7) * (0.2 + 0.8 * Math.abs(Math.sin((Math.PI * 3 * i) / SR))) * level
  )
const silence = (sec: number): Float32Array => new Float32Array(Math.round(SR * sec))
const concat = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

describe('carefulPassAllowed', () => {
  it('runs on AC power, and on battery only with enough charge, no low-power mode and no thermal pressure', () => {
    expect(carefulPassAllowed(AC).ok).toBe(true)
    expect(carefulPassAllowed({ onBattery: true, batteryPercent: 80 }).ok).toBe(true)
    expect(carefulPassAllowed({ onBattery: true, batteryPercent: 25 })).toEqual({
      ok: false,
      reason: 'battery-low'
    })
    expect(carefulPassAllowed({ onBattery: true, batteryPercent: 90, lowPowerMode: true })).toEqual({
      ok: false,
      reason: 'low-power-mode'
    })
    expect(carefulPassAllowed({ onBattery: false, thermalPressure: 'serious' })).toEqual({
      ok: false,
      reason: 'thermal'
    })
  })
  it('treats an unknown battery level on battery as not allowed', () => {
    expect(carefulPassAllowed({ onBattery: true })).toEqual({ ok: false, reason: 'battery-unknown' })
  })
})

describe('runCarefulPass', () => {
  const pcm = concat(silence(0.5), speech(3), silence(1), speech(4), silence(1), speech(2))

  it('decodes each speech window and reports absolute times from startMs', async () => {
    const texts = ['one', 'two', 'three']
    let i = 0
    const result = await runCarefulPass({
      pcm,
      sampleRate: SR,
      startMs: 100_000,
      transcribe: async () => texts[i++] ?? '',
      power: () => AC,
      yieldToUi: async () => {}
    })
    expect(result.completed).toBe(true)
    expect(result.windows.map((w) => w.text)).toEqual(['one', 'two', 'three'])
    expect(result.windows[0].startMs).toBeGreaterThanOrEqual(100_000 + 300)
    expect(result.windows[0].startMs).toBeLessThan(100_000 + 700)
    expect(result.windows[1].startMs).toBeGreaterThan(result.windows[0].endMs)
  })

  it('stops between windows when aborted and keeps what it already decoded', async () => {
    const controller = new AbortController()
    const result = await runCarefulPass({
      pcm,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => { controller.abort(); return 'first' },
      power: () => AC,
      yieldToUi: async () => {},
      signal: controller.signal
    })
    expect(result.completed).toBe(false)
    expect(result.stoppedBecause).toBe('aborted')
    expect(result.windows.map((w) => w.text)).toEqual(['first'])
  })

  it('pauses itself when power turns bad mid-pass instead of draining the battery', async () => {
    let calls = 0
    const power = vi.fn((): PowerSnapshot => (calls >= 1 ? { onBattery: true, batteryPercent: 10 } : AC))
    const result = await runCarefulPass({
      pcm,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => { calls++; return 'x' },
      power,
      yieldToUi: async () => {}
    })
    expect(result.completed).toBe(false)
    expect(result.stoppedBecause).toBe('battery-low')
    expect(result.windows).toHaveLength(1)
  })

  it('yields to the UI between windows and reports decode CPU time', async () => {
    const yieldToUi = vi.fn(async () => {})
    const result = await runCarefulPass({
      pcm,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => 'x',
      power: () => AC,
      yieldToUi,
      now: (() => {
        let t = 0
        return () => (t += 50)
      })()
    })
    expect(yieldToUi.mock.calls.length).toBeGreaterThanOrEqual(result.windows.length - 1)
    expect(result.decodeMs).toBeGreaterThan(0)
  })

  it('treats a failing window as skipped, not fatal', async () => {
    let n = 0
    const result = await runCarefulPass({
      pcm,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => { if (n++ === 1) throw new Error('decode failed'); return 'ok' },
      power: () => AC,
      yieldToUi: async () => {}
    })
    expect(result.completed).toBe(true)
    expect(result.failedWindows).toBe(1)
    expect(result.windows.map((w) => w.text)).toEqual(['ok', 'ok'])
  })

  it('drops a repeated boundary word and a one-word phantom window', async () => {
    const many = concat(
      silence(0.5),
      speech(2),
      silence(1),
      speech(2),
      silence(1),
      speech(2),
      silence(1),
      speech(2),
      silence(1),
      speech(2)
    )
    const texts = ['doit finir.', 'finir en premier', 'Hm.', 'S.', 'Oui.']
    let n = 0
    const result = await runCarefulPass({
      pcm: many,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => texts[n++] ?? 'tail',
      power: () => AC,
      yieldToUi: async () => {}
    })
    expect(result.windows.map((w) => w.text)).toEqual(['doit finir.', 'en premier', 'Oui.'])
  })

  it('puts the period from a one-word echo window onto the previous line', async () => {
    const two = concat(silence(0.5), speech(2), silence(1), speech(2))
    const texts = ['questions à la fin', 'Fin.']
    let n = 0
    const result = await runCarefulPass({
      pcm: two,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => texts[n++] ?? '',
      power: () => AC,
      yieldToUi: async () => {}
    })
    expect(result.windows.map((w) => w.text)).toEqual(['questions à la fin.'])
  })

  it('keeps an exclamation or question mark from a separate echo window', async () => {
    const two = concat(silence(0.5), speech(2), silence(1), speech(2))
    const run = async (echo: string, expected: string) => {
      const texts = ['questions à la fin', echo]
      let n = 0
      const result = await runCarefulPass({
        pcm: two,
        sampleRate: SR,
        startMs: 0,
        transcribe: async () => texts[n++] ?? '',
        power: () => AC,
        yieldToUi: async () => {}
      })
      expect(result.windows.map((w) => w.text)).toEqual([expected])
    }
    await run('Fin!', 'questions à la fin!')
    await run('Fin?', 'questions à la fin?')
  })

  it('fr-fr-clean-cafe-10 drops the extra finir and the Fin token and ends on à la fin.', async () => {
    const three = concat(silence(0.5), speech(2), silence(1), speech(2), silence(1), speech(2))
    const texts = [
      'ce qui doit finir.',
      'finir en premier. Gardez un moment pour les questions à la fin',
      'Fin.'
    ]
    let n = 0
    const result = await runCarefulPass({
      pcm: three,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => texts[n++] ?? '',
      power: () => AC,
      yieldToUi: async () => {}
    })
    const joined = result.windows.map((w) => w.text).join(' ')
    expect(result.windows.map((w) => w.text)).toEqual([
      'ce qui doit finir.',
      'en premier. Gardez un moment pour les questions à la fin.'
    ])
    expect(joined.endsWith('à la fin.')).toBe(true)
    expect(joined.match(/finir/g)).toEqual(['finir'])
    expect(joined).not.toContain('Fin')
  })

  it('does not add a second mark when the previous line already ends with one', async () => {
    const two = concat(silence(0.5), speech(2), silence(1), speech(2))
    const texts = ['questions à la fin.', 'Fin!']
    let n = 0
    const result = await runCarefulPass({
      pcm: two,
      sampleRate: SR,
      startMs: 0,
      transcribe: async () => texts[n++] ?? '',
      power: () => AC,
      yieldToUi: async () => {}
    })
    expect(result.windows.map((w) => w.text)).toEqual(['questions à la fin.'])
  })
})
