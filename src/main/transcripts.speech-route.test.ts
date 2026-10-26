import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { speechRouteAfterSwitch } from '@shared/speech-route'
import { saveDraftTranscript, saveMeeting } from './transcripts'
import { recoverOrphanDrafts } from './features/meetings/draft-recovery'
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

  describe('after a crash', () => {
    const recoveredFiles = (): string[] =>
      readdirSync(folder).filter((n) => !n.startsWith('.') && n.endsWith('.md'))

    // The process dies with its in-memory route; only the autosaved draft is left on disk.
    const crashThenRecover = async (route: ReturnType<typeof speechRouteAfterSwitch> | undefined) => {
      if (route) recordSpeechRouteSwitch(STARTED, route[1]?.fromMs ?? 0)
      expect(await saveDraftTranscript(settings, meeting)).toEqual({ status: 'saved' })
      resetSpeechRoutes()
      await expect(recoverOrphanDrafts(settings)).resolves.toEqual({ recovered: 1 })
      const [name] = recoveredFiles()
      return { name, text: readFileSync(join(folder, name), 'utf8'), read: await recallRead(name) }
    }

    it('a recovered cloud-then-backup meeting keeps its route and fallback marker', async () => {
      const { text, read } = await crashThenRecover(speechRouteAfterSwitch(60_000))
      expect(text).toContain('\nspeech_route: "cloud:0,parakeet:60000:cloud-unavailable"\n')
      expect(text).toContain('status: recovered')
      expect(read).toMatchObject({ ok: true, speechRoute: speechRouteAfterSwitch(60_000) })
    })

    it('a recovered fallback-from-the-start meeting keeps its on-device route', async () => {
      const { text, read } = await crashThenRecover(speechRouteAfterSwitch(0))
      expect(text).toContain('\nspeech_route: "parakeet:0:cloud-unavailable"\n')
      expect(read).toMatchObject({ ok: true, speechRoute: speechRouteAfterSwitch(0) })
    })

    it('a recovered cloud-only meeting stays without a route, as before', async () => {
      const { text, read } = await crashThenRecover(undefined)
      expect(text).not.toContain('speech_route')
      expect(text).toContain('status: recovered')
      expect('speechRoute' in read).toBe(false)
    })

    it('a switch after an earlier autosave reaches the next autosave and survives', async () => {
      expect(await saveDraftTranscript(settings, meeting)).toEqual({ status: 'saved' })
      recordSpeechRouteSwitch(STARTED, 60_000)
      expect(await saveDraftTranscript(settings, meeting)).toEqual({ status: 'saved' })
      resetSpeechRoutes()
      await recoverOrphanDrafts(settings)
      const [name] = recoveredFiles()
      expect((await recallRead(name)).speechRoute).toEqual(speechRouteAfterSwitch(60_000))
    })
  })
})
