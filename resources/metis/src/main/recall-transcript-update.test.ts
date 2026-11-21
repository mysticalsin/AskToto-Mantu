import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { SaveMeetingSchema, type Settings, type TranscriptLine } from '@shared/ipc'
import { saveMeeting } from './transcripts'
import {
  configureMeetingSpeechLimits,
  configureMeetingSpeechPersistence,
  getMeetingSpeechLimits
} from './features/meetings/meeting-speech'
import {
  createMeetingSpeechPersistenceService,
  type MeetingSpeechWorkerPort,
  type MeetingSpeechServiceBounds
} from './infra/process/meeting-speech-host'
import type { MeetingSpeechRequest } from './infra/process/meeting-speech-protocol'
import { processMeetingSpeechRequest } from './meeting-speech-worker'
import { recallRead } from './recall'
import { updateMeetingTranscriptWith } from './recall-transcript-update'
import { createSpeakerBackfill } from './speaker-backfill'
import { refineSavedSpeakerLabels } from './speaker-refine'
import { createSpeakerIdentityService } from './features/speaker-identity/service'
import { useStorageForTests } from './infra/storage/meetings-storage'

vi.mock('electron')
let settings: Settings
let service: ReturnType<typeof createMeetingSpeechPersistenceService> | undefined
vi.mock('./store', () => ({ getSettings: () => settings }))

const bounds: MeetingSpeechServiceBounds = {
  maxInputBytes: 1_000_000,
  maxOutputBytes: 1_000_000,
  operationDeadlineMs: 10_000,
  shutdownDeadlineMs: 2_000
}

class InlineSpeechWorker extends EventEmitter implements MeetingSpeechWorkerPort {
  postMessage(request: MeetingSpeechRequest): void {
    setImmediate(() => {
      const reply = processMeetingSpeechRequest(request)
      if (reply) this.emit('message', reply)
    })
  }
  async terminate(): Promise<number> {
    this.emit('exit', 1)
    return 1
  }
}

const startedAt = Date.parse('2026-10-14T04:00:00.000Z')
const ONE = 'Let us lock the roadmap today'
const TWO = 'I will send the budget on Friday'
const line = (speaker: 'you' | 'them', text: string, name: string, offset: number): TranscriptLine => ({
  speaker,
  text,
  t: startedAt + offset,
  name
})

describe('changing the lines of a saved meeting from the lines as they are now', () => {
  let folder: string
  let file: string

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'metis-transcript-update-'))
    vi.mocked(app.getPath).mockReturnValue(folder)
    settings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    useStorageForTests()
    configureMeetingSpeechLimits({
      maxRecords: 100,
      maxWords: 1000,
      maxFieldBytes: 10000,
      maxRecordBytes: 50000,
      maxPayloadBytes: 1000000
    })
    service = createMeetingSpeechPersistenceService({
      readLimits: getMeetingSpeechLimits,
      readBounds: () => bounds,
      workerFactory: () => new InlineSpeechWorker()
    })
    configureMeetingSpeechPersistence(service)
    file = basename(
      await saveMeeting(
        settings,
        SaveMeetingSchema.parse({
          title: 'Synthetic call',
          mode: 'general',
          startedAt,
          lines: [line('them', ONE, 'Speaker 1', 1000), line('them', TWO, 'Speaker 2', 2000)],
          recap: ''
        })
      )
    )
  })

  afterEach(async () => {
    configureMeetingSpeechPersistence(undefined)
    await service?.dispose()
    service = undefined
    useStorageForTests()
    configureMeetingSpeechLimits(undefined)
    rmSync(folder, { recursive: true, force: true })
  })

  const names = async (): Promise<(string | undefined)[]> => (await recallRead(file)).lines?.map((l) => l.name) ?? []
  const rename =
    (from: string, to: string) =>
    (lines: TranscriptLine[]): TranscriptLine[] =>
      lines.map((l) => (l.name === from ? { ...l, name: to } : l))

  it('two writers started together both land, whichever reads first', async () => {
    const [a, b] = await Promise.all([
      updateMeetingTranscriptWith(settings, file, rename('Speaker 1', 'Alice Johnson')),
      updateMeetingTranscriptWith(settings, file, rename('Speaker 2', 'Jane Doe'))
    ])
    expect([a, b]).toEqual([
      { ok: true, changed: true },
      { ok: true, changed: true }
    ])
    expect(await names()).toEqual(['Alice Johnson', 'Jane Doe'])
  })

  it('writes nothing when the transform returns null, and says so', async () => {
    const result = await updateMeetingTranscriptWith(settings, file, () => null)
    expect(result).toEqual({ ok: true, changed: false })
    expect(await names()).toEqual(['Speaker 1', 'Speaker 2'])
  })

  it('answers not ok for a meeting that is not there, without running the transform', async () => {
    const transform = vi.fn(() => null)
    const result = await updateMeetingTranscriptWith(settings, 'missing-meeting.md', transform)
    expect(result.ok).toBe(false)
    expect(result.changed).toBe(false)
    expect(transform).not.toHaveBeenCalled()
  })

  it('a rename that lands while a slow Teams backfill is finishing is kept, not put back', async () => {
    let release!: () => void
    let waiting!: () => void
    const fetched = new Promise<void>((resolve) => (release = resolve))
    const fetchStarted = new Promise<void>((resolve) => (waiting = resolve))
    const backfill = createSpeakerBackfill({
      requireAuth: () => true,
      getSettings: () => settings,
      safeMeetingBasename: (f) => f,
      recallRead: (f) => recallRead(f),
      fetchTeamsTranscript: async () => {
        waiting()
        await fetched
        return { entries: [{ name: 'Alice Johnson', text: ONE, tSec: startedAt / 1000 + 1 }] }
      },
      operatorName: () => 'Operator',
      updateTranscript: updateMeetingTranscriptWith,
      meetingPath: (_settings, f) => join(folder, f),
      enqueueIngest: async () => undefined,
      speakerEnabled: () => false,
      speakerId: () => {
        throw new Error('not needed')
      },
      existingSpeakerId: () => null,
      audit: vi.fn(),
      warn: vi.fn(),
      logFailure: (error) => {
        throw error
      }
    })
    const pending = backfill(file)
    await fetchStarted // the backfill has read the meeting and now waits on the network
    release()
    const [result] = await Promise.all([
      pending,
      updateMeetingTranscriptWith(settings, file, rename('Speaker 2', 'Jane Doe'))
    ])
    expect(result).toEqual({ ok: true, named: 1 })
    expect(await names()).toEqual(['Alice Johnson', 'Jane Doe'])
  })

  it('a rename through the speaker service and a label refinement started together both land', async () => {
    const identity = createSpeakerIdentityService({
      speakerEnabled: () => true,
      saveVoiceprints: () => false,
      ownerLabel: () => 'You',
      speakerId: () => {
        throw new Error('not needed')
      },
      existingSpeakerId: () => null,
      safeMeetingBasename: (f) => f,
      recallRead: (f) => recallRead(f),
      updateTranscript: (f, transform) => updateMeetingTranscriptWith(settings, f, transform),
      afterTranscriptRewrite: async () => undefined,
      prints: { relabel: async () => undefined } as never,
      suggest: async () => ({ source: 'none', names: [] }),
      audit: vi.fn()
    })
    const [renamed, refined] = await Promise.all([
      identity.rename({
        scope: { kind: 'saved', file },
        from: 'Speaker 2',
        to: 'Jane Doe',
        remember: false
      }),
      refineSavedSpeakerLabels(
        {
          update: (f, transform) => updateMeetingTranscriptWith(settings, f, transform),
          audit: vi.fn()
        },
        file,
        new Map([['Speaker 1', 'Speaker 3']])
      )
    ])
    expect(renamed).toMatchObject({ ok: true, renamedLines: 1 })
    expect(refined).toEqual({ ok: true, relabelled: 1 })
    expect(await names()).toEqual(['Speaker 3', 'Jane Doe'])
  })
})
