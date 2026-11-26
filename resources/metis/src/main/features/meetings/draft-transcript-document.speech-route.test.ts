import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { serializeSpeechRoute, speechRouteAfterSwitch, speechRouteField } from '@shared/speech-route'
import { buildDraftTranscriptDocument, promoteDraftTranscript } from './draft-transcript-document'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { readMeetingFields } from './meeting-document'
import { recordSpeechRouteSwitch, resetSpeechRoutes } from './speech-route-store'
import { recoverOrphanDrafts, saveDraftTranscript } from '../../transcripts'
import { useStorageForTests } from '../../infra/storage/meetings-storage'

vi.mock('electron')

const STARTED = 1_700_000_000_000
const meeting: SaveMeeting = {
  title: 'Weekly sync',
  mode: 'general',
  startedAt: STARTED,
  lines: [{ speaker: 'you', text: 'Synthetic line.', t: STARTED + 70_000 }],
  recap: ''
}
const draft = (): string => buildDraftTranscriptDocument(meeting, STARTED, 'Weekly sync', 'Synthetic line.')

beforeEach(() => resetSpeechRoutes())

describe('speech route in autosave drafts', () => {
  it('writes the same frontmatter line as the final save for a meeting that switched', () => {
    const { route } = recordSpeechRouteSwitch(STARTED, 60_000)
    const line = `speech_route: "${serializeSpeechRoute(route)}"`
    const final = buildMeetingSaveDocument({
      meeting,
      title: 'Weekly sync',
      mode: 'general',
      started: STARTED,
      durationMin: 2,
      participants: ['You'],
      tags: [],
      summaryOnly: false,
      transcript: 'x',
      speechRoute: route
    })
    expect(final.split('\n')).toContain(line)
    expect(draft().split('\n')).toContain(line)
  })

  it('writes no key for a meeting that never switched', () => {
    expect(draft()).not.toMatch(/speech_route/)
  })

  it('keeps the route through promotion', () => {
    const { route } = recordSpeechRouteSwitch(STARTED, 60_000)
    const promoted = promoteDraftTranscript(draft())
    expect(speechRouteField(readMeetingFields(promoted).speech_route)).toEqual({ speechRoute: route })
    expect(speechRouteAfterSwitch(60_000)).toEqual(route)
  })
})

describe('recovered meeting keeps its speech route (end to end)', () => {
  let folder: string
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'metis-draft-route-'))
    vi.mocked(app.getPath).mockReturnValue(folder)
    useStorageForTests()
  })
  afterEach(() => {
    useStorageForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('save draft, recover orphans, read back shows speechRoute', async () => {
    const settings = { meetingsFolder: folder, autoSaveTranscripts: true, encryptTranscripts: false } as Settings
    const { route } = recordSpeechRouteSwitch(STARTED, 60_000)
    await saveDraftTranscript(settings, meeting)
    expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 1 })
    const file = readdirSync(folder).find((n) => n.includes('-recovered'))!
    const fields = readMeetingFields(readFileSync(join(folder, file), 'utf8'))
    expect(speechRouteField(fields.speech_route)).toEqual({ speechRoute: route })
  })
})
