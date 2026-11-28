import { describe, expect, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { localSpeakerNotes, meetingParticipants } from './speaker-notes'

const t = Date.parse('2026-11-28T12:00:00Z')

describe('meeting notes from detected voices', () => {
  it('says nothing when no voice was labeled, so an empty summary stays empty', () => {
    const lines = [{ speaker: 'you' as const, text: 'We agreed to review the proposal.', t }]
    expect(localSpeakerNotes(lines)).toBe('')
    expect(meetingParticipants(lines)).toEqual(['You'])
  })

  it('keeps who said each line, and does not store another person', () => {
    const lines = [
      { speaker: 'you' as const, text: 'I will send the checklist.', t },
      { speaker: 'them' as const, text: 'Speaker two will review it Friday.', t: t + 1000, name: 'Speaker 1' },
      { speaker: 'them' as const, text: 'Use the Friday draft.', t: t + 2000, name: 'Ada' }
    ]
    const notes = localSpeakerNotes(lines)
    expect(notes).toContain('Who spoke: You, Speaker 1, Ada.')
    expect(notes).toContain('- You: I will send the checklist.')
    expect(notes).toContain('- Speaker 1: Speaker two will review it Friday.')
    expect(notes).toContain('- Ada: Use the Friday draft.')
    expect(notes).not.toMatch(/voiceprint|credit|Handy/i)
    expect(meetingParticipants(lines)).toEqual(['You', 'Them', 'Speaker 1', 'Ada'])
  })

  it('writes those notes only when the meeting has no model summary', () => {
    const meeting = {
      title: 'Sync',
      mode: 'meeting',
      startedAt: t,
      lines: [
        { speaker: 'you', text: 'I will send the checklist.', t },
        { speaker: 'them', text: 'Review it Friday.', t: t + 1000, name: 'Speaker 1' }
      ],
      recap: ''
    } as SaveMeeting
    const saved = buildMeetingSaveDocument({
      meeting,
      title: 'Sync',
      mode: 'meeting',
      started: t,
      durationMin: 1,
      participants: meetingParticipants(meeting.lines),
      tags: [],
      summaryOnly: false,
      transcript: '**[12:00:00] You:** I will send the checklist.'
    })
    expect(saved).toContain('## Notes & follow-ups')
    expect(saved).toContain('Who spoke: You, Speaker 1.')
    expect(saved).toContain('participants: [You, Them, Speaker 1]')
    const withModel = buildMeetingSaveDocument({
      meeting: { ...meeting, recap: 'The checklist goes out today.' },
      title: 'Sync',
      mode: 'meeting',
      started: t,
      durationMin: 1,
      participants: ['You', 'Them'],
      tags: [],
      summaryOnly: false,
      transcript: 'x'
    })
    expect(withModel).toContain('The checklist goes out today.')
    expect(withModel).not.toContain('Who spoke:')
  })
})
