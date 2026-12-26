import { describe, expect, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { readMeetingFields } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'

const STARTED = 1_700_000_000_000

function meeting(mode: string, title: string): SaveMeeting {
  return { title, mode, startedAt: STARTED, lines: [], recap: '' }
}

function saved(mode: string, title: string): string {
  return buildMeetingSaveDocument({
    meeting: meeting(mode, title),
    title,
    mode,
    started: STARTED,
    durationMin: 5,
    participants: [],
    tags: [],
    summaryOnly: false,
    transcript: ''
  })
}

describe('saved meeting mode follows the one classification', () => {
  it('writes interview for a general mode when the title names an interview', () => {
    const doc = saved('general', 'Candidate interview')
    expect(readMeetingFields(doc).mode).toBe('interview')
    expect(doc).toContain('· interview ·')
    expect(doc).not.toContain('· general ·')
    const draft = buildDraftTranscriptDocument(
      meeting('general', 'Candidate interview'),
      STARTED,
      'Candidate interview',
      ''
    )
    expect(readMeetingFields(draft).mode).toBe('interview')
  })

  it('keeps an explicit sales mode and folds a retired id', () => {
    expect(readMeetingFields(saved('sales', 'Candidate interview')).mode).toBe('sales')
    expect(saved('sales', 'Candidate interview')).toContain('· sales ·')
    expect(readMeetingFields(saved('recruiting', 'Sync')).mode).toBe('interview')
    expect(readMeetingFields(saved('presentation', 'Sync')).mode).toBe('meeting')
    expect(readMeetingFields(saved('', '')).mode).toBe('general')
    const draft = buildDraftTranscriptDocument(
      meeting('sales', 'Candidate interview'),
      STARTED,
      'Candidate interview',
      ''
    )
    expect(readMeetingFields(draft).mode).toBe('sales')
  })

  it('writes meeting for a generic mode when the title is a kickoff or a 1:1', () => {
    expect(readMeetingFields(saved('general', 'Sprint kickoff - Acme')).mode).toBe('meeting')
    expect(readMeetingFields(saved('general', '1:1 with Ada')).mode).toBe('meeting')
    expect(readMeetingFields(saved('meeting', 'Helpdesk ticket')).mode).toBe('meeting')
    const draft = buildDraftTranscriptDocument(meeting('general', 'Weekly sync'), STARTED, 'Weekly sync', '')
    expect(readMeetingFields(draft).mode).toBe('meeting')
  })
})
