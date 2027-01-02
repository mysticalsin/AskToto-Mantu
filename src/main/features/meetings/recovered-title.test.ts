import { describe, expect, it, vi } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import {
  buildDraftTranscriptDocument,
  promoteDraftTranscript,
  recoveredDraftIndexFields
} from './draft-transcript-document'
import { readMeetingFields } from './meeting-document'
import { retitledFromSummary } from './recap-title'
import { parse } from './meeting-document'

vi.mock('electron')

const STARTED = 1_700_000_000_000
const SAID = 'Hi Dana, this is Sam from Northwind. Thank you for making the time today.'
const meeting: SaveMeeting = { title: '', mode: 'meeting', startedAt: STARTED, lines: [], recap: '' }
const recovered = (title: string): string =>
  promoteDraftTranscript(
    buildDraftTranscriptDocument(meeting, STARTED, title, `**[10:00:00] Them:** ${SAID}`, undefined)
  )

describe('title of a recovered meeting', () => {
  it('does not name the meeting by its first words, and lets a later summary name it', () => {
    const text = recovered('Hi Dana, this is Sam from Northwind. Thank you…')
    expect(readMeetingFields(text).title).toBe('Recovered meeting')
    expect(text).toContain('\n# Recovered meeting\n')
    expect(recoveredDraftIndexFields(text).title).toBe('Recovered meeting')
    const titled = retitledFromSummary(parse(text)!, '## Title\nNorthwind hosting terms\n')
    expect(titled.lines).toContain('title: "Northwind hosting terms"')
  })

  it('keeps a title that was not said in the meeting', () => {
    const text = recovered('Weekly sync')
    expect(readMeetingFields(text).title).toBe('Weekly sync')
    expect(recoveredDraftIndexFields(text).title).toBe('Weekly sync')
  })
})
