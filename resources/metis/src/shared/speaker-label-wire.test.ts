import { describe, expect, it } from 'vitest'
import { toSpeakerFeedLabel } from './speaker-label-wire'

describe('toSpeakerFeedLabel', () => {
  it('maps no label to the empty object', () => {
    expect(toSpeakerFeedLabel(null)).toEqual({})
  })

  it('omits unsure for a confident label and sets it for a low-confidence one', () => {
    expect(toSpeakerFeedLabel({ name: 'Speaker 1', confidence: 'high' })).toEqual({ name: 'Speaker 1' })
    expect(toSpeakerFeedLabel({ name: 'Speaker 1', confidence: 'low' })).toEqual({ name: 'Speaker 1', unsure: true })
  })

  it('carries the merged labels only when there are some', () => {
    const relabel = { 'Speaker 3': 'Speaker 1' }
    expect(toSpeakerFeedLabel({ name: 'Speaker 1', confidence: 'high', relabel })).toEqual({
      name: 'Speaker 1',
      relabel
    })
    expect(toSpeakerFeedLabel({ name: 'Speaker 1', confidence: 'high', relabel: {} })).toEqual({ name: 'Speaker 1' })
  })

  it('sends a nameless label as its relabel alone, so the owner line keeps no name', () => {
    const relabel = { 'Speaker 1': 'Tony' }
    expect(toSpeakerFeedLabel({ name: '', confidence: 'high', relabel })).toEqual({ relabel })
    expect(toSpeakerFeedLabel({ name: '', confidence: 'high' })).toEqual({})
  })

  it('sends nothing but echo for an echo window', () => {
    expect(toSpeakerFeedLabel({ name: '', confidence: 'low', echo: true, relabel: { a: 'b' } })).toEqual({ echo: true })
  })
})
