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
    expect(emptyHistoryCopy('acme', false)).toBe('No matching meetings.')
  })

  it('asks for a microphone when this computer has none', () => {
    expect(emptyHistoryCopy('', false)).toBe(
      'No meetings saved yet. Connect a microphone, then choose Start listening.'
    )
    expect(emptyHistoryCopy('', false)).not.toContain(END_MEETING_LABEL)
    expect(emptyHistoryCopy('', false, true)).toBe('No meetings saved yet. No microphone or speaker was found.')
    expect(emptyHistoryCopy('', false, true)).not.toContain('Connect a microphone')
    expect(emptyHistoryCopy('', null)).toContain('Start listening')
    expect(emptyHistoryCopy('', true)).toContain(END_MEETING_LABEL)
  })
})
