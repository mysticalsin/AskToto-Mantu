import { describe, it, expect } from 'vitest'
import {
  FIRST_PARTIAL_MS,
  LIVE_WINDOW_CAP_MS,
  OPENING_PARTIAL_MS,
  bestQualityFeelsLive,
  ttfcBudgetMs
} from './asr-latency'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('TTFC scheduling budget — Best must not wait on the 6s cap', () => {
  it('first partial is well under the live monologue cap', () => {
    expect(FIRST_PARTIAL_MS).toBeLessThan(LIVE_WINDOW_CAP_MS / 2)
    expect(FIRST_PARTIAL_MS).toBe(640)
  })

  it('a weak machine shows its first words within 5 s, with a 1.5 s decode, although it previews only once', () => {
    expect(ttfcBudgetMs({ partialMs: OPENING_PARTIAL_MS, decodeMs: 1500 })).toBeLessThan(5000)
    expect(OPENING_PARTIAL_MS).toBeGreaterThan(FIRST_PARTIAL_MS)
  })

  it('Best scheduling + a 400ms stub decode stays under 2s', () => {
    expect(ttfcBudgetMs({ decodeMs: 400 })).toBe(1040)
    expect(bestQualityFeelsLive(400)).toBe(true)
  })

  it('the worklet actually emits a first partial at FIRST_PARTIAL_SAMPLES (source contract)', () => {
    const src = readFileSync(join(__dirname, '../renderer/src/lib/whisper-worklet-src.ts'), 'utf8')
    expect(src).toMatch(/PARTIAL_SAMPLES/)
    expect(src).toMatch(/partial: true/)
    expect(src).toMatch(/emitPartial/)
  })
})
