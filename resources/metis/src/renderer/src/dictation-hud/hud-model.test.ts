import { describe, expect, it } from 'vitest'
import { DICTATION_HUD_WORKLET_NAME, DICTATION_HUD_WORKLET_SRC } from './worklet-src'
import { METER_BARS, PreRollRing, failureForError, meterBars, partialLabel, viewLabel } from './hud-model'

const frame = (v: number): Float32Array => new Float32Array(1024).fill(v)

describe('PreRollRing', () => {
  it('keeps about the pre-roll window of the newest frames and drops older ones', () => {
    const ring = new PreRollRing(300)
    for (let i = 0; i < 20; i++) ring.push(frame(i), 1000 + i * 64)
    expect(ring.size).toBeLessThanOrEqual(6)
    const drained = ring.drain(1000 + 19 * 64 + 10)
    expect(drained.at(-1)?.[0]).toBe(19)
    expect(ring.size).toBe(0)
  })

  it('hands back nothing that is far older than the window (audio from before the person meant to dictate)', () => {
    const ring = new PreRollRing(300)
    ring.push(frame(1), 1000)
    expect(ring.drain(1000 + 5_000)).toEqual([])
  })

  it('keeps speech from the key-down until the turn opens, and still drops audio from long before the key', () => {
    const ring = new PreRollRing(450)
    ring.push(frame(99), 0)
    ring.arm(2_000)
    for (let i = 0; i < 30; i++) ring.push(frame(i), 2_000 + i * 64)
    const drained = ring.drain(2_000 + 29 * 64)
    expect(drained[0]?.[0]).toBe(0)
    expect(drained.at(-1)?.[0]).toBe(29)
    expect(drained.some((samples) => samples[0] === 99)).toBe(false)
  })

  it('forgets armed audio older than the arm window', () => {
    const ring = new PreRollRing(450)
    ring.arm(0)
    const count = 80
    for (let i = 0; i < count; i++) ring.push(frame(i), i * 64)
    const now = (count - 1) * 64
    const drained = ring.drain(now)
    expect(drained.at(-1)?.[0]).toBe(count - 1)
    expect(drained[0]?.[0]).toBeGreaterThan(0)
    expect(now - (drained[0]?.[0] as number) * 64).toBeLessThanOrEqual(3_000 + 64)
  })
})

describe('meterBars', () => {
  it('maps the newest levels to bar heights, silent bars staying visible', () => {
    expect(meterBars([])).toEqual(new Array(METER_BARS).fill(0.15))
    const bars = meterBars([0, 0, 0, 0, 0, 0.5, 1])
    expect(bars).toHaveLength(METER_BARS)
    expect(bars.at(-1)).toBe(1)
    expect(bars.at(-2)).toBeCloseTo(0.58, 1)
  })
})

describe('partialLabel', () => {
  it('keeps a short line and shows the newest words of a long one', () => {
    expect(partialLabel('  hello   there ')).toBe('hello there')
    const long = 'one two three four five six seven eight nine ten eleven twelve'
    expect(partialLabel(long).endsWith('twelve')).toBe(true)
    expect(partialLabel(long).length).toBeLessThanOrEqual(42)
  })
})

describe('viewLabel', () => {
  it('shows the failure sentence, and a fixed word for every other state', () => {
    expect(viewLabel({ state: 'failed', message: 'The microphone is not available.' })).toBe('The microphone is not available.')
    expect(viewLabel({ state: 'listening', message: null })).toBe('Listening')
    expect(viewLabel({ state: 'failed', message: null })).toBe('Not typed')
  })
})

describe('failureForError', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['NotFoundError', 'missing'],
    ['NotReadableError', 'busy'],
    ['SomethingElse', 'unavailable']
  ] as const)('%s is %s', (name, reason) => {
    expect(failureForError({ name })).toBe(reason)
  })
  it('treats a non-error as unavailable', () => {
    expect(failureForError(null)).toBe('unavailable')
  })
})

describe('worklet source', () => {
  it('registers the processor under its name, never seals and answers a flush', () => {
    expect(DICTATION_HUD_WORKLET_SRC).toContain(`registerProcessor('${DICTATION_HUD_WORKLET_NAME}'`)
    expect(DICTATION_HUD_WORKLET_SRC).toContain("event.data === 'flush'")
    expect(DICTATION_HUD_WORKLET_SRC).not.toContain('seal')
    expect(DICTATION_HUD_WORKLET_SRC).toContain('const FRAME_SAMPLES = 1024')
  })
})
