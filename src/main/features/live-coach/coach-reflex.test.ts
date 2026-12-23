import { describe, expect, it } from 'vitest'
import { buildInstantCoachReflex, mergeCoachReflex } from './coach-reflex'

describe('coach-reflex (100x live coach commitment captures)', () => {
  it('never writes a line to say: an objection is for the model, or for silence', () => {
    const out = buildInstantCoachReflex({
      lines: [
        { t: 1000, speaker: 'them', text: 'Honestly the rate card feels too expensive for our current Q2 budget.' },
        { t: 2000, speaker: 'them', text: 'Security review is done and GDPR signoff is in, nothing else from us.' }
      ]
    })
    expect(out.insights ?? []).toEqual([])
  })

  it('captures an explicit commitment', () => {
    const out = buildInstantCoachReflex({
      lines: [{ t: 2000, speaker: 'you', text: 'I will send the updated migration proposal by Friday.' }]
    })
    expect(out.captures).toHaveLength(1)
    expect(out.captures[0]).toMatchObject({ kind: 'commitment', by: 'you' })
  })

  it('keeps a promise made on the same line as something done on the spot', () => {
    const out = buildInstantCoachReflex({
      lines: [{ t: 1000, speaker: 'you', text: 'Let me share my screen. Then I will send you the revised proposal.' }]
    })
    expect(out.captures).toHaveLength(1)
    expect(out.captures[0]?.quote).toContain('send you the revised proposal')
  })

  it('leaves a failed model reply failed, and never adds an insight to a silent one', () => {
    const reflex = buildInstantCoachReflex({
      lines: [{ t: 1000, speaker: 'them', text: 'I will send our budget figures tomorrow, it is too expensive.' }]
    })
    expect(mergeCoachReflex(null, reflex)).toBeNull()
    expect(mergeCoachReflex({ checklist: [], captures: [], insights: [] }, reflex)?.insights).toEqual([])
  })
})
