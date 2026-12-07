import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { LOCAL_ITEMS, localChecklist } from './checklist'

const T = 1_700_000_000_000
const line = (speaker: TranscriptLine['speaker'], text: string, t = T) => ({ speaker, text, t }) as TranscriptLine

describe('localChecklist', () => {
  it('ticks impact on a number with a unit, with that line as the quote', () => {
    expect(localChecklist([line('them', 'it takes 6 hours a week')]).impact).toEqual({
      t: T,
      quote: 'it takes 6 hours a week'
    })
  })

  it('ticks impact for percent, euro and people', () => {
    for (const text of ['we lose 20% of leads', 'it costs 5k a month', 'about 12 personnes', 'a 40 € fee']) {
      expect(localChecklist([line('them', text)]).impact, text).toBeDefined()
    }
  })

  it('ticks timeline on a date phrase in either language', () => {
    expect(localChecklist([line('them', "d'ici la semaine prochaine")]).timeline).toBeDefined()
    expect(localChecklist([line('them', 'we need it by Friday')]).timeline).toBeDefined()
    expect(localChecklist([line('them', 'we want it by the end of the quarter')]).timeline).toBeDefined()
  })

  it('ticks next step on a commitment line', () => {
    expect(localChecklist([line('you', "I'll send the proposal", T + 5)]).nextStep).toEqual({
      t: T + 5,
      quote: "I'll send the proposal"
    })
  })

  it('ticks nothing for vague talk and keeps the earliest tick', () => {
    expect(localChecklist([line('them', 'we use a lot of tools')])).toEqual({})
    const twice = localChecklist([line('them', 'it takes 6 hours', T), line('them', 'and 9 days', T + 1)])
    expect(twice.impact?.t).toBe(T)
  })

  it('ignores provisional lines and unknown speakers and lists only local items', () => {
    expect(localChecklist([{ ...line('them', 'it takes 6 hours'), provisional: true }])).toEqual({})
    expect(localChecklist([line('unknown', 'it takes 6 hours')])).toEqual({})
    expect(LOCAL_ITEMS).toEqual(['impact', 'timeline', 'nextStep'])
  })
})
