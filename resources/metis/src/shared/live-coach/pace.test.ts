import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { paceSignals } from './pace'

const T0 = 1_700_000_000_000
const line = (speaker: TranscriptLine['speaker'], t: number, text = 'one two three four five six', extra = {}) =>
  ({ speaker, text, t, ...extra }) as TranscriptLine
const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

const youRun = [line('you', T0), line('you', T0 + 30_000), line('you', T0 + 60_000), line('you', T0 + 95_000)]

describe('paceSignals monologue', () => {
  it('measures the trailing run of you lines from its first line to its last', () => {
    expect(paceSignals(youRun, T0 + 100_000).monologueMs).toBe(95_000)
  })

  it('starts the run at the reply that came before it', () => {
    const lines = [youRun[0], youRun[1], youRun[2], line('them', T0 + 70_000), youRun[3]].sort((a, b) => a.t - b.t)
    expect(paceSignals(lines, T0 + 100_000).monologueMs).toBe(25_000)
  })

  it('is zero once the last line is older than 15 s', () => {
    expect(paceSignals(youRun, youRun[3].t + 16_000).monologueMs).toBe(0)
  })

  it('is zero when the newest line is from them', () => {
    expect(paceSignals([...youRun, line('them', T0 + 99_000)], T0 + 100_000).monologueMs).toBe(0)
  })

  it('ignores a provisional trailing line and unknown speakers', () => {
    const withProvisional = [...youRun, line('them', T0 + 99_000, 'hello there', { provisional: true })]
    expect(paceSignals(withProvisional, T0 + 100_000).monologueMs).toBe(95_000)
    const withUnknown = [...youRun, line('unknown', T0 + 99_000)]
    expect(paceSignals(withUnknown, T0 + 100_000).monologueMs).toBe(95_000)
  })
})

describe('paceSignals share', () => {
  const now = T0 + 600_000

  it('is the you words over all words in the last 5 minutes', () => {
    const lines = [line('you', now - 60_000, words(70)), line('them', now - 50_000, words(30))]
    expect(paceSignals(lines, now).youShare5m).toBeCloseTo(0.7, 5)
  })

  it('is null under 40 words', () => {
    const lines = [line('you', now - 60_000, words(20)), line('them', now - 50_000, words(19))]
    expect(paceSignals(lines, now).youShare5m).toBeNull()
  })

  it('does not count lines older than 5 minutes', () => {
    const lines = [
      line('you', now - 400_000, words(500)),
      line('you', now - 60_000, words(10)),
      line('them', now - 50_000, words(40))
    ]
    expect(paceSignals(lines, now).youShare5m).toBeCloseTo(0.2, 5)
  })

  it('does not treat a missing other side as you speaking the whole window', () => {
    const lines = [line('you', now - 60_000, words(50))]
    expect(paceSignals(lines, now, { farSideCaptured: false }).youShare5m).toBeNull()
  })

  it('does not count unknown speakers or provisional lines', () => {
    const lines = [
      line('you', now - 60_000, words(30)),
      line('them', now - 50_000, words(30)),
      line('unknown', now - 40_000, words(300)),
      line('you', now - 30_000, words(300), { provisional: true })
    ]
    expect(paceSignals(lines, now).youShare5m).toBeCloseTo(0.5, 5)
  })
})
