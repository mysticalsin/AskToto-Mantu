import { describe, expect, it } from 'vitest'
import { buildInstantCoachReflex, mergeCoachReflex } from './coach-reflex'

describe('coach-reflex (100x live coach deterministic layer)', () => {
  it('surfaces verbatim English & French objection reframes with exact >=4-word evidence quotes', () => {
    const en = buildInstantCoachReflex({
      lines: [
        {
          t: 1000,
          speaker: 'them',
          text: 'Honestly the rate card feels too expensive for our current Q2 budget right now.'
        }
      ]
    })
    const enInsights = en.insights ?? []
    expect(enInsights).toHaveLength(1)
    expect(enInsights[0]?.kind).toBe('objection')
    expect(enInsights[0]?.evidenceQuote.split(' ').length).toBeGreaterThanOrEqual(4)
    expect(enInsights[0]?.say.length).toBeLessThanOrEqual(140)
    expect(enInsights[0]?.say).not.toMatch(/[\u2014\u2013]/)

    const fr = buildInstantCoachReflex({
      lines: [
        {
          t: 2000,
          speaker: 'them',
          text: 'Nous comparons aussi avec Capgemini pour ce projet mais le delai est serre.'
        }
      ]
    })
    const frInsights = fr.insights ?? []
    expect(frInsights).toHaveLength(1)
    expect(frInsights[0]?.kind).toBe('objection')
    expect(frInsights[0]?.say).toContain('delivery')
  })

  it('matches grounded Brain/Intel facts to direct questions and captures explicit commitments', () => {
    const out = buildInstantCoachReflex(
      {
        lines: [
          {
            t: 1000,
            speaker: 'them',
            text: 'Did you confirm the SOC2 encryption architecture for our Azure migration?'
          },
          {
            t: 2000,
            speaker: 'you',
            text: 'I will send the updated Azure migration proposal and pricing by Friday.'
          }
        ]
      },
      [
        {
          ref: 'B1',
          kind: 'brain',
          source: 'Acme Kickoff',
          date: '2026-12-01',
          text: 'SOC2 encryption architecture for Azure migration approved with customer-managed keys.'
        }
      ]
    )
    const outInsights = out.insights ?? []
    expect(outInsights[0]?.kind).toBe('answer')
    expect(outInsights[0]?.sourceRef).toBe('B1')
    expect(out.captures).toHaveLength(1)
    expect(out.captures[0]?.kind).toBe('commitment')
    expect(out.captures[0]?.by).toBe('you')
  })

  it('never overrides LLM insights and rescues failed/empty LLM replies cleanly', () => {
    const reflex = buildInstantCoachReflex({
      lines: [{ t: 1000, speaker: 'them', text: 'We need security review and GDPR signoff before starting.' }]
    })
    const rescued = mergeCoachReflex(null, reflex)
    expect(rescued?.insights?.[0]?.kind).toBe('objection')

    const llmOutput = {
      checklist: [],
      captures: [],
      insights: [
        {
          kind: 'next-move' as const,
          say: 'Custom LLM question here.',
          why: 'LLM reason.',
          evidenceQuote: 'We need security review and GDPR signoff',
          confidence: 0.92
        }
      ]
    }
    const merged = mergeCoachReflex(llmOutput, reflex)
    expect(merged?.insights).toEqual(llmOutput.insights)
  })
})
