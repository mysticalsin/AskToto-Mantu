import { describe, expect, it } from 'vitest'
import { scoreRecallBatch, scoreRecallCandidate } from './brain/recall-ranking'
import { analyzePcm16Native, loadNativeAccel, pcm16ToFloat32Native } from './native-accel'

describe('Rust native-accel parity with JS reference', () => {
  it('loads the compiled Rust N-API addon on supported hosts and matches JS recall scoring bit-for-bit', () => {
    const addon = loadNativeAccel()
    expect(addon).not.toBeNull()

    const nowMs = Date.parse('2026-12-16T12:00:00Z')
    const temporalWindow = { start: '2026-11-15', end: '2026-12-15' }
    const candidates = [
      {
        textNorm: 'marc dupont commitment deliver soc2 compliance report before q4 renewal deadline pricing',
        subjectNorm: 'acme corp marc dupont',
        date: '2026-12-01'
      },
      {
        textNorm: 'sophie martin risque blocage migration cloud securite iso validation sponsor budget',
        subjectNorm: 'sophie martin cloud',
        date: '2026-11-18'
      },
      {
        textNorm: 'unrelated lunch menu pasta salad espresso',
        subjectNorm: 'lunch',
        date: '2025-01-10'
      },
      {
        textNorm: 'contrat msa tarif tjm marge client decideur echeance',
        subjectNorm: 'client decideur',
        date: ''
      }
    ]
    const rawTokens = ['de', 'le', 'securite', 'conformite', 'renouvellement', 'deliverabl']

    const batch = scoreRecallBatch(candidates, rawTokens, { temporalWindow, nowMs })
    const expected = candidates.map((c) =>
      scoreRecallCandidate({ ...c, rawTokens, temporalWindow, nowMs })
    )
    expect(batch).toEqual(expected)
  })

  it('analyzes PCM16 audio frames and converts Int16LE to Float32 accurately', () => {
    const samples = 1600
    const buf = Buffer.alloc(samples * 2)
    let sumSq = 0
    let peak = 0
    for (let i = 0; i < samples; i++) {
      const s = Math.round(Math.sin(i * 0.1) * 12000)
      buf.writeInt16LE(s, i * 2)
      const v = s / 32768
      sumSq += v * v
      peak = Math.max(peak, Math.abs(v))
    }
    const stats = analyzePcm16Native(buf)
    expect(stats).not.toBeNull()
    expect(stats!.sampleCount).toBe(samples)
    expect(stats!.rms).toBeCloseTo(Math.sqrt(sumSq / samples), 6)
    expect(stats!.peak).toBeCloseTo(peak, 6)
    expect(stats!.zeroCrossings).toBeGreaterThan(40)

    const f32 = pcm16ToFloat32Native(buf)
    expect(f32).not.toBeNull()
    expect(f32!.length).toBe(samples)
    expect(f32![10]).toBeCloseTo(buf.readInt16LE(20) / 32768, 6)
  })
})
