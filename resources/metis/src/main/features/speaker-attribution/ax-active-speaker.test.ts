import { describe, expect, it } from 'vitest'
import {
  detectAxMeetingPlatform,
  extractActiveSpeakersFromAxTree,
  fuseSpeakerIdentity,
  parseAxActiveSpeaker
} from './ax-active-speaker'

describe('detectAxMeetingPlatform', () => {
  it('recognizes Zoom, Teams, Google Meet, and Slack Huddle', () => {
    expect(detectAxMeetingPlatform('us.zoom.xos')).toBe('zoom')
    expect(detectAxMeetingPlatform('Zoom Meeting')).toBe('zoom')
    expect(detectAxMeetingPlatform('com.microsoft.teams2')).toBe('teams')
    expect(detectAxMeetingPlatform('Meet - abc-defg-hij - Google Meet')).toBe('meet')
    expect(detectAxMeetingPlatform('Slack Huddle - #design')).toBe('slack')
    expect(detectAxMeetingPlatform('Notes')).toBe('unknown')
  })
})

describe('parseAxActiveSpeaker', () => {
  it('extracts clean names across Zoom, Teams, Meet, and Slack Huddle descriptors', () => {
    expect(parseAxActiveSpeaker('Talking: Alice Martin', 'zoom')?.speakerName).toBe('Alice Martin')
    expect(parseAxActiveSpeaker('Alice Martin (Host, Speaking)', 'zoom')?.speakerName).toBe('Alice Martin')
    expect(parseAxActiveSpeaker('Dupont, Claire (External) - speaking', 'teams')?.speakerName).toBe('Claire Dupont')
    expect(parseAxActiveSpeaker('Marc Lefevre is speaking', 'teams')?.speakerName).toBe('Marc Lefevre')
    expect(parseAxActiveSpeaker('Nadia Benali is talking', 'meet')?.speakerName).toBe('Nadia Benali')
    expect(parseAxActiveSpeaker('Huddle: David Chen is speaking in huddle', 'slack')?.speakerName).toBe('David Chen')
  })

  it('ignores UI chrome, conference rooms, emails, and silent elements', () => {
    expect(parseAxActiveSpeaker('Mute', 'zoom')).toBeNull()
    expect(parseAxActiveSpeaker('Active speaker: Conference Room A', 'teams')).toBeNull()
    expect(parseAxActiveSpeaker('Speaking: alice@example.com', 'zoom')).toBeNull()
    expect(parseAxActiveSpeaker({ title: 'Alice Martin', speaking: false }, 'teams')).toBeNull()
    expect(parseAxActiveSpeaker({ title: 'Alice Martin', speaking: true }, 'teams')?.speakerName).toBe('Alice Martin')
  })

  it('deduplicates active speakers across an AX tree snapshot keeping highest confidence', () => {
    const speakers = extractActiveSpeakersFromAxTree(
      [
        { title: 'Mute' },
        { title: 'Alice Martin', speaking: true },
        { description: 'Active speaker: Alice Martin' },
        { description: 'Bob Leroy is speaking' }
      ],
      'teams'
    )
    expect(speakers).toHaveLength(2)
    expect(speakers[0]).toMatchObject({ speakerName: 'Alice Martin', confidence: 0.95 })
    expect(speakers[1]).toMatchObject({ speakerName: 'Bob Leroy' })
  })
})

describe('fuseSpeakerIdentity', () => {
  it('globally assigns diarization clusters to canonical calendar attendees via AX overlap', () => {
    const result = fuseSpeakerIdentity({
      clusters: [
        { clusterId: 'Speaker 1', segments: [{ startMs: 0, endMs: 10_000 }] },
        { clusterId: 'Speaker 2', segments: [{ startMs: 10_000, endMs: 22_000 }] }
      ],
      axWindows: [
        // First-name AX label should canonicalize to calendar attendee Alice Martin
        { startMs: 500, endMs: 9_800, speakerName: 'Alice', platform: 'zoom', confidence: 0.95 },
        { startMs: 10_200, endMs: 21_500, speakerName: 'Bob Leroy', platform: 'zoom', confidence: 0.95 }
      ],
      calendarAttendees: ['Alice Martin', 'Bob Leroy', 'Carol Silent']
    })

    expect(result.assignments['Speaker 1']).toMatchObject({
      speakerName: 'Alice Martin',
      source: 'ax+calendar'
    })
    expect(result.assignments['Speaker 2']).toMatchObject({
      speakerName: 'Bob Leroy',
      source: 'ax+calendar'
    })
    expect(result.unassignedClusterIds).toEqual([])
  })

  it('assigns uninvited AX speakers cleanly as ax-only and leaves uncorroborated clusters unassigned', () => {
    const result = fuseSpeakerIdentity({
      clusters: [
        { clusterId: 'Speaker 1', segments: [{ startMs: 0, endMs: 8_000 }] },
        { clusterId: 'Speaker 2', segments: [{ startMs: 50_000, endMs: 60_000 }] }
      ],
      axWindows: [{ startMs: 0, endMs: 7_500, speakerName: 'Guest Priya Patel', platform: 'meet' }],
      calendarAttendees: ['Alice Martin']
    })

    expect(result.assignments['Speaker 1']).toMatchObject({
      speakerName: 'Guest Priya Patel',
      source: 'ax-only'
    })
    expect(result.assignments['Speaker 2']).toBeUndefined()
    expect(result.unassignedClusterIds).toEqual(['Speaker 2'])
  })

  it('uses safe 1-on-1 calendar fallback only when there is one cluster and one attendee with no AX windows', () => {
    const oneOnOne = fuseSpeakerIdentity({
      clusters: [{ clusterId: 'Speaker 1', segments: [{ startMs: 0, endMs: 5_000 }] }],
      axWindows: [],
      calendarAttendees: ['Alice Martin', 'Tony Operator'],
      operatorName: 'Tony Operator'
    })
    expect(oneOnOne.assignments['Speaker 1']).toMatchObject({
      speakerName: 'Alice Martin',
      source: 'calendar-only'
    })

    // Multi-person call with no AX windows must NOT guess
    const multiParty = fuseSpeakerIdentity({
      clusters: [
        { clusterId: 'Speaker 1', segments: [{ startMs: 0, endMs: 5_000 }] },
        { clusterId: 'Speaker 2', segments: [{ startMs: 5_000, endMs: 10_000 }] }
      ],
      axWindows: [],
      calendarAttendees: ['Alice Martin', 'Bob Leroy']
    })
    expect(multiParty.assignments).toEqual({})
    expect(multiParty.unassignedClusterIds).toEqual(['Speaker 1', 'Speaker 2'])
  })
})
