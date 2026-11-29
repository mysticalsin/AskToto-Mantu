import { describe, expect, it } from 'vitest'
import { END_MEETING_LABEL } from '@shared/meeting-labels'
import { emptyIntelligenceLines } from '@shared/intelligence-pass'
import { emptyHistoryCopy, emptyMeetingInvite, historyListWait } from './list-status'

describe('History empty state (PE-9)', () => {
  it('points at the real button label, from the shared constant', () => {
    expect(emptyHistoryCopy('')).toContain('Start listening')
    expect(emptyHistoryCopy('')).toContain(END_MEETING_LABEL)
    expect(emptyHistoryCopy('  ')).toContain(END_MEETING_LABEL)
    expect(emptyHistoryCopy('')).not.toContain('End & review')
  })

  it('does not call the first load a search', () => {
    expect(historyListWait('')).toBe('Checking whether any meeting is saved.')
    expect(historyListWait('  ')).toBe('Checking whether any meeting is saved.')
    expect(historyListWait('acme')).toBe('Searching')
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

describe('empty intelligence dashboard', () => {
  it('keeps the invitation to save a meeting until devices are known', () => {
    expect(emptyIntelligenceLines().subtitle).toBe('Save a meeting to build this.')
    expect(emptyIntelligenceLines(null, true).body).toContain('Save a meeting first.')
    expect(emptyIntelligenceLines(true, true).subtitle).toBe('Save a meeting to build this.')
  })

  it('does not ask for a meeting when nothing can be heard', () => {
    const lines = emptyIntelligenceLines(false, true)
    expect(lines.title).toBe('Nothing to build yet')
    expect(lines.subtitle).toBe('No microphone or speaker was found.')
    expect(lines.body).toBe('There is no meeting audio on this computer, so intelligence has nothing to read.')
    expect(lines.body).not.toMatch(/Save a meeting/)
  })
})

describe('empty time-saved invitation', () => {
  it('keeps the ordinary invitation until the device list is known', () => {
    expect(emptyMeetingInvite('writeup')).toBe(
      'Summarize your first meeting and the write-up estimate shows up here.'
    )
    expect(emptyMeetingInvite('saved', true)).toBe('Summarize your first meeting to see the time you save.')
  })

  it('does not invite a summary when nothing can be heard', () => {
    expect(emptyMeetingInvite('writeup', false, true)).toBe(
      'No microphone or speaker was found, so there is no meeting write-up to estimate.'
    )
    expect(emptyMeetingInvite('saved', false, true)).toBe(
      'No microphone or speaker was found, so there is no time saved to show.'
    )
    expect(emptyMeetingInvite('writeup', false, true)).not.toMatch(/Summarize/)
  })
})
