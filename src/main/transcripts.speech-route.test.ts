import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { saveMeeting } from './transcripts'
import { recallRead, updateMeetingRecap } from './recall'
import { recordSpeechRouteSwitch, resetSpeechRoutes } from './features/meetings/speech-route-store'

vi.mock('electron')
let settings: Settings
vi.mock('./store', () => ({ getSettings: () => settings }))

const STARTED = 1_700_000_000_000
const meeting: SaveMeeting = {
  title: 'Synthetic speech route',
  mode: 'meeting',
  startedAt: STARTED,
  lines: [{ speaker: 'you', text: 'We continue on this computer.', t: STARTED + 70_000 }],
  recap: 'Notes.'
}

describe('LS-2: the saved meeting carries its speech route', () => {
  let folder: string
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'metis-speech-route-'))
    settings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    resetSpeechRoutes()
  })
  afterEach(() => {
    resetSpeechRoutes()
    rmSync(folder, { recursive: true, force: true })
  })

  it('persists a switch into the saved meeting and reads it back, through a notes edit', async () => {
    recordSpeechRouteSwitch(STARTED, 60_000)
    const file = await saveMeeting(settings, meeting)
    expect(readFileSync(file, 'utf8')).toContain('\nspeech_route: "cloud:0,parakeet:60000:cloud-unavailable"\n')
    const read = await recallRead(basename(file))
    expect(read).toMatchObject({ ok: true, speechRoute: speechRouteAfterSwitch(60_000), lines: meeting.lines })

    expect(await updateMeetingRecap(settings, file, 'Edited notes.')).toEqual({ ok: true })
    expect((await recallRead(basename(file))).speechRoute).toEqual(speechRouteAfterSwitch(60_000))
  })

  it('leaves a meeting that never switched without the field, exactly as before', async () => {
    const file = await saveMeeting(settings, meeting)
    expect(readFileSync(file, 'utf8')).not.toContain('speech_route')
    const read = await recallRead(basename(file))
    expect(read.ok).toBe(true)
    expect('speechRoute' in read).toBe(false)
  })

  it('does not attach another meeting’s route', async () => {
    recordSpeechRouteSwitch(STARTED + 1, 60_000)
    const file = await saveMeeting(settings, meeting)
    expect(readFileSync(file, 'utf8')).not.toContain('speech_route')
  })
})
