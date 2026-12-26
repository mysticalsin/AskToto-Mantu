import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { detectLiveReflex, REFLEX_LABELS, type ReflexKind } from './reflex'

const turn = (speaker: TranscriptLine['speaker'], text: string, t = 1_000, provisional = false): TranscriptLine => ({
  speaker,
  text,
  t,
  ...(provisional ? { provisional: true } : {})
})

describe('detectLiveReflex', () => {
  it('detects all five reflex kinds across English and French buyer turns', () => {
    const cases: Array<[string, ReflexKind]> = [
      ['Your proposal is 25% above our Q3 budget.', 'pricing'],
      ['Vos tarifs sont trop chers pour ce trimestre.', 'pricing'],
      ['We are already using an alternative platform.', 'competitor'],
      ['Nous comparons deux concurrents sur ce dossier.', 'competitor'],
      ['Our legal team needs SOC2 and GDPR compliance proof.', 'security'],
      ['Quelle est votre conformité RGPD et sécurité?', 'security'],
      ['The migration deadline is a hard blocker for Q2.', 'timeline'],
      ['Les délais de déploiement risquent un retard.', 'timeline'],
      ['Can you walk us through onboarding for 40 reps', 'question'],
      ['Combien de temps faut-il pour lancer le pilote', 'question'],
      ['Does it support offline transcripts?', 'question']
    ]

    for (const [text, expectedKind] of cases) {
      const reflex = detectLiveReflex([turn('them', text)], 0, 5_000)
      expect(reflex, text).toEqual({
        kind: expectedKind,
        label: REFLEX_LABELS[expectedKind],
        matchedText: text,
        detectedAtMs: 5_000
      })
    }
  })

  it('enforces priority order pricing > competitor > security > timeline > question on multi-signal turns', () => {
    const pricingAndCompetitor = detectLiveReflex(
      [turn('them', 'Your proposal is 25% above our Q3 budget, and we are already comparing another vendor.')],
      0,
      100
    )
    expect(pricingAndCompetitor?.kind).toBe('pricing')

    const competitorAndSecurity = detectLiveReflex(
      [turn('them', 'Our incumbent already passed GDPR compliance, can you match their deadline?')],
      0,
      100
    )
    expect(competitorAndSecurity?.kind).toBe('competitor')

    const securityAndTimeline = detectLiveReflex(
      [turn('them', 'Legal compliance review could delay our migration deadline?')],
      0,
      100
    )
    expect(securityAndTimeline?.kind).toBe('security')

    const timelineAndQuestion = detectLiveReflex(
      [turn('them', 'How will we avoid a rollout blocker before the deadline?')],
      0,
      100
    )
    expect(timelineAndQuestion?.kind).toBe('timeline')
  })

  it('never triggers on you speaker lines or provisional lines', () => {
    const lines: TranscriptLine[] = [
      turn('you', 'What is your Q3 budget and pricing target?'),
      turn('you', 'Are you comparing another competitor or security compliance tool?'),
      turn('them', 'This pricing is too expensive for our budget', 2_000, true),
      turn('them', 'What is the timeline?', 3_000, true)
    ]
    expect(detectLiveReflex(lines, 0, 4_000)).toBeNull()
  })

  it('inspects only lines from sinceIndex onward and checks newest first', () => {
    const lines: TranscriptLine[] = [
      turn('them', 'Your pricing is above our budget', 1_000),
      turn('them', 'We meet every Tuesday with the operations team', 2_000),
      turn('them', 'Legal needs GDPR compliance documentation', 3_000),
      turn('them', 'Sounds good, let us keep going', 4_000)
    ]

    expect(detectLiveReflex(lines, 0, 5_000)?.kind).toBe('security')
    expect(detectLiveReflex(lines, 3, 5_000)).toBeNull()
    expect(detectLiveReflex(lines, -5, 5_000)?.kind).toBe('security')
  })

  it('returns null for neutral statements and empty inputs', () => {
    expect(detectLiveReflex([], 0, 1_000)).toBeNull()
    expect(detectLiveReflex([turn('them', 'Thanks for joining today, we are ready to start.')], 0, 1_000)).toBeNull()
  })

  it('keeps every label free of em dashes, en dashes, and banned AI words', () => {
    const banned =
      /\b(?:delve|landscape|pivotal|crucial|leverage|streamline|empower|foster|robust|cutting-edge|holistic|synergy|paradigm)\b/i
    for (const label of Object.values(REFLEX_LABELS)) {
      expect(label).not.toMatch(/[\u2014\u2013]/)
      expect(label).not.toMatch(banned)
      expect(label.length).toBeLessThanOrEqual(64)
    }
  })

  it('property: never produces a reflex when all turns are spoken by you across arbitrary utterances', () => {
    const triggers = [
      'budget',
      'pricing',
      'competitor',
      'already using',
      'GDPR',
      'SOC2',
      'deadline',
      'migration',
      'Can you explain?'
    ]
    for (let seed = 0; seed < 50; seed++) {
      const lines: TranscriptLine[] = triggers.map((word, idx) =>
        turn('you', `Turn ${seed}-${idx}: ${word}`, idx * 1_000)
      )
      expect(detectLiveReflex(lines, 0, 99_000)).toBeNull()
    }
  })

  it('runs in under 1 ms on 500 transcript lines', () => {
    const lines: TranscriptLine[] = Array.from({ length: 500 }, (_, i) =>
      turn(i % 2 === 0 ? 'you' : 'them', `General meeting discussion line number ${i} about daily notes`, i * 500)
    )
    lines[499] = turn('them', 'Your proposal is 25% above our Q3 budget.', 250_000)

    // Warm up JIT once before timing, then assert the median over 25 runs so a single OS preemption
    // or GC pause on a shared CI runner cannot flake a sub-millisecond budget.
    detectLiveReflex(lines, 0, 250_000)

    const samples: number[] = []
    let result: ReturnType<typeof detectLiveReflex> = null
    for (let i = 0; i < 25; i += 1) {
      const start = performance.now()
      result = detectLiveReflex(lines, 0, 250_000)
      samples.push(performance.now() - start)
    }
    samples.sort((a, b) => a - b)
    const medianMs = samples[Math.floor(samples.length / 2)]

    expect(result?.kind).toBe('pricing')
    expect(medianMs).toBeLessThan(1)
  })
})
