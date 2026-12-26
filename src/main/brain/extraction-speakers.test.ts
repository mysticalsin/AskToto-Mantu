import { describe, expect, it } from 'vitest'
import { parseExtractionPayload } from './extraction-normalization'

describe('extraction drops anonymous speakers', () => {
  it('keeps a read name and drops Speaker A, Speaker 1, and the warming notice', () => {
    const raw = JSON.stringify({
      title24: 'Intro call',
      commitments: [],
      people: [
        { name: 'Nia Quill' },
        { name: 'Speaker A' },
        { name: 'Speaker 1' },
        { name: 'Speaker separation is warming up' },
        { name: 'Them' }
      ]
    })
    const out = parseExtractionPayload(raw)
    expect(out.people.map((person) => person.name)).toEqual(['Nia Quill'])
  })
})
