import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { draftFilename } from '../../infra/storage/draft-transcript-write-state'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import * as recall from '../../recall'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { recoverOrphanDrafts } from './draft-recovery'
import * as meetingAudioLaunch from './meeting-audio-launch'
import { readCrashedMeetingFile, writeCrashedMeetingFile } from './meeting-audio-draft'
import { decodeStoredMeetingSpeech } from './meeting-speech'
import { installMeetingSpeechPolicy, MEETING_SPEECH_LIMITS } from './meeting-speech-policy'
import { encodeSpeechTranscript } from './speech-provenance'
import { formatTranscript } from './transcript-format'
import { stamp } from './transcript-document-format'

vi.mock('electron')

const STARTED = 1_800_000_000_000
const PRIOR = 'prior-line-qx'
const ADDED = 'added-line-qx'

function line(text: string, t: number): TranscriptLine {
  return { speaker: 'you', text, t }
}

function spoken(text: string, t: number): TranscriptLine {
  return {
    speaker: 'them',
    text,
    t,
    speech: {
      type: 'segment',
      captureId: '11111111-1111-4111-8111-111111111111',
      captureGeneration: 2,
      sequence: 9,
      segment: {
        stream: { generation: 2, track: 'system', epoch: 3 },
        engine: 'deepgram-nova3',
        index: 4,
        revision: 2,
        final: true,
        text,
        startMs: 0,
        endMs: 1000
      },
      languages: ['en'],
      words: [{ text, startMs: 0, endMs: 1000, language: 'en' }]
    }
  }
}

function draftDocument(lines: TranscriptLine[]): string {
  return draftDocumentBody(formatTranscript(lines))
}

function draftDocumentBody(transcript: string): string {
  return buildDraftTranscriptDocument(
    { title: 'Weekly sync', mode: 'meeting', startedAt: STARTED, lines: [], recap: '' },
    STARTED,
    'Weekly sync',
    transcript
  )
}

let dir: string
let meetings: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'audio-draft-'))
  meetings = join(dir, 'meetings')
  mkdirSync(meetings)
  useStorageForTests()
  installMeetingSpeechPolicy()
  const refused = { ok: false, error: 'no' } as Awaited<ReturnType<typeof recall.recallRead>>
  vi.spyOn(recall, 'recallRead').mockResolvedValue(refused)
  vi.spyOn(recall, 'updateMeetingTranscript').mockResolvedValue({ ok: false })
})

afterEach(() => {
  meetingAudioLaunch.resetCrashedMeetingAudioRecovery()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('crashed audio draft read and write', () => {
  it('loads and stores lines in the draft without using the saved-meeting reader', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    const prior = line(PRIOR, STARTED + 60_000)
    writeFileSync(join(meetings, name), draftDocument([prior]))
    const read = await readCrashedMeetingFile(meetings, name)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.lines.map((entry) => entry.text)).toEqual([PRIOR])
    const stored = await writeCrashedMeetingFile(meetings, name, [prior, line(ADDED, STARTED + 61_000)])
    const text = readFileSync(join(meetings, name), 'utf8')
    expect(stored).toBe(true)
    expect(text).toContain(PRIOR)
    expect(text).toContain(ADDED)
    expect(text).toContain('type: meeting-transcript-draft')
    expect(text).toContain('## Transcript so far')
    expect(recall.recallRead).not.toHaveBeenCalled()
    expect(recall.updateMeetingTranscript).not.toHaveBeenCalled()
  })

  it('does not read or copy a symlink draft', async () => {
    const outside = join(dir, 'outside.md')
    const name = draftFilename(STARTED, stamp(STARTED))
    writeFileSync(outside, draftDocument([line(PRIOR, STARTED)]))
    symlinkSync(outside, join(meetings, name))
    await expect(readCrashedMeetingFile(meetings, name)).resolves.toEqual({ ok: false })
    await expect(writeCrashedMeetingFile(meetings, name, [line(ADDED, STARTED)])).resolves.toBe(false)
    expect(readFileSync(outside, 'utf8').includes(ADDED)).toBe(false)
    expect(recall.recallRead).not.toHaveBeenCalled()
    expect(recall.updateMeetingTranscript).not.toHaveBeenCalled()
  })

  it('refuses a path, a saved transcript heading, and a missing file', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    writeFileSync(
      join(meetings, name),
      `---\ntype: meeting-transcript-draft\ndate: ${new Date(STARTED).toISOString()}\n---\n\n## Full transcript\n\n`
    )
    await expect(readCrashedMeetingFile(meetings, name)).resolves.toEqual({ ok: false })
    await expect(readCrashedMeetingFile(meetings, '../m.md')).resolves.toEqual({ ok: false })
    await expect(readCrashedMeetingFile(meetings, 'missing.md')).resolves.toEqual({ ok: false })
    await expect(writeCrashedMeetingFile(meetings, name, [line(ADDED, STARTED)])).resolves.toBe(false)
    expect(readFileSync(join(meetings, name), 'utf8').includes(ADDED)).toBe(false)
    expect(recall.recallRead).not.toHaveBeenCalled()
  })

  it('keeps the speech frame when it stores a recovered line', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    const prior = spoken(PRIOR, STARTED + 60_000)
    const encoded = encodeSpeechTranscript([prior], MEETING_SPEECH_LIMITS)
    writeFileSync(join(meetings, name), draftDocumentBody(encoded))
    const read = await readCrashedMeetingFile(meetings, name)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.lines[0]?.text).toBe(PRIOR)
    expect(read.lines[0]?.speech).toBeTruthy()
    const stored = await writeCrashedMeetingFile(meetings, name, [...read.lines, line(ADDED, STARTED + 61_000)])
    const text = readFileSync(join(meetings, name), 'utf8')
    expect(stored).toBe(true)
    expect(text).toContain(PRIOR)
    expect(text).toContain(ADDED)
    expect(text).toContain('<!-- metis-speech-provenance:v1 -->')
    expect(text).toContain('type: meeting-transcript-draft')
    expect(text).toContain('## Transcript so far')
    const decoded = decodeStoredMeetingSpeech(text)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') {
      expect(decoded.lines.map((entry) => entry.text)).toEqual([PRIOR, ADDED])
      expect(decoded.lines[0]?.speech).toBeTruthy()
    }
    expect(recall.recallRead).not.toHaveBeenCalled()
    expect(recall.updateMeetingTranscript).not.toHaveBeenCalled()
  })

  it('replaces an empty draft placeholder and keeps the draft heading', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    writeFileSync(join(meetings, name), draftDocument([]))
    const read = await readCrashedMeetingFile(meetings, name)
    expect(read).toEqual({ ok: true, lines: [] })
    const stored = await writeCrashedMeetingFile(meetings, name, [line(ADDED, STARTED + 1_000)])
    const text = readFileSync(join(meetings, name), 'utf8')
    expect(stored).toBe(true)
    expect(text).toContain(ADDED)
    expect(text.includes('_No speech captured yet._')).toBe(false)
    expect(text).toContain('type: meeting-transcript-draft')
    expect(text).toContain('## Transcript so far')
    expect(recall.recallRead).not.toHaveBeenCalled()
  })

  it('keeps a CRLF draft type and heading when it stores a line', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    writeFileSync(join(meetings, name), draftDocument([line(PRIOR, STARTED)]).replaceAll('\n', '\r\n'))
    const stored = await writeCrashedMeetingFile(meetings, name, [line(PRIOR, STARTED), line(ADDED, STARTED + 1_000)])
    const text = readFileSync(join(meetings, name), 'utf8')
    expect(stored).toBe(true)
    expect(text.includes('\r\n')).toBe(true)
    expect(text).toContain('type: meeting-transcript-draft')
    expect(text).toContain('## Transcript so far')
    expect(text).toContain(ADDED)
  })

  it('does not promote a draft until crashed audio recovery settles', async () => {
    const name = draftFilename(STARTED, stamp(STARTED))
    writeFileSync(join(meetings, name), draftDocument([line(PRIOR, STARTED)]))
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    meetingAudioLaunch.trackCrashedMeetingAudioRecovery(gate)
    const before = meetingAudioLaunch.crashedMeetingAudioRecoveryWaits()
    const settings = { meetingsFolder: meetings, autoSaveTranscripts: true } as Settings
    const pending = recoverOrphanDrafts(settings)
    try {
      expect(meetingAudioLaunch.crashedMeetingAudioRecoveryWaits()).toBe(before + 1)
      expect(readdirHasRecovered(meetings)).toBe(false)
      release()
      await pending
      expect(readdirHasRecovered(meetings)).toBe(true)
      const promoted = promotedText(meetings)
      expect(promoted).toContain(PRIOR)
      expect(promoted).toContain('## Full transcript')
    } finally {
      release()
      await pending.catch(() => undefined)
    }
  })
})

function readdirHasRecovered(folder: string): boolean {
  return readdirSync(folder).some((entry) => entry.endsWith('-recovered.md'))
}

function promotedText(folder: string): string {
  const name = readdirSync(folder).find((entry) => entry.endsWith('-recovered.md'))
  return name ? readFileSync(join(folder, name), 'utf8') : ''
}
