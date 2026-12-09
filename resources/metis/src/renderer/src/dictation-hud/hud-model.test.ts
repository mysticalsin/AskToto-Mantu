import { describe, expect, it } from 'vitest'
import { DICTATION_HUD_WORKLET_NAME, DICTATION_HUD_WORKLET_SRC } from './worklet-src'
import {
  CARET_DOTS,
  CHAMFER_INNER_DOTS,
  CHAMFER_OUTER_DOTS,
  CIRCLE_TICKS,
  GLASS_PILL_BARS,
  METER_BARS,
  PreRollRing,
  SLIT_SEGMENTS,
  SLIVER_DOTS,
  caretMicroDots,
  chamferArcDots,
  circleRadialTicks,
  diffFormattedTokens,
  failureForError,
  formatElapsedClock,
  formatMemoryWhisper,
  formatPasteHint,
  gaussianWaveformBars,
  isFormattedItnToken,
  meterBars,
  slitSegments,
  sliverDots,
  viewLabel
} from './hud-model'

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

describe('meterBars and presence visual models', () => {
  it('maps the newest levels to bar heights, silent bars staying visible', () => {
    expect(meterBars([])).toEqual(new Array(METER_BARS).fill(0.15))
    const bars = meterBars([0, 0, 0, 0, 0, 0.5, 1])
    expect(bars).toHaveLength(METER_BARS)
    expect(bars.at(-1)).toBe(1)
    expect(bars.at(-2)).toBeCloseTo(0.58, 1)
  })

  it('computes 15-bar Gaussian bell waveform peaking in the middle for uniform input', () => {
    const wave = gaussianWaveformBars(new Array(GLASS_PILL_BARS).fill(0.9))
    expect(wave).toHaveLength(GLASS_PILL_BARS)
    expect(wave[7]!).toBeGreaterThan(wave[0]!)
    expect(wave[7]!).toBeGreaterThan(wave[14]!)
  })

  it('computes 8 audio-reactive caret micro-dots and 17 bezel slit segments', () => {
    const quiet = caretMicroDots(0, 0)
    const loud = caretMicroDots(0.95, 0.4)
    expect(quiet).toHaveLength(CARET_DOTS)
    expect(loud).toHaveLength(CARET_DOTS)
    expect(Math.max(...loud)).toBeGreaterThan(Math.max(...quiet))

    const slit = slitSegments([0.2, 0.6, 0.8])
    expect(slit).toHaveLength(SLIT_SEGMENTS)
    expect(slit.every((v) => v >= 0.18 && v <= 1)).toBe(true)

    const ticks = circleRadialTicks(0.85, 0.2)
    expect(ticks).toHaveLength(CIRCLE_TICKS)
    expect(ticks.every((v) => v >= 0.28 && v <= 1)).toBe(true)

    const sliver = sliverDots([0.1, 0.5, 0.9])
    expect(sliver).toHaveLength(SLIVER_DOTS)
    expect(sliver.every((v) => v >= 0.2 && v <= 1)).toBe(true)

    const chamfer = chamferArcDots(0.75, 0.5)
    expect(chamfer.inner).toHaveLength(CHAMFER_INNER_DOTS)
    expect(chamfer.outer).toHaveLength(CHAMFER_OUTER_DOTS)
  })

  it('formats tabular elapsed clock, memory whisper, and paste recovery hint without em dashes', () => {
    expect(formatElapsedClock(0)).toBe('00:00')
    expect(formatElapsedClock(75)).toBe('01:15')
    expect(formatElapsedClock(3665)).toBe('1:01:05')
    expect(formatMemoryWhisper({ heard: 'amarys', written: 'Amaris' })).toBe('amarys -> Amaris')
    expect(formatPasteHint({ shortcut: 'Cmd+V' })).toBe('Copied. Press Cmd+V')
    expect(formatPasteHint({ shortcut: 'Ctrl+V' })).toBe('Copied. Press Ctrl+V')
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

describe('isFormattedItnToken and diffFormattedTokens', () => {
  it('detects currency, percent, time, decimal, date, and multi-digit ITN tokens', () => {
    for (const token of ['€500', '$250', '£19.99', '25%', '3.5%', '14:30', '9:05', '1,250', '2026-12-08', '42']) {
      expect(isFormattedItnToken(token), token).toBe(true)
    }
    for (const plain of ['', '   ', 'hello', 'tomorrow', 'twenty', 'v2', 'a']) {
      expect(isFormattedItnToken(plain), plain).toBe(false)
    }
  })

  it('keeps common prefixes stable and marks newly appended words as entered', () => {
    expect(diffFormattedTokens('', '')).toEqual([])
    expect(diffFormattedTokens('Send the summary', '   ')).toEqual([])
    expect(diffFormattedTokens('Send the summary', 'Send the summary to legal')).toEqual([
      { text: 'Send', kind: 'stable' },
      { text: 'the', kind: 'stable' },
      { text: 'summary', kind: 'stable' },
      { text: 'to', kind: 'entered' },
      { text: 'legal', kind: 'entered' }
    ])
  })

  it('marks ITN upgrades and trailing punctuation upgrades as snapped', () => {
    expect(diffFormattedTokens('twenty five percent', '25%')).toEqual([{ text: '25%', kind: 'snapped' }])
    expect(diffFormattedTokens('Budget is five hundred euros', 'Budget is €500')).toEqual([
      { text: 'Budget', kind: 'stable' },
      { text: 'is', kind: 'stable' },
      { text: '€500', kind: 'snapped' }
    ])
    expect(diffFormattedTokens('hello', 'hello.')).toEqual([{ text: 'hello.', kind: 'snapped' }])
    expect(diffFormattedTokens('See you tomorrow', 'See you tomorrow.')).toEqual([
      { text: 'See', kind: 'stable' },
      { text: 'you', kind: 'stable' },
      { text: 'tomorrow.', kind: 'snapped' }
    ])
    expect(diffFormattedTokens('Call at', 'Call at 14:30 for $250')).toEqual([
      { text: 'Call', kind: 'stable' },
      { text: 'at', kind: 'stable' },
      { text: '14:30', kind: 'snapped' },
      { text: 'for', kind: 'entered' },
      { text: '$250', kind: 'snapped' }
    ])
  })

  it('always reconstructs normalized next text across arbitrary unicode inputs', () => {
    const samples = [
      '',
      '   ',
      'Bonjour   l’équipe  à 14:30',
      'Réunion prévue pour €1,250.50 demain.',
      '日本語テスト 25% 完了',
      'Café naïve résumé $99!',
      'line1\t\n  line2   42'
    ]
    for (const prev of samples) {
      for (const next of samples) {
        const tokens = diffFormattedTokens(prev, next)
        const normalizedNext = next.trim().replace(/\s+/g, ' ')
        expect(tokens.map((t) => t.text).join(' ')).toBe(normalizedNext)
        if (prev.trim().replace(/\s+/g, ' ') === normalizedNext && normalizedNext.length > 0) {
          expect(tokens.every((t) => t.kind === 'stable')).toBe(true)
        }
      }
    }
  })
})
