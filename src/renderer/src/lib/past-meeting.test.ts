import { describe, expect, it } from 'vitest'
import { createLatestGate } from './latest-request'
import {
  openedMeetingStillWanted,
  pastMeetingMarkers,
  reviewMarkerProps,
  withEditedRecap,
  withGeneratedRecap,
  withWrittenRecap,
  type PastMeeting
} from './past-meeting'

const meeting: PastMeeting = {
  file: 'a.md',
  title: 'Acme',
  date: '',
  recap: 'Notes',
  lines: [],
  startedAt: 1,
  confidential: false,
  crmPushedKey: 'crm1',
  clickupPushedKey: 'click1',
  nextStepsPushedKeys: ['step1'],
  recapEdited: true
}

describe('past meeting snapshot markers (Q07)', () => {
  it('carries the durable markers from a read to Review, and none for a live meeting', () => {
    expect(
      pastMeetingMarkers({ ok: true, clickupPushedKey: 'c', nextStepsPushedKeys: ['s'], recapEdited: true })
    ).toEqual({
      crmPushedKey: undefined,
      clickupPushedKey: 'c',
      nextStepsPushedKeys: ['s'],
      recapEdited: true
    })
    expect(reviewMarkerProps(meeting)).toEqual({
      crmPushedKey: 'crm1',
      clickupPushedKey: 'click1',
      nextStepsPushedKeys: ['step1'],
      recapEdited: true
    })
    expect(reviewMarkerProps(null).recapEdited).toBe(false)
  })

  it('a saved edit marks the notes edited', () => {
    expect(withEditedRecap({ ...meeting, recapEdited: false }, 'Mine').recapEdited).toBe(true)
    // A speaker rename writes the notes without editing them, and keeps an earlier edit marked.
    expect(withEditedRecap({ ...meeting, recapEdited: false }, 'Renamed', false).recapEdited).toBeFalsy()
    expect(withEditedRecap({ ...meeting, recapEdited: true }, 'Renamed', false).recapEdited).toBe(true)
  })

  it('a generation clears the flag, but a failed run that wrote the edited text back keeps it', () => {
    expect(withGeneratedRecap(meeting, { text: 'New summary', recapStatus: 'complete' })).toMatchObject({
      recap: 'New summary',
      recapEdited: false
    })
    expect(withGeneratedRecap(meeting, { text: 'Notes', recapStatus: 'incomplete' }).recapEdited).toBe(true)
  })

  it('a summary written into a file reaches the open meeting of that file only', () => {
    const written = { text: 'New summary', recapStatus: 'complete' as const }
    for (const file of ['a.md', '/synthetic/meetings/a.md', 'C:\\synthetic\\meetings\\a.md']) {
      expect(withWrittenRecap(meeting, file, written)).toMatchObject({ file: 'a.md', recap: 'New summary' })
    }
    expect(withWrittenRecap(meeting, '/synthetic/meetings/b.md', written)).toBe(meeting)
    expect(withWrittenRecap(null, 'a.md', written)).toBeNull()
  })
})

describe('openedMeetingStillWanted', () => {
  it('applies the latest open that started and finished on the same view', () => {
    const gate = createLatestGate()
    const token = gate.begin()
    expect(openedMeetingStillWanted(gate, token, 'history', 'history')).toBe(true)
  })

  it('drops an open that a newer open replaced', () => {
    const gate = createLatestGate()
    const slow = gate.begin()
    gate.begin()
    expect(openedMeetingStillWanted(gate, slow, 'history', 'history')).toBe(false)
  })

  it('drops an open whose view was left while it was in flight', () => {
    const gate = createLatestGate()
    const token = gate.begin()
    expect(openedMeetingStillWanted(gate, token, 'history', 'answer')).toBe(false)
    expect(openedMeetingStillWanted(gate, token, 'brain', 'brain')).toBe(true)
  })
})
