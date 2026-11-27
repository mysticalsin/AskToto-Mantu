import { describe, expect, it } from 'vitest'
import { END_MEETING_LABEL } from '@shared/meeting-labels'
import { emptyHistoryCopy } from './list-status'

describe('History empty state (PE-9)', () => {
  it('points at the real button label, from the shared constant', () => {
    expect(emptyHistoryCopy('')).toContain('Start listening')
    expect(emptyHistoryCopy('')).toContain(END_MEETING_LABEL)
    expect(emptyHistoryCopy('  ')).toContain(END_MEETING_LABEL)
    expect(emptyHistoryCopy('')).not.toContain('End & review')
  })

  it('keeps the search wording for a query with no hits', () => {
    expect(emptyHistoryCopy('acme')).toBe('No matching meetings.')
  })
})
