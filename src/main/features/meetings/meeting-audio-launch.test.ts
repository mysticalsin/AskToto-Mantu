import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { draftFilename } from '../../infra/storage/draft-transcript-write-state'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { meetingAudioBase } from './meeting-audio-root'
import { createCarefulPassService, type CarefulPassService } from './careful-pass-service'
import { readCrashedMeetingFile, writeCrashedMeetingFile } from './meeting-audio-draft'
import {
  fileForRecordingStart,
  isMeetingBasename,
  meetingBasenames,
  resetCrashedMeetingAudioRecovery,
  resumeCrashedMeetingAudio
} from './meeting-audio-launch'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { recoverOrphanDrafts } from './draft-recovery'
import { installMeetingSpeechPolicy } from './meeting-speech-policy'
import { formatTranscript } from './transcript-format'
import { stamp } from './transcript-document-format'
import { createMeetingAudioSpool, type MeetingAudioSpool, type SpoolKeyCustody } from './meeting-audio-spool'
import { readJournal } from './journal-reader'
import { liveMeetingJournalDirectory, liveMeetingJournalId } from './live-meeting-journal'
import { appendRecoveredTranscript } from './recovered-audio-journal'
import * as store from '../../store'

vi.mock('electron')

const SR = 16_000
const STARTED = 1_800_000_000_000
const FILE = 'm.md'
const TOKEN = 'slab-token-ax7'
const SECRET = 'secret-body-qx'

const keys: SpoolKeyCustody = {
  generate: () => randomBytes(32),
  wrap: (key) => ({ ok: true, wrapped: 'F:' + key.toString('base64') }),
  unwrap: (wrapped) => ({ ok: true, key: Buffer.from(wrapped.slice(2), 'base64'), keychainRecovery: false }),
  writeFile: async (path, wrapped) => {
    writeFileSync(path, JSON.stringify({ v: 1, kLocal: wrapped }))
    return { ok: true }
  },
  readFile: async (path) => {
    try {
      return { ok: true, wrapped: (JSON.parse(readFileSync(path, 'utf8')) as { kLocal: string }).kLocal }
    } catch {
      return { ok: false, reason: 'missing' }
    }
  }
}

function tone(): Int16Array {
  const out = new Int16Array(Math.round(12 * SR))
  for (const from of [0.5, 5, 9.5]) {
    for (let i = Math.round(from * SR); i < Math.round((from + 2.5) * SR); i++) {
      const t = i / SR
      const wave = Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
      out[i] = Math.round(0.3 * wave * 32_767)
    }
  }
  return out
}

let dir: string
let enabled: boolean
let owner: string | null
let dataRoot: () => string
let clock: number

function make(): MeetingAudioSpool {
  return createMeetingAudioSpool({
    userDataPath: () => dataRoot(),
    enabled: () => enabled,
    currentOwnerKey: () => owner,
    keys,
    audit: () => undefined,
    now: () => clock
  })
}

const audioRoot = (): string => join(dataRoot(), 'meeting-audio')
const folders = (): string[] => {
  if (!existsSync(audioRoot())) return []
  return readdirSync(audioRoot()).filter((name) => /^\d+$/.test(name))
}
const binNames = (startedAt = STARTED): string[] => {
  const folder = join(audioRoot(), String(startedAt))
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.bin')) : []
}

interface Harness {
  service: CarefulPassService
  written: Array<{ file: string; lines: TranscriptLine[] }>
  binsAtWrite: () => string[] | null
  decodes: () => number
  dispose: () => void
}

function harness(
  spool: MeetingAudioSpool,
  over: { sleep?: () => Promise<void>; writeLines?: () => Promise<boolean> } = {}
): Harness {
  const written: Array<{ file: string; lines: TranscriptLine[] }> = []
  let bins: string[] | null = null
  let decodes = 0
  let service: CarefulPassService
  service = createCarefulPassService({
    spool,
    readMeeting: async () => ({ ok: true, lines: [] }),
    writeLines: async (file, lines) => {
      bins = binNames()
      written.push({ file, lines: lines.map((line) => ({ ...line })) })
      return over.writeLines ? over.writeLines() : true
    },
    transcribe: async () => {
      decodes += 1
      return TOKEN
    },
    clean: (text) => text,
    modelReady: async () => true,
    readPower: async () => ({ onBattery: false }),
    sleep: over.sleep ?? (async () => undefined),
    yieldToUi: async () => undefined
  })
  return { service, written, binsAtWrite: () => bins, decodes: () => decodes, dispose: () => service.dispose() }
}

async function record(spool: MeetingAudioSpool, finish: boolean): Promise<void> {
  expect(await spool.begin(STARTED)).toBe(true)
  expect(await spool.append(STARTED, 'you', STARTED, tone())).toBe(true)
  if (finish) expect(await spool.finish(STARTED, FILE)).not.toBeNull()
}

function textsOf(h: Harness): string[] {
  return h.written.flatMap((entry) => entry.lines.map((line) => line.text))
}

async function journalTexts(userData = dir): Promise<string[]> {
  const read = await readJournal(
    { userDataPath: () => userData, keys, readsAllowed: () => true },
    liveMeetingJournalId(STARTED, owner)
  )
  return read.status === 'ok' ? read.records.map((record) => record.line.text) : []
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crash-launch-'))
  enabled = true
  owner = 'owner-a'
  dataRoot = () => dir
  clock = STARTED
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('launch resumes crashed meeting audio before the sweep', () => {
  it('writes the stub token for a ready spool before the chunks are deleted', async () => {
    await record(make(), true)
    const second = make()
    const h = harness(second)
    let journalSaves = 0
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: async () => [FILE],
      saveRecording: async () => {
        journalSaves += 1
        return true
      }
    })
    expect(textsOf(h)).toContain(TOKEN)
    expect(h.written.map((entry) => entry.file)).toEqual([FILE])
    expect(h.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
    expect(binNames()).toEqual([])
    expect(journalSaves).toBe(0)
    expect(h.decodes()).toBeGreaterThan(0)
  })

  it('schedules a recording into the draft whose start time matches, including a CRLF draft', async () => {
    await record(make(), false)
    const meetings = join(dir, 'meetings')
    mkdirSync(meetings)
    const draft = '.autosave-draft-qx.md'
    const iso = new Date(STARTED).toISOString()
    writeFileSync(join(meetings, draft), `---\r\ndate: ${iso}\r\n---\r\n\r\n`)
    writeFileSync(join(meetings, 'other.md'), `---\ndate: ${new Date(STARTED + 60_000).toISOString()}\n---\n\n`)
    const second = make()
    const h = harness(second)
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: () => meetingBasenames(meetings),
      fileForRecording: (startedAt, files) => fileForRecordingStart(meetings, startedAt, files, async () => 'local')
    })
    expect(h.written.map((entry) => entry.file)).toEqual([draft])
    expect(textsOf(h)).toContain(TOKEN)
    expect(h.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
    expect(binNames()).toEqual([])
    expect(existsSync(liveMeetingJournalDirectory(dir, liveMeetingJournalId(STARTED, owner)))).toBe(false)
  })

  it('writes an unsaved recording into the journal before deleting the chunks', async () => {
    await record(make(), false)
    const second = make()
    const h = harness(second)
    let binsAtSave: string[] = []
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: async () => {
        throw new Error('folder')
      },
      fileForRecording: async () => {
        throw new Error('read')
      },
      saveRecording: async (startedAt, lines) => {
        binsAtSave = binNames()
        return appendRecoveredTranscript({ userDataPath: dir, ownerKey: owner, startedAt, lines, keys })
      }
    })
    expect(binsAtSave.length).toBeGreaterThan(0)
    expect(await journalTexts()).toContain(TOKEN)
    expect(binNames()).toEqual([])
    expect(h.written).toEqual([])
    expect((await journalTexts()).join('\n').includes(SECRET)).toBe(false)
  })

  it('keeps the chunks when the journal save returns false, including after the retry cap', async () => {
    await record(make(), false)
    const failed = make()
    const failing = harness(failed)
    let saves = 0
    await resumeCrashedMeetingAudio({
      spool: failed,
      service: failing.service,
      files: async () => [],
      saveRecording: async () => {
        saves += 1
        return false
      }
    })
    expect(saves).toBe(3)
    expect(failing.decodes()).toBeGreaterThan(0)
    expect(binNames().length).toBeGreaterThan(0)
    expect(await journalTexts()).toEqual([])
  })

  it('keeps the chunks when the journal save throws, including after the retry cap', async () => {
    await record(make(), false)
    const thrown = make()
    const throwing = harness(thrown)
    await resumeCrashedMeetingAudio({
      spool: thrown,
      service: throwing.service,
      files: async () => [],
      saveRecording: async () => {
        throw new Error('journal')
      }
    })
    expect(throwing.decodes()).toBeGreaterThan(0)
    expect(binNames().length).toBeGreaterThan(0)
    expect(await journalTexts()).toEqual([])
  })

  it('never reads or copies another owner', async () => {
    await record(make(), true)
    const folder = join(audioRoot(), String(STARTED))
    const chunkName = readdirSync(folder).find((name) => name.endsWith('.bin'))
    expect(chunkName).toBeTruthy()
    const chunk = readFileSync(join(folder, chunkName as string))
    const elsewhere = join(dir, 'elsewhere')
    mkdirSync(elsewhere)
    owner = 'owner-b'
    const second = make()
    const h = harness(second)
    let saves = 0
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: async () => [FILE],
      saveRecording: async () => {
        saves += 1
        return true
      }
    })
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(saves).toBe(0)
    expect(readdirSync(elsewhere)).toEqual([])
    // Kept for its owner until it expires.
    expect(folders()).toEqual([String(STARTED)])
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (name === 'elsewhere' || !lstatSync(path).isFile()) continue
      expect(readFileSync(path).includes(chunk.subarray(0, 32))).toBe(false)
    }
  })

  it('does not follow a symlink draft and does not copy the text beside it', async () => {
    await record(make(), false)
    const meetings = join(dir, 'meetings')
    mkdirSync(meetings)
    const outside = join(dir, 'outside.md')
    writeFileSync(outside, `---\ndate: ${new Date(STARTED).toISOString()}\n---\n${SECRET}\n`)
    symlinkSync(outside, join(meetings, 'draft.md'), process.platform === 'win32' ? 'file' : undefined)
    const second = make()
    const h = harness(second)
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: () => meetingBasenames(meetings),
      fileForRecording: (startedAt, files) => fileForRecordingStart(meetings, startedAt, files),
      saveRecording: async (startedAt, lines) =>
        appendRecoveredTranscript({ userDataPath: dir, ownerKey: owner, startedAt, lines, keys })
    })
    expect(h.written).toEqual([])
    expect(await journalTexts()).toContain(TOKEN)
    expect((await journalTexts()).join('\n').includes(SECRET)).toBe(false)
    expect(readFileSync(outside, 'utf8').includes(SECRET)).toBe(true)
    expect(binNames()).toEqual([])
  })

  it('does not resume a ready spool into a path, and keeps its chunks', async () => {
    await record(make(), true)
    const second = make()
    const h = harness(second)
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: async () => ['../m.md', 'm.md/extra', `m.md\0no`, `${'a'.repeat(241)}.md`]
    })
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(binNames().length).toBeGreaterThan(0)
    expect(folders()).toEqual([String(STARTED)])
  })

  it('asks once when launch recovery is entered twice at the same time', async () => {
    await record(make(), true)
    const second = make()
    const h = harness(second)
    const deps = {
      spool: second,
      service: h.service,
      files: async () => [FILE]
    }
    await Promise.all([resumeCrashedMeetingAudio(deps), resumeCrashedMeetingAudio(deps)])
    expect(h.written).toHaveLength(1)
    expect(textsOf(h)).toContain(TOKEN)
    expect(binNames()).toEqual([])
  })

  it('deletes an empty recording without transcribing it', async () => {
    expect(await make().begin(STARTED)).toBe(true)
    const second = make()
    const h = harness(second)
    await resumeCrashedMeetingAudio({ spool: second, service: h.service, files: async () => [FILE] })
    expect(h.decodes()).toBe(0)
    expect(folders()).toEqual([])
  })

  it('deletes an expired spool without transcribing it', async () => {
    await record(make(), true)
    clock = STARTED + 25 * 60 * 60 * 1000
    const later = make()
    const h = harness(later)
    await resumeCrashedMeetingAudio({ spool: later, service: h.service, files: async () => [FILE] })
    expect(h.decodes()).toBe(0)
    expect(folders()).toEqual([])
  })

  it('stores an unsaved Windows recording in roaming userData, not beside the local audio root', async () => {
    const roaming = join(dir, 'Roaming', 'Metis')
    const local = join(dir, 'Local')
    const root = meetingAudioBase(roaming, 'win32', local)
    expect(root).toBe(join(local, 'Metis'))
    dataRoot = () => root
    await record(make(), false)
    const second = make()
    const h = harness(second)
    await resumeCrashedMeetingAudio({
      spool: second,
      service: h.service,
      files: async () => [],
      saveRecording: (startedAt, lines) =>
        appendRecoveredTranscript({ userDataPath: roaming, ownerKey: owner, startedAt, lines, keys })
    })
    expect(await journalTexts(roaming)).toContain(TOKEN)
    expect(existsSync(join(local, 'Metis', 'meeting-journal'))).toBe(false)
    expect(existsSync(join(roaming, 'meeting-audio'))).toBe(false)
    expect(binNames()).toEqual([])
  })
})

describe('meeting file names accepted at launch', () => {
  it('accepts a draft basename and refuses a path, a blank name and a name that is too long', () => {
    expect(isMeetingBasename('.autosave-draft-qx.md')).toBe(true)
    expect(isMeetingBasename('m.md')).toBe(true)
    expect(isMeetingBasename('../m.md')).toBe(false)
    expect(isMeetingBasename('m.md/extra')).toBe(false)
    expect(isMeetingBasename('')).toBe(false)
    expect(isMeetingBasename(`m.md\0`)).toBe(false)
    expect(isMeetingBasename(`${'a'.repeat(241)}.md`)).toBe(false)
    expect(isMeetingBasename('notes.txt')).toBe(false)
  })

  it('returns no basename when the meetings folder is missing or holds a non-meeting file', async () => {
    await expect(meetingBasenames(null)).resolves.toEqual([])
    await expect(meetingBasenames(join(dir, 'missing'))).resolves.toEqual([])
    await expect(fileForRecordingStart(join(dir, 'missing'), STARTED, ['m.md'])).resolves.toBeNull()
    const meetings = join(dir, 'meetings')
    mkdirSync(meetings)
    writeFileSync(join(meetings, 'notes.txt'), `date: ${new Date(STARTED).toISOString()}\n`)
    await expect(meetingBasenames(meetings)).resolves.toEqual([])
    await expect(fileForRecordingStart(meetings, STARTED, ['notes.txt'])).resolves.toBeNull()
    const draft = 'note.md'
    writeFileSync(join(meetings, draft), `---\ndate: ${new Date(STARTED).toISOString()}\n---\n${SECRET}\n`)
    await expect(fileForRecordingStart(meetings, STARTED, [draft], async () => 'unknown')).resolves.toBeNull()
    await expect(fileForRecordingStart(meetings, STARTED, [draft], async () => 'dataless')).resolves.toBeNull()
    const probe = fileForRecordingStart(meetings, STARTED, [draft], async () => Promise.reject(new Error('probe')))
    await expect(probe).resolves.toBeNull()
    await expect(fileForRecordingStart(meetings, STARTED, [draft], async () => 'local')).resolves.toBe(draft)
    expect(readFileSync(join(meetings, draft), 'utf8').includes(SECRET)).toBe(true)
  })
})

const PRIOR = 'prior-line-qx'

function priorLine(): TranscriptLine {
  return { speaker: 'you', text: PRIOR, t: STARTED + 60_000 }
}

function meetingsFolder(): string {
  const meetings = join(dir, 'meetings')
  mkdirSync(meetings, { recursive: true })
  return meetings
}

function writePriorDraft(meetings: string): string {
  const name = draftFilename(STARTED, stamp(STARTED))
  const line = priorLine()
  writeFileSync(
    join(meetings, name),
    buildDraftTranscriptDocument(
      { title: 'Weekly sync', mode: 'meeting', startedAt: STARTED, lines: [line], recap: '' },
      STARTED,
      'Weekly sync',
      formatTranscript([line])
    )
  )
  return name
}

function promotedText(meetings: string): string {
  const name = readdirSync(meetings).find((entry) => entry.endsWith('-recovered.md'))
  return name ? readFileSync(join(meetings, name), 'utf8') : ''
}

function draftSettings(meetings: string): Settings {
  return { meetingsFolder: meetings, autoSaveTranscripts: true } as Settings
}

function draftService(
  spool: MeetingAudioSpool,
  meetings: string,
  write: (file: string, lines: TranscriptLine[]) => Promise<boolean>
): { service: CarefulPassService; binsAtWrite: () => string[] | null; writes: () => number } {
  let bins: string[] | null = null
  let writes = 0
  const service = createCarefulPassService({
    spool,
    readMeeting: (file) => readCrashedMeetingFile(meetings, file),
    writeLines: async (file, lines) => {
      writes += 1
      bins = binNames()
      return write(file, lines)
    },
    transcribe: async () => TOKEN,
    clean: (text) => text,
    modelReady: async () => true,
    readPower: async () => ({ onBattery: false }),
    sleep: async () => undefined,
    yieldToUi: async () => undefined
  })
  return { service, binsAtWrite: () => bins, writes: () => writes }
}

async function resumeDraft(spool: MeetingAudioSpool, meetings: string, service: CarefulPassService): Promise<void> {
  await resumeCrashedMeetingAudio({
    spool,
    service,
    files: () => meetingBasenames(meetings),
    fileForRecording: (startedAt, files) => fileForRecordingStart(meetings, startedAt, files, async () => 'local')
  })
}

describe('a crashed recording with an autosave draft is stored before the chunks go', () => {
  beforeEach(() => {
    useStorageForTests()
    installMeetingSpeechPolicy()
  })

  afterEach(() => {
    resetCrashedMeetingAudioRecovery()
  })

  it('writes the stub token into the draft before deleting the chunks, and promotion keeps it', async () => {
    await record(make(), false)
    const meetings = meetingsFolder()
    const name = writePriorDraft(meetings)
    const spool = make()
    const h = draftService(spool, meetings, (file, lines) => writeCrashedMeetingFile(meetings, file, lines))
    await resumeDraft(spool, meetings, h.service)
    const draft = readFileSync(join(meetings, name), 'utf8')
    expect(h.writes()).toBe(1)
    expect(h.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
    expect(draft).toContain(TOKEN)
    expect(draft).toContain(PRIOR)
    expect(draft).toContain('type: meeting-transcript-draft')
    expect(draft).toContain('## Transcript so far')
    expect(binNames()).toEqual([])
    await recoverOrphanDrafts(draftSettings(meetings))
    const promoted = promotedText(meetings)
    expect(promoted).toContain(TOKEN)
    expect(promoted).toContain(PRIOR)
    expect(promoted).toContain('type: meeting-transcript')
    expect(promoted).toContain('## Full transcript')
    expect(promoted.includes('meeting-transcript-draft')).toBe(false)
  })

  it('keeps the chunks when the draft write returns false, and promotion has no token', async () => {
    await record(make(), false)
    const meetings = meetingsFolder()
    const name = writePriorDraft(meetings)
    const spool = make()
    const h = draftService(spool, meetings, async () => false)
    await resumeDraft(spool, meetings, h.service)
    expect(h.writes()).toBe(3)
    expect(h.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
    expect(binNames().length).toBeGreaterThan(0)
    expect(readFileSync(join(meetings, name), 'utf8').includes(TOKEN)).toBe(false)
    await recoverOrphanDrafts(draftSettings(meetings))
    const promoted = promotedText(meetings)
    expect(promoted.includes(TOKEN)).toBe(false)
    expect(promoted).toContain(PRIOR)
  })

  it('keeps the chunks when the draft cannot be read, including after the retry cap', async () => {
    await record(make(), false)
    const meetings = meetingsFolder()
    const name = draftFilename(STARTED, stamp(STARTED))
    const iso = new Date(STARTED).toISOString()
    writeFileSync(join(meetings, name), `---\ntype: meeting-transcript-draft\ndate: ${iso}\n---\n\nNo heading here\n`)
    const spool = make()
    const h = draftService(spool, meetings, (file, lines) => writeCrashedMeetingFile(meetings, file, lines))
    await resumeDraft(spool, meetings, h.service)
    expect(h.writes()).toBe(0)
    expect(binNames().length).toBeGreaterThan(0)
    await recoverOrphanDrafts(draftSettings(meetings))
    expect(promotedText(meetings).includes(TOKEN)).toBe(false)
  })

  it('writes the token into the promoted meeting on the next launch after a failed draft write', async () => {
    await record(make(), false)
    const meetings = meetingsFolder()
    const name = writePriorDraft(meetings)
    const first = make()
    const failed = draftService(first, meetings, async () => false)
    await resumeDraft(first, meetings, failed.service)
    expect(binNames().length).toBeGreaterThan(0)
    await recoverOrphanDrafts(draftSettings(meetings))
    expect(existsSync(join(meetings, name))).toBe(false)
    expect(promotedText(meetings).includes(TOKEN)).toBe(false)
    expect(promotedText(meetings)).toContain(PRIOR)
    const settings = vi.spyOn(store, 'getSettings').mockReturnValue(draftSettings(meetings))
    try {
      const second = make()
      const retry = draftService(second, meetings, (file, lines) => writeCrashedMeetingFile(meetings, file, lines))
      await resumeDraft(second, meetings, retry.service)
      const promoted = promotedText(meetings)
      expect(retry.writes()).toBe(1)
      expect(retry.binsAtWrite()?.length ?? 0).toBeGreaterThan(0)
      expect(promoted).toContain(TOKEN)
      expect(promoted).toContain(PRIOR)
      expect(promoted).toContain('type: meeting-transcript')
      expect(promoted.includes('meeting-transcript-draft')).toBe(false)
      expect(binNames()).toEqual([])
    } finally {
      settings.mockRestore()
    }
  })

  it('does not journal a ready spool whose meeting file is gone', async () => {
    await record(make(), true)
    const spool = make()
    const h = harness(spool)
    let saves = 0
    await resumeCrashedMeetingAudio({
      spool,
      service: h.service,
      files: async () => ['other.md'],
      saveRecording: async () => {
        saves += 1
        return true
      }
    })
    expect(saves).toBe(0)
    expect(h.decodes()).toBe(0)
    expect(h.written).toEqual([])
    expect(binNames().length).toBeGreaterThan(0)
  })
})
