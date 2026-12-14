import { describe, expect, it } from 'vitest'
import { collectReviewParticipants } from './ReviewParticipants'

describe('collectReviewParticipants', () => {
  it('merges named speakers and Outlook invitation attendees while skipping anonymous placeholders', () => {
    const names = collectReviewParticipants(
      [{ name: 'Speaker 1' }, { name: 'Marie Laurent' }, { name: 'You' }, { name: 'Speaker A' }],
      ['Marie Laurent', 'Paul Martin', 'Speaker 2']
    )
    expect(names).toEqual(['Marie Laurent', 'Paul Martin'])
  })
})
