import { afterEach, describe, expect, it } from 'vitest'
import { meetingAdapter, screenSpeakerGate, type GateInput } from './gate'
import {
  correctScreenSpeaker,
  noteLiveCluster,
  noteScreenScores,
  noteVoiceSegment,
  resetScreenSpeakers,
  screenSpeakerName,
  screenSpeakerSnapshot,
  setScreenPeople,
  setScreenUserName,
  type ScreenScoreInput
} from './session'

afterEach(() => {
  resetScreenSpeakers()
})

function gate(over: Partial<GateInput> = {}): GateInput {
  return {
    platform: 'darwin',
    bundleId: 'com.microsoft.teams2',
    title: '',
    permission: 'granted',
    screenContextOn: true,
    excluded: false,
    privateWindow: false,
    ...over
  }
}

function pulse(name: string, count: number, start: number, over: Partial<GateInput> = {}): void {
  for (let i = 0; i < count; i++) {
    const input: ScreenScoreInput = { ...gate(over), scores: [{ name, score: 0.92 }], at: start + i * 200 }
    noteScreenScores(input)
  }
}

describe('meeting app gate', () => {
  it('opens for Teams on macOS and Windows and stays shut for everyone else', () => {
    expect(screenSpeakerGate(gate()).ok).toBe(true)
    const windows = gate({ platform: 'win32', bundleId: '', title: 'Standup | Microsoft Teams' })
    expect(screenSpeakerGate(windows).ok).toBe(true)
    expect(screenSpeakerGate(gate({ permission: 'unknown' }))).toEqual({ ok: false, reason: 'permission' })
    expect(screenSpeakerGate(gate({ permission: 'revoked' }))).toEqual({ ok: false, reason: 'permission' })
    expect(screenSpeakerGate(gate({ screenContextOn: false }))).toEqual({ ok: false, reason: 'screen-off' })
    expect(screenSpeakerGate(gate({ excluded: true }))).toEqual({ ok: false, reason: 'excluded' })
    expect(screenSpeakerGate(gate({ privateWindow: true }))).toEqual({ ok: false, reason: 'private-window' })
    expect(screenSpeakerGate(gate({ bundleId: 'com.apple.finder', title: 'Finder' }))).toEqual({
      ok: false,
      reason: 'no-meeting-app'
    })
    expect(meetingAdapter({ bundleId: 'us.zoom.xos', title: '' })?.id).toBe('zoom')
    expect(screenSpeakerGate(gate({ bundleId: 'us.zoom.xos', title: 'Zoom Meeting' }))).toEqual({
      ok: false,
      reason: 'adapter-pending'
    })
    expect(screenSpeakerGate(gate({ bundleId: '', title: 'Google Meet' }))).toEqual({
      ok: false,
      reason: 'adapter-pending'
    })
    expect(screenSpeakerGate(gate({ bundleId: 'com.cisco.webexmeetings', title: 'Webex' }))).toEqual({
      ok: false,
      reason: 'adapter-pending'
    })
  })
})

describe('live screen session', () => {
  it('keeps a bound name when the window is hidden and ignores scores while permission is revoked', () => {
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 3_200, endMs: 6_000, channel: 'loopback' })
    pulse('Nia Quill', 40, 0)
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
    pulse('Orin Pell', 12, 20_000, { permission: 'revoked' })
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 20_000, endMs: 23_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 23_200, endMs: 26_000, channel: 'loopback' })
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
    expect(screenSpeakerName('Speaker 2')).not.toBe('Orin Pell')
  })

  it('lets a click replace the vote and stops another cluster taking that name', () => {
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 3_200, endMs: 6_000, channel: 'loopback' })
    pulse('Nia Quill', 40, 0)
    expect(correctScreenSpeaker('Speaker 1', 'Sera Voss')).toBe(true)
    pulse('Nia Quill', 12, 8_000)
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 8_000, endMs: 11_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 11_200, endMs: 14_000, channel: 'loopback' })
    pulse('Sera Voss', 12, 8_000)
    expect(screenSpeakerName('Speaker 1')).toBe('Sera Voss')
    expect(screenSpeakerName('Speaker 2')).not.toBe('Sera Voss')
    expect(correctScreenSpeaker('Speaker 2', 'Mute')).toBe(false)
  })

  it('applies roster spelling when the roster arrives after the ring', () => {
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 3_200, endMs: 6_000, channel: 'loopback' })
    pulse('Nia Q', 40, 0)
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Q')
    noteLiveCluster('Speaker 1', 6_000, ['Nia Quill'])
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
  })

  it('binds the same name whichever of scores or segments arrives first', () => {
    const run = (scoresFirst: boolean): string | null => {
      resetScreenSpeakers()
      const segments = (): void => {
        noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })
        noteVoiceSegment({ cluster: 'Speaker 1', startMs: 3_200, endMs: 6_000, channel: 'loopback' })
      }
      const scores = (): void => pulse('Orin Pell', 40, 0)
      if (scoresFirst) {
        scores()
        segments()
      } else {
        segments()
        scores()
      }
      return screenSpeakerName('Speaker 1')
    }
    expect(run(true)).toBe('Orin Pell')
    expect(run(false)).toBe('Orin Pell')
  })

  it('names the mic as the user and leaves a quiet meeting on Speaker N', () => {
    setScreenUserName('Quinn Host')
    noteVoiceSegment({ cluster: 'you', startMs: 0, endMs: 2_000, channel: 'mic' })
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 2_000, channel: 'loopback' })
    expect(screenSpeakerSnapshot().indicator).toBe(false)
    expect(screenSpeakerName('Speaker 1')).toBeNull()
    expect(screenSpeakerName('you')).toBe('Quinn Host')
  })

  it('ignores a bad segment, a bad clock, and a duplicate window', () => {
    expect(noteVoiceSegment({ cluster: 'Speaker 1', startMs: 5, endMs: 1, channel: 'loopback' })).toBe(false)
    expect(noteVoiceSegment({ cluster: ' ', startMs: 0, endMs: 1, channel: 'loopback' })).toBe(false)
    noteScreenScores({ ...gate(), scores: [{ name: 'Nia Quill', score: 0.9 }], at: Number.NaN })
    noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })
    expect(noteVoiceSegment({ cluster: 'Speaker 1', startMs: 0, endMs: 3_000, channel: 'loopback' })).toBe(false)
    expect(screenSpeakerName('Speaker 1')).toBeNull()
  })

  it('uses a known person to fix spelling', () => {
    setScreenPeople(['Orin Pell'])
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 0, endMs: 3_000, channel: 'loopback' })
    noteVoiceSegment({ cluster: 'Speaker 2', startMs: 3_200, endMs: 6_000, channel: 'loopback' })
    pulse('Orin P', 40, 0)
    expect(screenSpeakerName('Speaker 2')).toBe('Orin Pell')
  })
})

describe('letters fixed at first publish', () => {
  it('keeps Speaker A on the first published voice when an earlier window arrives later', () => {
    pulse('Nia Quill', 5, 0)
    noteLiveCluster('Speaker 2', 5_000)
    expect(screenSpeakerName('Speaker 2')).toBe('Speaker A')
    noteLiveCluster('Speaker 1', 1_000)
    expect(screenSpeakerName('Speaker 2')).toBe('Speaker A')
    expect(screenSpeakerName('Speaker 1')).toBe('Speaker B')
  })
})
