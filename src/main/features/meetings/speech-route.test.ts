import { beforeEach, describe, expect, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { SpeechRouteSchema, serializeSpeechRoute, speechRouteAfterSwitch, speechRouteField } from '@shared/speech-route'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { readMeetingFields } from './meeting-document'
import { recordSpeechRouteSwitch, resetSpeechRoutes, speechRouteFor } from './speech-route-store'

const STARTED = 1_700_000_000_000
const meeting: SaveMeeting = {
  title: 'Weekly sync',
  mode: 'general',
  startedAt: STARTED,
  lines: [{ speaker: 'you', text: 'We continue on this computer.', t: STARTED + 70_000 }],
  recap: ''
}

function documentFor(speechRoute?: ReturnType<typeof speechRouteAfterSwitch>): string {
  return buildMeetingSaveDocument({
    meeting,
    title: 'Weekly sync',
    mode: 'general',
    started: STARTED,
    durationMin: 2,
    participants: ['You'],
    tags: [],
    summaryOnly: false,
    transcript: '[00:01:10] You: We continue on this computer.',
    speechRoute
  })
}

beforeEach(() => resetSpeechRoutes())

describe('speech route in the saved meeting', () => {
  it('writes the route as one frontmatter line and reads back the same route', () => {
    const route = speechRouteAfterSwitch(60_000)
    const doc = documentFor(route)
    expect(doc).toMatch(/^speech_route: "cloud:0,parakeet:60000:cloud-unavailable"$/m)
    const fields = readMeetingFields(doc)
    expect(speechRouteField(fields.speech_route)).toEqual({ speechRoute: route })
    expect(SpeechRouteSchema.parse(speechRouteField(fields.speech_route).speechRoute)).toEqual(route)
  })

  it('writes an on-device-from-the-start route for a meeting that never used cloud speech', () => {
    const doc = documentFor(speechRouteAfterSwitch(0))
    expect(readMeetingFields(doc).speech_route).toBe('parakeet:0:cloud-unavailable')
  })

  it('leaves a meeting that never switched without the field, and reads an old meeting as no route', () => {
    const doc = documentFor()
    expect(doc).not.toMatch(/speech_route/)
    expect(readMeetingFields(doc).speech_route).toBeUndefined()
    expect(speechRouteField(readMeetingFields(doc).speech_route)).toEqual({})
  })

  it('never puts transcript text, a path or a name in the route line', () => {
    const line = serializeSpeechRoute(speechRouteAfterSwitch(60_000))
    expect(line).toMatch(/^[a-z0-9:,-]+$/)
  })

  it('reads a hand-edited or damaged value as no route instead of failing the open', () => {
    for (const raw of ['', 'cloud', 'cloud:0,cloud:5', 'parakeet:0:other', 'x'.repeat(500)])
      expect(speechRouteField(raw)).toEqual({})
  })
})

describe('speech route store', () => {
  it('remembers the first switch of a meeting and never a second', () => {
    const first = recordSpeechRouteSwitch(STARTED, 60_000)
    expect(first.inserted).toBe(true)
    const second = recordSpeechRouteSwitch(STARTED, 90_000)
    expect(second.inserted).toBe(false)
    expect(second.route).toBe(first.route)
    expect(speechRouteFor(STARTED)).toEqual(speechRouteAfterSwitch(60_000))
    expect(speechRouteFor(STARTED + 1)).toBeUndefined()
  })

  it('is bounded: an old meeting is forgotten, never a recent one', () => {
    for (let i = 0; i < 40; i++) recordSpeechRouteSwitch(STARTED + i, 5)
    expect(speechRouteFor(STARTED)).toBeUndefined()
    expect(speechRouteFor(STARTED + 39)).toBeDefined()
  })
})
