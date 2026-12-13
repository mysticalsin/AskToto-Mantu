import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CoachModelOutput } from '@shared/live-coach/analysis'
import type { GroundedFact } from '../features/live-coach/coach-brain-context'
import { buildInstantCoachReflex, mergeCoachReflex } from '../features/live-coach/coach-reflex'

const EU_AI_ACT_EMOTION_RE =
  /\b(frustrated|angry|anxious|nervous|bored|distracted|inattentive|stressed|upset|fearful|annoyed|confused|sad|happy|irritated|hesitant|en col[eè]re|frustr[eé]|stress[eé]|distrait|ennuy[eé]|nerveux|anxieux)\b/i

const OBJECTION_SNIPPETS = [
  'Honestly the rate card feels too expensive for our current Q2 budget',
  'We are also comparing offers with Capgemini and Accenture on this scope',
  'Our infosec team needs GDPR and SOC 2 compliance review before kickoff',
  'I need to check with my boss and procurement for final board approval',
  'We may push this to next quarter because our team is too busy right now',
  'Nous trouvons votre tarif trop cher pour notre budget projet actuel',
  'Nous comparons avec un autre prestataire pour ce projet mais le planning est serre',
  'Il faut valider la conformite RGPD et la securite avec notre equipe hebergement',
  'Je dois voir avec ma direction et les achats pour la validation interne',
  'Ce projet est pas prioritaire et risque d etre decale au trimestre prochain',
  'I will send the revised SOW and architecture diagram by Friday afternoon',
  'Je vous envoie la proposition mise a jour d ici jeudi matin'
] as const

const FILLER_WORDS = [
  'architecture',
  'migration',
  'cloud',
  'azure',
  'timeline',
  'milestone',
  'budget',
  'deliverable',
  'contract',
  'security',
  'roadmap',
  'platform',
  'nous',
  'vous',
  'projet',
  'equipe',
  'client',
  'contrat',
  'deploiement',
  'service'
] as const

const transcriptLineArb = fc.record({
  t: fc.integer({ min: 0, max: 3_600_000 }),
  speaker: fc.constantFrom('them' as const, 'you' as const),
  text: fc.oneof(
    fc.constantFrom(...OBJECTION_SNIPPETS),
    fc
      .tuple(fc.array(fc.constantFrom(...FILLER_WORDS), { minLength: 1, maxLength: 12 }), fc.boolean())
      .map(([words, isQuestion]) => `${words.join(' ')}${isQuestion ? '?' : '.'}`),
    // Include adversarial long-token lines (e.g. long URLs or unbroken identifiers) to verify >=4-word evidenceQuote invariant.
    fc
      .tuple(fc.stringMatching(/^[a-z0-9/_-]{120,160}$/), fc.constantFrom(...OBJECTION_SNIPPETS))
      .map(([longTok, snippet]) => `${longTok} ${snippet}`),
    fc.string({ minLength: 0, maxLength: 180 })
  )
})

const safeGroundedFactArb: fc.Arbitrary<GroundedFact> = fc.record({
  ref: fc.constantFrom('B1', 'B2', 'I1', 'I2'),
  kind: fc.constantFrom('brain' as const, 'intel' as const),
  source: fc.constantFrom('Acme Kickoff', 'Security Pack', 'Q1 Steerco', 'MSA Review'),
  date: fc.constantFrom('2026-11-10', '2026-12-01'),
  text: fc
    .array(fc.constantFrom(...FILLER_WORDS, 'approved', 'confirmed', 'delivered', '\u2014', '\u2013'), {
      minLength: 4,
      maxLength: 24
    })
    .map((words) => words.join(' '))
})

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

describe('live coach reflex and EU AI Act Art. 5(1)(f) invariants (fast-check)', () => {
  it('every emitted insight has a verbatim >=4-word evidenceQuote inside the input transcript', () => {
    fc.assert(
      fc.property(
        fc.array(transcriptLineArb, { minLength: 0, maxLength: 12 }),
        fc.array(safeGroundedFactArb, { minLength: 0, maxLength: 5 }),
        (lines, facts) => {
          const out = buildInstantCoachReflex({ lines }, facts)
          const normalizedTranscript = lines.map((l) => normalizeWs(l.text))

          for (const insight of out.insights ?? []) {
            const words = normalizeWs(insight.evidenceQuote).split(' ').filter(Boolean)
            expect(words.length).toBeGreaterThanOrEqual(4)
            const appearsVerbatim = normalizedTranscript.some((line) => line.includes(insight.evidenceQuote))
            expect(appearsVerbatim).toBe(true)
          }

          for (const capture of out.captures) {
            const words = normalizeWs(capture.quote).split(' ').filter(Boolean)
            expect(words.length).toBeGreaterThanOrEqual(4)
            const appearsVerbatim = normalizedTranscript.some((line) => line.includes(capture.quote))
            expect(appearsVerbatim).toBe(true)
          }
        }
      ),
      { numRuns: 350 }
    )
  })

  it('every emitted say is <= 140 chars, has zero em/en dashes, and zero emotion/attentiveness inference words', () => {
    fc.assert(
      fc.property(
        fc.array(transcriptLineArb, { minLength: 1, maxLength: 10 }),
        fc.array(safeGroundedFactArb, { minLength: 0, maxLength: 5 }),
        (lines, facts) => {
          const out = buildInstantCoachReflex({ lines }, facts)
          for (const insight of out.insights ?? []) {
            expect(insight.say.length).toBeLessThanOrEqual(140)
            expect(insight.say).not.toMatch(/[\u2014\u2013]/)
            expect(insight.say).not.toMatch(EU_AI_ACT_EMOTION_RE)
            expect(insight.why).not.toMatch(EU_AI_ACT_EMOTION_RE)
          }
        }
      ),
      { numRuns: 350 }
    )
  })

  it('mergeCoachReflex never overrides non-empty LLM insights and always rescues null/empty LLM outputs', () => {
    const insightArb = fc.record({
      kind: fc.constantFrom('answer' as const, 'objection' as const, 'risk' as const, 'next-move' as const),
      say: fc.string({ minLength: 5, maxLength: 100 }),
      why: fc.string({ minLength: 5, maxLength: 100 }),
      evidenceQuote: fc.constant('we need a concrete plan'),
      confidence: fc.double({ min: 0.5, max: 1, noNaN: true })
    })
    const captureArb = fc.record({
      kind: fc.constantFrom('person' as const, 'pain' as const, 'commitment' as const, 'tool' as const),
      text: fc.string({ minLength: 3, maxLength: 80 }),
      quote: fc.string({ minLength: 5, maxLength: 80 }),
      by: fc.constantFrom('you' as const, 'them' as const)
    })
    const outputArb: fc.Arbitrary<CoachModelOutput> = fc.record({
      checklist: fc.constant([]),
      captures: fc.array(captureArb, { maxLength: 4 }),
      insights: fc.array(insightArb, { maxLength: 3 })
    })

    fc.assert(
      fc.property(fc.option(outputArb, { nil: null }), outputArb, (llm, reflex) => {
        const merged = mergeCoachReflex(llm, reflex)

        if (llm === null) {
          if ((reflex.insights?.length ?? 0) > 0 || reflex.captures.length > 0) {
            expect(merged).toEqual(reflex)
          } else {
            expect(merged).toBeNull()
          }
          return
        }

        expect(merged).not.toBeNull()
        const llmInsights = llm.insights ?? []
        const reflexInsights = reflex.insights ?? []
        if (llmInsights.length > 0) {
          expect(merged!.insights).toEqual(llmInsights)
        } else {
          expect(merged!.insights).toEqual(reflexInsights.slice(0, 2))
        }
        expect(merged!.captures.length).toBeLessThanOrEqual(8)
      }),
      { numRuns: 350 }
    )
  })

  it('meets the sub-0.5ms average latency invariant (100 calls in < 50ms total)', () => {
    const sampleLines = [
      {
        t: 1000,
        speaker: 'them' as const,
        text: 'Honestly the rate card feels too expensive for our Q2 budget right now.'
      },
      { t: 2000, speaker: 'them' as const, text: 'Can you confirm the Azure cloud migration security roadmap for us?' },
      {
        t: 3000,
        speaker: 'you' as const,
        text: 'I will send the updated Azure cloud migration security roadmap by Friday.'
      },
      { t: 4000, speaker: 'them' as const, text: 'We are also comparing offers with Capgemini and need GDPR sign-off.' }
    ]
    const sampleFacts: GroundedFact[] = [
      {
        ref: 'B1',
        kind: 'brain',
        source: 'Acme Architecture Review',
        date: '2026-12-01',
        text: 'Azure cloud migration security roadmap approved with SOC 2 and GDPR controls.'
      }
    ]

    // Warm up JIT once before measuring.
    buildInstantCoachReflex({ lines: sampleLines }, sampleFacts)

    const start = performance.now()
    for (let i = 0; i < 100; i++) {
      buildInstantCoachReflex({ lines: sampleLines }, sampleFacts)
    }
    const elapsedMs = performance.now() - start
    expect(elapsedMs).toBeLessThan(50)
  })

  it('regression: lines with a leading 140+ char unbroken token still emit a verbatim >=4-word evidenceQuote', () => {
    const longToken = 'https://example.com/' + 'a'.repeat(130)
    const lineText = `${longToken} Honestly the rate card feels too expensive for our Q2 budget`
    const out = buildInstantCoachReflex({
      lines: [{ t: 1000, speaker: 'them', text: lineText }]
    })
    const insight = out.insights?.[0]
    expect(insight).toBeDefined()
    const words = insight!.evidenceQuote.split(' ').filter(Boolean)
    expect(words.length).toBeGreaterThanOrEqual(4)
    expect(lineText).toContain(insight!.evidenceQuote)
  })
})
