import { describe, expect, it } from 'vitest'
import {
  DICTATION_BUDGET_MS,
  PARAKEET_V3_DEFAULTS,
  probedParakeetCandidates,
  shipCandidate,
  type CandidateMeasurement
} from './parakeet-v3-candidates'

const measured = (patch: Partial<CandidateMeasurement>): CandidateMeasurement => ({
  id: 'threads',
  available: true,
  werDelta: 0,
  latencyMsDelta: 0,
  dictationP95Ms: 400,
  accuracyDroppedOnAnyFixture: false,
  ...patch
})

describe('Parakeet v3 ship gate', () => {
  it('keeps the current decode defaults', () => {
    expect(PARAKEET_V3_DEFAULTS).toEqual({
      provider: 'cpu',
      decodingMethod: 'greedy_search',
      hotwords: false,
      modelFile: 'int8'
    })
    expect(DICTATION_BUDGET_MS).toBe(700)
  })

  it('ships a faster candidate only when the text is byte-identical and no fixture got worse', () => {
    expect(shipCandidate(measured({ latencyMsDelta: -40, werDelta: 0 })).ship).toBe(false)
    expect(shipCandidate(measured({ latencyMsDelta: -40, werDelta: 0, byteIdentical: false })).reason).toBe(
      'text changed'
    )
    expect(shipCandidate(measured({ latencyMsDelta: -40, werDelta: 0, byteIdentical: true })).ship).toBe(true)
    expect(shipCandidate(measured({ latencyMsDelta: -40, werDelta: 0.01, byteIdentical: true })).ship).toBe(false)
    expect(
      shipCandidate(measured({ latencyMsDelta: -40, accuracyDroppedOnAnyFixture: true, byteIdentical: true })).ship
    ).toBe(false)
  })

  it('ships an accuracy gain only inside the dictation budget', () => {
    expect(shipCandidate(measured({ werDelta: -0.02, latencyMsDelta: 20, dictationP95Ms: 700 })).ship).toBe(true)
    expect(shipCandidate(measured({ werDelta: -0.02, latencyMsDelta: 20, dictationP95Ms: 701 })).ship).toBe(false)
    expect(shipCandidate(measured({ werDelta: -0.02, latencyMsDelta: 0, dictationP95Ms: null })).ship).toBe(false)
  })

  it('ships a faster accuracy gain only inside the dictation budget', () => {
    const inside = measured({ werDelta: -0.02, latencyMsDelta: -20, dictationP95Ms: 700, byteIdentical: false })
    expect(shipCandidate(inside)).toEqual({ ship: true, reason: 'faster and more accurate' })
    const over = measured({ werDelta: -0.02, latencyMsDelta: -20, dictationP95Ms: 701 })
    expect(shipCandidate(over)).toEqual({ ship: false, reason: 'dictation budget exceeded' })
    const missing = measured({ werDelta: -0.02, latencyMsDelta: -20, dictationP95Ms: null })
    expect(shipCandidate(missing)).toEqual({ ship: false, reason: 'dictation budget exceeded' })
    const nan = measured({ werDelta: -0.02, latencyMsDelta: -20, dictationP95Ms: Number.NaN })
    expect(shipCandidate(nan)).toEqual({ ship: false, reason: 'dictation budget exceeded' })
  })

  it('holds a candidate that was not available or not measured', () => {
    expect(shipCandidate(measured({ available: false, unavailableReason: 'provider missing' })).ship).toBe(false)
    expect(shipCandidate(measured({ werDelta: null, latencyMsDelta: -10 })).ship).toBe(false)
    expect(shipCandidate(measured({ werDelta: 0, latencyMsDelta: null })).ship).toBe(false)
    expect(shipCandidate(measured({ werDelta: 0, latencyMsDelta: 0 })).ship).toBe(false)
  })

  it('holds malformed deltas instead of treating them as a win', () => {
    expect(shipCandidate(measured({ werDelta: Number.NaN, latencyMsDelta: -10 })).ship).toBe(false)
    expect(shipCandidate(measured({ werDelta: 0, latencyMsDelta: Number.POSITIVE_INFINITY })).ship).toBe(false)
    expect(shipCandidate(measured({ id: 'beam', werDelta: -1, dictationP95Ms: Number.NaN })).ship).toBe(false)
  })

  it('the probed machine ships nothing: Core ML token absent, fp16 over the RAM cap, weights not scored', () => {
    const rows = probedParakeetCandidates({
      coremlProviderToken: false,
      fp16ResidentBytes: 1_300_000_000,
      ramBudgetBytes: 900 * 1024 * 1024,
      modelScored: false
    })
    expect(rows.map((row) => row.id)).toEqual(['coreml', 'fp16', 'threads', 'chunk', 'hotwords', 'beam'])
    expect(rows.every((row) => shipCandidate(row).ship === false)).toBe(true)
    expect(rows.find((row) => row.id === 'coreml')?.unavailableReason).toMatch(/cpu/)
    expect(rows.find((row) => row.id === 'fp16')?.unavailableReason).toMatch(/900/)
  })

  it('a scored faster int8 thread change ships only when every fixture text is byte-identical', () => {
    const probe = {
      coremlProviderToken: false,
      fp16ResidentBytes: null,
      ramBudgetBytes: 900 * 1024 * 1024,
      modelScored: true,
      scored: { threads: { werDelta: 0, latencyMsDelta: -30, dictationP95Ms: 500 } }
    }
    expect(shipCandidate(probedParakeetCandidates(probe).find((row) => row.id === 'threads')!).ship).toBe(false)
    const identical = probedParakeetCandidates({
      ...probe,
      scored: { threads: { werDelta: 0, latencyMsDelta: -30, dictationP95Ms: 500, byteIdentical: true } }
    })
    expect(shipCandidate(identical.find((row) => row.id === 'threads')!).ship).toBe(true)
    expect(shipCandidate(identical.find((row) => row.id === 'coreml')!).ship).toBe(false)
    expect(shipCandidate(identical.find((row) => row.id === 'beam')!).ship).toBe(false)
  })

  it('does not ship fp16 without a resident size, or a faster average that lost one fixture', () => {
    const probe = {
      coremlProviderToken: false,
      ramBudgetBytes: 900 * 1024 * 1024,
      modelScored: true,
      scored: {
        fp16: { werDelta: -0.01, latencyMsDelta: -20, dictationP95Ms: 400 },
        threads: { werDelta: 0, latencyMsDelta: -30, dictationP95Ms: 500, fixtureDropped: true }
      }
    }
    for (const fp16ResidentBytes of [null, Number.NaN, 0, -1]) {
      const rows = probedParakeetCandidates({ ...probe, fp16ResidentBytes })
      const fp16 = rows.find((row) => row.id === 'fp16')
      expect(fp16?.available).toBe(false)
      expect(shipCandidate(fp16!).ship).toBe(false)
      expect(fp16?.unavailableReason).toMatch(/900/)
    }
    const heldThreads = probedParakeetCandidates({ ...probe, fp16ResidentBytes: null })
    expect(shipCandidate(heldThreads.find((row) => row.id === 'threads')!).ship).toBe(false)
    const unmeasured = measured({ werDelta: Number.NaN, latencyMsDelta: -1, accuracyDroppedOnAnyFixture: false })
    expect(shipCandidate(unmeasured).reason).toBe('not measured')
  })
})
