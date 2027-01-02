import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  setAuditActor: vi.fn()
}))

import { DEFAULT_SETTINGS } from '@shared/ipc'
import { resolveLiveSpokenAttendeeBindings } from '@shared/live-speaker-clues'
import { noteRecording } from './features/live-coach/recording-session'
import { composeSavedMeeting } from './features/meetings/compose-saved-meeting'
import {
  activeSingleAttendeeName,
  clearActiveMeetingState,
  setActiveMeetingContext
} from './features/speaker-attribution/active-meeting-state'
import * as invites from './recording-invite'
import { resolveClusterDisplayNames } from './speaker-name-resolver'
import { refineLiveSavedSpeakersWithPyAnnote, type SpeakerPostStopDeps } from './speaker-post-stop-refine'

const T0 = Date.parse('2026-11-30T09:00:00Z')
type Input = Parameters<typeof resolveClusterDisplayNames>[0] & { callMatched?: boolean }

/** One line per voice unless the same cluster is named again; the operator's lines have no cluster. */
function talk(...lines: [string | null, string][]) {
  return lines.map(([name, text], i) => ({
    speaker: name ? ('them' as const) : ('you' as const),
    ...(name ? { name } : {}),
    text,
    t: T0 + i * 4000
  }))
}

const names = (input: Input) => Object.fromEntries(resolveClusterDisplayNames(input).mapping)

/** The call windows seen during a recording. */
function seeWindows(titles: string[]): void {
  ;(invites as unknown as { noteCallWindowTitles?: (t: string[]) => void }).noteCallWindowTitles?.(titles)
}

let nextStart = T0
/** A recording booked on an invite, with the call windows seen while it ran. */
function booked(subject: string, attendees: string[], windows: string[] = []): number {
  const startedAt = (nextStart += 60_000)
  noteRecording(true, startedAt, startedAt)
  invites.pinRecordingInvite(startedAt, { operatorName: 'Quinn Host', attendees, subject })
  if (windows.length) seeWindows(windows)
  noteRecording(false)
  return startedAt
}

const save = (startedAt: number) =>
  composeSavedMeeting(DEFAULT_SETTINGS, {
    title: 'Budget talk',
    mode: 'meeting',
    startedAt,
    lines: [{ speaker: 'them', name: 'Speaker 1', text: 'Hello.', t: startedAt }],
    recap: ''
  })

describe('a call that is in no calendar', () => {
  it('names people from their introductions, in English and French', () => {
    const turns = talk(['Speaker 1', "Hi, I'm Nia Quill."], ['Speaker 2', "Bonjour, je m'appelle Orin Pell."])
    expect(names({ turns })).toEqual({ 'Speaker 1': 'Nia Quill', 'Speaker 2': 'Orin Pell' })
  })

  it('keeps Speaker 1 and 2 when nobody is named, and takes its title from the content', async () => {
    const turns = talk(['Speaker 1', 'The numbers moved.'], ['Speaker 2', 'By how much?'])
    expect(names({ turns })).toEqual({})
    const saved = await save((nextStart += 60_000))
    expect(saved.title).toBe('Budget talk')
  })
})

describe('a call during a planned meeting the person skipped', () => {
  it('gives an unnamed voice no name from the invite', () => {
    const turns = talk(['Speaker 1', 'The numbers moved.'])
    expect(names({ turns, attendees: ['Sera Voss'] })).toEqual({})
  })

  it('drops the invite when the call window is clearly another meeting', async () => {
    const startedAt = booked('Acme review', ['Sera Voss'], ['Call with Nia Quill | Microsoft Teams'])
    expect(invites.recordingInvite(startedAt)).toBeNull()
    const saved = await save(startedAt)
    expect(saved.title).toBe('Budget talk')
    expect(saved.document).not.toContain('Sera Voss')
  })

  it('keeps the invite when a window carries its subject', async () => {
    const startedAt = booked('Acme review', ['Sera Voss'], ['Acme review | Microsoft Teams'])
    expect((await save(startedAt)).title).toBe('Acme review')
  })
})

describe('a planned meeting with other people than invited', () => {
  const attendees = ['Sera Voss', 'John Wu']

  it('gives an uninvited guest the name they say, even next to a namesake on the invite', () => {
    const turns = talk(['Speaker 1', "I'm Sera Voss."], ['Speaker 2', 'My name is John Smith.'])
    expect(names({ turns, attendees })).toEqual({ 'Speaker 1': 'Sera Voss', 'Speaker 2': 'John Smith' })
  })

  it('does not swap a name for a similar one on the invite', () => {
    const turns = talk(['Speaker 1', 'My name is Mark Stone.'])
    expect(names({ turns, attendees: ['Marc Stone'] })).toEqual({ 'Speaker 1': 'Mark Stone' })
  })

  it('names a colleague who replaced an invitee by what they say, and nobody by what is missing', () => {
    const turns = talk(['Speaker 1', "I'm Nia Quill."], ['Speaker 2', 'The numbers moved.'])
    expect(names({ turns, attendees })).toEqual({ 'Speaker 1': 'Nia Quill' })
  })

  it('names the one voice left only with evidence: said aloud, or the call is that meeting', () => {
    const silent = talk(['Speaker 1', 'The numbers moved.'])
    expect(names({ turns: silent, attendees: ['Sera Voss'], callMatched: true })).toEqual({
      'Speaker 1': 'Sera Voss'
    })
    const asked = talk(['Speaker 1', 'The numbers moved.'], [null, 'Thanks a lot, Sera.'])
    expect(names({ turns: asked, attendees: ['Sera Voss'] })).toEqual({ 'Speaker 1': 'Sera Voss' })
  })
})

describe('several people in one room', () => {
  it('does not limit the number of voices to the invite', async () => {
    const diarizeAudio = vi.fn(async (_pcm: Float32Array, _opts?: { vbx?: { maxSpeakers?: number } }) => null)
    const deps = {
      speakerIdProcessingEnabled: () => true,
      getSettings: () => ({}),
      safeMeetingBasename: (file: string) => file,
      getSpeakerId: () => ({ diarizeAudio }),
      getActiveMeetingContext: () => ({ attendees: ['Sera Voss'] }),
      releaseSpeakerEmbedding: async () => undefined
    } as unknown as SpeakerPostStopDeps
    await refineLiveSavedSpeakersWithPyAnnote(deps, 'a.md', { pcm: new Float32Array(16), timeline: [] })
    expect(diarizeAudio).toHaveBeenCalledTimes(1)
    expect(diarizeAudio.mock.calls[0]?.[1]?.vbx?.maxSpeakers).toBeUndefined()
  })
})

describe('while the meeting runs', () => {
  it('labels the only voice with the only invitee once the call is that meeting', () => {
    const startedAt = (nextStart += 60_000)
    noteRecording(true, startedAt, startedAt)
    invites.pinRecordingInvite(startedAt, { operatorName: null, attendees: ['Sera Voss'], subject: 'Acme review' })
    setActiveMeetingContext({ operatorName: null, attendees: ['Sera Voss'] })
    expect(activeSingleAttendeeName()).toBeNull()
    seeWindows(['Acme review | Microsoft Teams'])
    expect(activeSingleAttendeeName()).toBe('Sera Voss')
    noteRecording(false)
    clearActiveMeetingState()
  })

  it('eliminates no invitee who was never named', () => {
    const lines = talk(['Speaker 1', "I'm Sera Voss."], ['Speaker 2', 'The numbers moved.'])
    const bindings = resolveLiveSpokenAttendeeBindings(lines, ['Sera Voss', 'Orin Pell'])
    expect(bindings.get('Speaker 2')).toBeUndefined()
  })

  it('takes an uninvited full name over a namesake, and over a similar spelling', () => {
    const namesake = talk(['Speaker 1', 'My name is John Smith.'])
    expect(resolveLiveSpokenAttendeeBindings(namesake, ['John Wu']).get('Speaker 1')).toBe('John Smith')
    const similar = talk(['Speaker 1', "I'm Mark."])
    expect(resolveLiveSpokenAttendeeBindings(similar, ['Marc Laurent']).get('Speaker 1')).toBe('Mark')
  })
})
