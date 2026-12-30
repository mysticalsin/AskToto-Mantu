import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { configureMeetingSpeechLimits } from '../features/meetings/meeting-speech'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { TEST_SPEECH_READ_LIMITS, installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import { agendaEventId } from './agenda-match'
import { readAgendaMemory, recordAgendaEvents, resetAgendaMemoryCacheForTests } from './agenda-memory'
import { brainDir } from './brain-root'
import { ingestExtraction } from './ingest'
import { listEntities, readIndex, readMeetingExtraction, slugify } from './store'

vi.mock('electron')

const FILE = '2026-06-01_100000-zephyr-review.md'
const NOW = Date.parse('2026-06-10T12:00:00Z')

const EVENT = {
  subject: 'Zephyr Review',
  startMs: Date.parse('2026-06-01T10:00:00Z'),
  endMs: Date.parse('2026-06-01T10:30:00Z'),
  allDay: false,
  attendees: []
}

/** Recorded as that event. */
const markdown = (flag: string): string =>
  `---\ntype: meeting-transcript\ndate: 2026-06-01\ntitle: "Zephyr Review"\n` +
  `calendar_event: "${agendaEventId(EVENT)}"\n${flag}---\n\n## Full transcript\n\nhello\n`

let folder: string
let s: Settings

beforeEach(async () => {
  useStorageForTests()
  configureMeetingSpeechLimits(TEST_SPEECH_READ_LIMITS)
  resetAgendaMemoryCacheForTests()
  folder = mkdtempSync(join(tmpdir(), 'late-confidential-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
  mkdirSync(brainDir(s), { recursive: true })
  await recordAgendaEvents(s, [EVENT], { nowMs: NOW })
})

afterEach(() => {
  resetAgendaMemoryCacheForTests()
  useStorageForTests()
  configureMeetingSpeechLimits(undefined)
  rmSync(folder, { recursive: true, force: true })
})

/** The run read `before`; the file on disk is what it says by the time the result is stored. */
async function finishRun(onDisk: string): Promise<void> {
  const before = markdown('')
  const path = join(folder, FILE)
  writeFileSync(path, onDisk)
  const x = MeetingExtractionSchema.parse({
    title24: 'Zephyr Review',
    topics: ['umbrella discount'],
    account: { name: 'Zephyr', sector: 'banking', confidence: 'EXTRACTED' }
  })
  await ingestExtraction(s, x, before, path)
}

describe('a meeting made confidential while its ingest is running', () => {
  it('stores nothing from it', async () => {
    await finishRun(markdown('confidential: true\n'))
    expect(readMeetingExtraction(s, slugify(FILE))).toBeNull()
    expect(listEntities(s, 'account')).toEqual([])
    expect(readAgendaMemory(s)[0]?.coveredTopics).toBeUndefined()
    expect(readIndex(s).ingested[FILE]?.skipped).toBe('confidential')
  })

  it('still stores a meeting that was not flagged', async () => {
    await finishRun(markdown(''))
    expect(listEntities(s, 'account')).toEqual(['zephyr'])
    expect(readAgendaMemory(s)[0]?.coveredTopics).toEqual(['umbrella discount'])
  })
})
