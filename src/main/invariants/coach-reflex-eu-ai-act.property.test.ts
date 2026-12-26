import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CoachModelOutput } from '@shared/live-coach/analysis'
import { verifyInsight } from '@shared/live-coach/insight-verify'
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

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

describe('live coach reflex and EU AI Act Art. 5(1)(f) invariants (fast-check)', () => {
  it('every capture has a verbatim >=4-word quote inside the input transcript, and no line to say is made', () => {
    fc.assert(
      fc.property(fc.array(transcriptLineArb, { minLength: 0, maxLength: 12 }), (lines) => {
        const out = buildInstantCoachReflex({ lines })
        const normalizedTranscript = lines.map((l) => normalizeWs(l.text))

        // A pattern match cannot write a line: only the model may, and its line is checked on the card.
        expect(out.insights).toEqual([])
        for (const capture of out.captures) {
          const words = normalizeWs(capture.quote).split(' ').filter(Boolean)
          expect(words.length).toBeGreaterThanOrEqual(4)
          const appearsVerbatim = normalizedTranscript.some((line) => line.includes(capture.quote))
          expect(appearsVerbatim).toBe(true)
        }
      }),
      { numRuns: 350 }
    )
  })

  it('no model line naming a feeling nobody said, or holding a dash, reaches the card', () => {
    const feeling = fc.constantFrom('frustrated', 'angry', 'nervous', 'stressed', 'hesitant', 'stressé', 'nerveux')
    fc.assert(
      fc.property(feeling, fc.constantFrom(...OBJECTION_SNIPPETS), fc.boolean(), (word, said, dash) => {
        const say = dash ? 'Ask them \u2014 what would help?' : `You seem ${word}, what would help?`
        const cue = verifyInsight({
          insight: { kind: 'next-move', say, why: 'It is open.', evidenceQuote: said },
          intensity: 'standard',
          sent: [{ speaker: 'them', text: said, t: 1_000 }],
          sources: [],
          nowMs: 2_000
        })
        expect(cue).toBeNull()
      }),
      { numRuns: 100 }
    )
  })

  it('mergeCoachReflex keeps model lines untouched and never adds one; an unreadable reply stays unread', () => {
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
      insights: fc.array(insightArb, { maxLength: 2 })
    })

    fc.assert(
      fc.property(fc.option(outputArb, { nil: null }), outputArb, (llm, reflex) => {
        const merged = mergeCoachReflex(llm, reflex)
        if (llm === null) {
          expect(merged).toBeNull()
          return
        }
        expect(merged!.insights).toEqual(llm.insights ?? [])
        expect(merged!.captures.slice(0, llm.captures.length)).toEqual(llm.captures)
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

    // Warm up JIT once before measuring.
    buildInstantCoachReflex({ lines: sampleLines })

    const start = performance.now()
    for (let i = 0; i < 100; i++) {
      buildInstantCoachReflex({ lines: sampleLines })
    }
    const elapsedMs = performance.now() - start
    expect(elapsedMs).toBeLessThan(50)
  })

  it('regression: lines with a leading 140+ char unbroken token still give a verbatim >=4-word quote', () => {
    const longToken = 'https://example.com/' + 'a'.repeat(130)
    const lineText = `${longToken} I will send the revised rate card by Friday`
    const out = buildInstantCoachReflex({
      lines: [{ t: 1000, speaker: 'them', text: lineText }]
    })
    const capture = out.captures[0]
    expect(capture).toBeDefined()
    const words = capture!.quote.split(' ').filter(Boolean)
    expect(words.length).toBeGreaterThanOrEqual(4)
    expect(lineText).toContain(capture!.quote)
  })
})
