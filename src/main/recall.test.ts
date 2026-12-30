import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  renameSync,
  statSync
} from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFile } from 'node:fs/promises'
import { safeStorage } from 'electron'
import { saveMeeting, isEncryptedFile } from './transcripts'
import { resetMeetingMarks, setMeetingMark } from './features/meetings/meeting-marks-store'
import {
  listMeetings,
  deleteMeeting,
  recallRead,
  searchMeetings,
  searchMeetingsLatest,
  deleteAllMeetings,
  sweepExpiredMeetings,
  updateMeetingRecap,
  updateMeetingTranscript,
  renameMeeting,
  setMeetingCrmPushed,
  setMeetingPushMarker,
  setMeetingConfidential,
  isMeetingConfidentialOnDisk,
  meetingTextNeedsRecap,
  openExplicitly,
  HYDRATION_BUSY_MSG,
  HYDRATION_FAILED_MSG
} from './recall'
import { meetingOpenTarget } from './history-actions'
import { crmPushDone, crmPushKey, seedCrmPushed } from '../renderer/src/lib/review-push-memory'
import { readLegacyTranscript } from './features/meetings/legacy-transcript'
import { noteFromFiles, readAgendaMemory, recordAgendaEvents } from './brain/agenda-memory'
import { extractionSlug } from './brain/inputs'
import { readIndex, writeIndex, writeMeetingExtraction } from './brain/store'
import { publishMeetingCard, wikiDir } from './brain/publish'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings, SaveMeeting } from '@shared/ipc'
import type { RecallHydration } from '@shared/recall-hydration'
import { useStorageForTests } from './infra/storage/meetings-storage'
import { withMeetingMutation } from './infra/storage/meeting-mutation-lane'
import type { ContentPresence } from './infra/storage/dataless'
import { HYDRATE_DEADLINE_MS } from './infra/storage/gateway'
import { propagateMeetingMemoryDeletion } from './memory-server/delete-propagation'

/**
 * The lines a successful read must have.
 *
 * `lines` is optional on the result type, so indexing it is a type error — correctly, because a read that
 * parsed nothing returns none. The tests were reaching straight into it behind an `if (r.ok)` that does
 * not narrow it. This makes the assumption an ASSERTION: an absent lines[] is a failure of the thing under
 * test, and it now says so instead of surfacing as "possibly undefined" or being cast away.
 */
function linesOf(r: {
  lines?: { t: number; speaker: string; text: string; lang?: string }[]
}): { t: number; speaker: string; text: string; lang?: string }[] {
  if (!r.lines) throw new Error('read returned no lines — the transcript did not parse')
  return r.lines
}

vi.mock('electron')

// Stub the settings store entirely — recall.ts/transcripts.ts only ever read it via getSettings(), and
// stubbing avoids touching the real userData directory (ensureDir/mkdir), which the test sandbox blocks
// outside its own temp dir. vitest hoists vi.mock() above the static imports above, so this is in effect
// for them regardless of source order.
let testSettings: Settings
vi.mock('./store', () => ({ getSettings: () => testSettings }))

// The memory tombstone is observed, not sent: no memory server is configured in tests and only the call matters here.
vi.mock('./memory-server/delete-propagation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./memory-server/delete-propagation')>()),
  propagateMeetingMemoryDeletion: vi.fn(async () => undefined)
}))

// MQA-033: the field trigger is an unhydrated OneDrive Files-On-Demand placeholder (or an AV/EDR
// share-lock) where stat() still succeeds and readFile() throws — not something Node can be made to
// reproduce deterministically on every platform. So the read is failed at the fs boundary for the paths
// in this set, leaving stat() (the readCache key) genuinely untouched, exactly as on a placeholder.
const { unreadablePaths } = vi.hoisted(() => ({ unreadablePaths: new Set<string>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = (async (path: unknown, ...rest: unknown[]) => {
    if (typeof path === 'string' && unreadablePaths.has(path)) {
      throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: 'EBUSY' })
    }
    return (actual.readFile as (...a: never[]) => Promise<unknown>)(path as never, ...(rest as never[]))
  }) as unknown as typeof actual.readFile
  return { ...actual, default: { ...actual, readFile }, readFile }
})

// Language-switch markers must survive the save → reparse → rewrite round trip: recall's line regex
// rightly skips marker PROSE, so lang tags are re-derived per line via detectLanguage — without that,
// a Speaker Intelligence backfill (updateMeetingNames → formatTranscript over reparsed lines) silently
// stripped every marker, and a retroactive recap saw no switches (4-agent review, regression hunter).
describe('recall — language tags round-trip through save → recallRead', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-lang-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each([false, true])('MQA-310 round-trips measured duration with encryption=%s', async (encrypted) => {
    testSettings.encryptTranscripts = encrypted
    const saved = await saveMeeting(testSettings, {
      title: 'Synthetic duration check',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      durationMs: 28_840,
      recap: '',
      lines: [{ t: 1_700_000_000_000, speaker: 'unknown', text: 'Synthetic speech.' }]
    })
    if (encrypted) expect(isEncryptedFile(saved)).toBe(true)
    else expect(readFileSync(saved, 'utf8')).toContain('duration_ms: 28840')
    expect((await recallRead(basename(saved))).durationMs).toBe(28_840)
    expect((await listMeetings())[0].durationMin).toBe(1)
  })

  it.each([
    '-1',
    'NaN',
    'Infinity',
    'not-a-number'
  ])('MQA-310 ignores invalid persisted duration %s', async (duration) => {
    const file = 'invalid-duration.md'
    writeFileSync(
      join(folder, file),
      `---\ntype: meeting-transcript\ndate: 2026-09-12T10:00:00Z\nduration_ms: ${duration}\n---\n## Full transcript\n\n**[10:00:00] Speaker:** Synthetic speech.\n`
    )
    expect((await recallRead(file)).durationMs).toBeUndefined()
  })

  it('gives back a summary and a marker under which the CRM push is still known', async () => {
    const startedAt = 1_700_000_000_000
    const recap = '## Overview\r\nPrice the pilot.\r\n'
    setMeetingMark(startedAt, { t: startedAt + 5_000, note: 'budget' })
    const file = basename(
      await saveMeeting(testSettings, {
        title: 'Synthetic push check',
        mode: 'meeting',
        startedAt,
        recap,
        lines: [{ t: startedAt, speaker: 'unknown', text: 'Synthetic speech.' }]
      })
    )
    const key = crmPushKey({ summary: recap, startedAt }, 'crm')
    expect((await setMeetingCrmPushed(testSettings, file, key)).ok).toBe(true)
    const read = await recallRead(file)
    seedCrmPushed(read.crmPushedKey)
    expect(crmPushDone('idle', { summary: read.recap ?? '', startedAt: read.startedAt }, 'crm')).toBe(true)
    resetMeetingMarks()
  })

  it('re-derives lang on reparse so formatTranscript re-emits the same switch markers', async () => {
    const t0 = 1_700_000_000_000
    const meeting: SaveMeeting = {
      title: 'WUM Brazil',
      mode: 'meeting',
      startedAt: t0,
      lines: [
        { speaker: 'them', text: 'Então vamos ver isso com você, não é, para o contrato.', t: t0, lang: 'Portuguese' },
        {
          speaker: 'you',
          text: 'So we are going to talk about the budget and the plan for the team.',
          t: t0 + 60_000,
          lang: 'English'
        }
      ],
      recap: ''
    }
    const file = await saveMeeting(testSettings, meeting)
    const saved = readFileSync(file, 'utf8')
    expect(saved).toContain('_[conversation switches to English]_')

    const r = await recallRead(basename(file))
    expect(r.ok).toBe(true)
    expect(r.lines?.map((l) => l.lang)).toEqual(['Portuguese', 'English'])

    // The exact rewrite the Speaker Intelligence backfill performs: formatTranscript over reparsed lines.
    const { formatTranscript } = await import('./features/meetings/transcript-format')
    expect(formatTranscript(r.lines ?? [])).toContain('_[conversation switches to English]_')
  })
})

// M2-0445: on a slow Windows machine the placeholder probe (a cold powershell.exe) outlives the storage
// gateway's read deadline. An import saved its meeting, then recallRead of that just-written file came back
// 'degraded' (probe still running) or 'unknown' (probe failed) and the meeting read as having no transcript.
describe('recall — a just-saved meeting reads back while the placeholder probe cannot answer', () => {
  let folder: string
  const meeting = (): SaveMeeting => ({
    title: 'Synthetic import',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    durationMs: 4_000,
    recap: '',
    lines: [{ t: 1_700_000_000_000, speaker: 'unknown', text: 'Synthetic decoded speech.' }]
  })
  const probes = {
    'outlives the read deadline': () => new Promise<never>(() => {}),
    fails: async (files: readonly { path: string }[]) =>
      new Map(files.map((f): [string, ContentPresence] => [f.path, 'unknown']))
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-probe-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(Object.entries(probes))('returns the saved transcript lines when the probe %s', async (_, classify) => {
    useStorageForTests({ detector: { classify } })
    const file = await saveMeeting(testSettings, meeting())
    const r = await recallRead(basename(file))
    expect(r.error).toBeUndefined()
    expect(r.ok).toBe(true)
    expect(linesOf(r).map((l) => l.text)).toEqual(['Synthetic decoded speech.'])
  })

  it('still leaves a version it did not write to the probe', async () => {
    useStorageForTests({ detector: { classify: probes.fails } })
    const file = await saveMeeting(testSettings, meeting())
    // Another writer (or a sync client) changed the file after the save: this version is not ours.
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`)
    const r = await recallRead(basename(file))
    expect(r.ok).toBe(false)
    expect(r.lines).toBeUndefined()
  })
})

describe('recall — managed summary-only meetings', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-summary-only-'))
    testSettings = {
      meetingsFolder: folder,
      encryptTranscripts: false,
      enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: true }
    } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('lists, searches, reads, edits, and erases a retained summary without retaining a transcript', async () => {
    const recap = '## Overview:\n\nConfirm the processing region.\n\n## Actions:\n\n- [ ] Confirm region'
    const saved = await saveMeeting(testSettings, {
      title: 'Processing region',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      durationMs: 60_000,
      lines: [{ speaker: 'them', text: 'VERBATIM_MUST_NOT_SURVIVE', t: 1_700_000_000_000 }],
      recap,
      recapStatus: 'complete'
    })
    const file = basename(saved)

    expect((await listMeetings()).map((meeting) => meeting.file)).toContain(file)
    expect((await searchMeetings('processing region')).hits.map((meeting) => meeting.file)).toContain(file)
    expect(readFileSync(saved, 'utf8')).not.toContain('VERBATIM_MUST_NOT_SURVIVE')

    const firstRead = await recallRead(file)
    expect(firstRead).toMatchObject({ ok: true, recap, recapStatus: 'complete', lines: [] })

    const edited = '## Overview:\n\nProcess in the approved region.\n\n## Actions:\n\n- [ ] Confirm retention'
    await expect(updateMeetingRecap(testSettings, file, edited, 'complete')).resolves.toEqual({ ok: true })
    expect(readFileSync(saved, 'utf8')).toContain('## Retention')
    expect(await recallRead(file)).toMatchObject({ ok: true, recap: edited, lines: [] })

    // A user may rename a file outside Métis. Ownership must still recognize the summary frontmatter
    // during Delete all, rather than leaving the retained meeting behind indefinitely.
    const renamed = join(folder, 'hand-renamed-summary.md')
    renameSync(saved, renamed)
    await expect(deleteAllMeetings()).resolves.toMatchObject({ ok: true, deleted: 1 })
    expect(existsSync(renamed)).toBe(false)
  })
})

// Tony reported "delete doesn't delete" on a saved meeting in History. This exercises the real file-IO
// path end to end (save → list → delete → list again) against a temp folder, the same way the app does.
describe('recall — deleteMeeting', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Q3 planning sync',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 }],
    recap: 'Decided to ship in Q3.'
  }

  it('removes the file and its index.md row, and the meeting no longer lists', async () => {
    const file = await saveMeeting(testSettings, meeting)
    expect(existsSync(file)).toBe(true)

    const before = await listMeetings()
    expect(before.some((m) => file.endsWith(m.file))).toBe(true)

    const indexPath = join(folder, 'index.md')
    expect(existsSync(indexPath)).toBe(true)
    // basename(), not a POSIX-only '/' split — `file` is a platform-native absolute path (backslashes on
    // Windows), and index.md's row links only ever carry the bare filename (see appendIndexRow).
    expect(readFileSync(indexPath, 'utf8')).toContain(basename(file))

    const r = await deleteMeeting(file)
    expect(r.ok).toBe(true)
    expect(existsSync(file)).toBe(false)
    expect(readFileSync(indexPath, 'utf8')).not.toContain(basename(file))

    const after = await listMeetings()
    expect(after.some((m) => file.endsWith(m.file))).toBe(false)
  })

  it('keeps the calendar event of a confidential meeting hidden, also when nothing had read the meeting yet', async () => {
    const startMs = meeting.startedAt
    const held = { subject: 'Layoffs', startMs, endMs: startMs + 3_600_000, allDay: false, attendees: [] }
    await recordAgendaEvents(testSettings, [held], { nowMs: held.endMs })
    const file = basename(await saveMeeting(testSettings, meeting))
    expect(await setMeetingConfidential(testSettings, file, true)).toEqual({ ok: true })
    expect((await deleteMeeting(file)).ok).toBe(true)
    expect(readAgendaMemory(testSettings)).toEqual([])
    // An ordinary one leaves its event.
    const later = { ...held, subject: 'Pricing', startMs: held.endMs, endMs: held.endMs + 3_600_000 }
    await recordAgendaEvents(testSettings, [later], { nowMs: later.endMs })
    const lines = [{ speaker: 'them' as const, text: 'Prices', t: later.startMs }]
    const plain = basename(await saveMeeting(testSettings, { ...meeting, startedAt: later.startMs, lines }))
    // Its mark was set, and taken off in the file alone.
    await setMeetingConfidential(testSettings, plain, true)
    await noteFromFiles(testSettings, [plain])
    expect(readAgendaMemory(testSettings)).toEqual([])
    await setMeetingConfidential(testSettings, plain, false)
    expect((await deleteMeeting(plain)).ok).toBe(true)
    expect(readAgendaMemory(testSettings).map((r) => r.subject)).toEqual(['Pricing'])
  })

  it('accepts a bare basename (what the renderer sends) as well as a full path', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const bareName = basename(file)
    const r = await deleteMeeting(bareName)
    expect(r.ok).toBe(true)
    expect(existsSync(file)).toBe(false)
  })

  it('reports a clear error instead of throwing on a second delete of the same file', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const first = await deleteMeeting(file)
    expect(first.ok).toBe(true)
    const second = await deleteMeeting(file)
    expect(second.ok).toBe(false)
    expect(second.error).toMatch(/not found/i)
  })

  it('surfaces the recap-derived topics from frontmatter in listMeetings', async () => {
    await saveMeeting(testSettings, {
      ...meeting,
      recap: '## Title:\nRoadmap lock-in\n\n## Tags:\nroadmap, Q3, budget\n\n## Overview:\nx'
    })
    const list = await listMeetings()
    expect(list[0].title).toBe('Roadmap lock-in')
    expect(list[0].topics).toEqual(['roadmap', 'Q3', 'budget'])
  })

  it('omits topics when the meeting has no recap tags', async () => {
    await saveMeeting(testSettings, meeting)
    const list = await listMeetings()
    expect(list[0].topics).toBeUndefined()
  })
})

describe('recall — deleteAllMeetings', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('removes every saved meeting and the index in one call', async () => {
    const base: SaveMeeting = {
      title: 'M',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [],
      recap: 'r'
    }
    const f1 = await saveMeeting(testSettings, { ...base, title: 'One', startedAt: 1_700_000_000_000 })
    const f2 = await saveMeeting(testSettings, { ...base, title: 'Two', startedAt: 1_700_000_100_000 })
    expect((await listMeetings()).length).toBe(2)

    const r = await deleteAllMeetings()
    expect(r.ok).toBe(true)
    expect(r.deleted).toBe(2)
    expect(existsSync(f1)).toBe(false)
    expect(existsSync(f2)).toBe(false)
    expect(existsSync(join(folder, 'index.md'))).toBe(false)
    expect((await listMeetings()).length).toBe(0)
  })

  it('is a safe no-op when there is nothing to delete', async () => {
    const r = await deleteAllMeetings()
    expect(r.ok).toBe(true)
    expect(r.deleted).toBe(0)
  })

  it('stops once the owner it was confirmed for is gone and reports the rest as not deleted', async () => {
    const base: SaveMeeting = {
      title: 'M',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [],
      recap: 'r'
    }
    const f1 = await saveMeeting(testSettings, { ...base, title: 'One', startedAt: 1_700_000_000_000 })
    const f2 = await saveMeeting(testSettings, { ...base, title: 'Two', startedAt: 1_700_000_100_000 })

    let checks = 0
    // True for the first file's two reads (before it is touched and before its tombstone), false from the second file on.
    const r = await deleteAllMeetings(() => checks++ < 2)
    expect(r.deleted).toBe(1)
    expect(r.failed).toHaveLength(1)
    expect(r.ok).toBe(false)
    expect([f1, f2].filter((f) => existsSync(f))).toHaveLength(1)
  })

  it("withholds a meeting's memory tombstone when the owner leaves between the file's removal and the tombstone", async () => {
    vi.mocked(propagateMeetingMemoryDeletion).mockClear()
    const base: SaveMeeting = {
      title: 'M',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [],
      recap: 'r'
    }
    const f1 = await saveMeeting(testSettings, { ...base, title: 'One', startedAt: 1_700_000_000_000 })
    const f2 = await saveMeeting(testSettings, { ...base, title: 'Two', startedAt: 1_700_000_100_000 })

    let checks = 0
    const r = await deleteAllMeetings(() => checks++ === 0)
    expect(propagateMeetingMemoryDeletion).not.toHaveBeenCalled()
    expect(r.deleted).toBe(0)
    expect(r.failed).toHaveLength(2)
    expect(r.ok).toBe(false)
    expect([f1, f2].filter((f) => existsSync(f))).toHaveLength(1)
  })

  it('sends one memory tombstone per removed meeting while the owner stays', async () => {
    vi.mocked(propagateMeetingMemoryDeletion).mockClear()
    const base: SaveMeeting = {
      title: 'M',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [],
      recap: 'r'
    }
    const f1 = await saveMeeting(testSettings, { ...base, title: 'One', startedAt: 1_700_000_000_000 })
    const f2 = await saveMeeting(testSettings, { ...base, title: 'Two', startedAt: 1_700_000_100_000 })

    const r = await deleteAllMeetings(() => true)
    expect(r.deleted).toBe(2)
    expect(propagateMeetingMemoryDeletion).toHaveBeenCalledTimes(2)
    expect(
      vi
        .mocked(propagateMeetingMemoryDeletion)
        .mock.calls.map(([file]) => basename(file))
        .sort()
    ).toEqual([basename(f1), basename(f2)].sort())
  })

  it('keeps the index for the next run of the owner who left during the sweep', async () => {
    const base: SaveMeeting = {
      title: 'M',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [],
      recap: 'r'
    }
    await saveMeeting(testSettings, { ...base, title: 'One', startedAt: 1_700_000_000_000 })
    await saveMeeting(testSettings, { ...base, title: 'Two', startedAt: 1_700_000_100_000 })
    expect(existsSync(join(folder, 'index.md'))).toBe(true)

    let checks = 0
    const r = await deleteAllMeetings(() => checks++ === 0)
    expect(r.ok).toBe(false)
    expect(existsSync(join(folder, 'index.md'))).toBe(true)
  })

  const settle = () => new Promise<void>((r) => setTimeout(r, 100))
  const oneMeeting = () =>
    saveMeeting(testSettings, { title: 'One', mode: 'meeting', startedAt: 1_700_000_000_000, lines: [], recap: 'r' })

  it('waits for a write that holds the meeting lane before removing that meeting', async () => {
    const f1 = await oneMeeting()
    let open!: () => void
    const gate = new Promise<void>((r) => {
      open = r
    })
    const held = withMeetingMutation(f1, async () => {
      await gate
    })
    const wipe = deleteAllMeetings()
    await settle()
    expect(existsSync(f1)).toBe(true)

    open()
    await held
    const r = await wipe
    expect(r).toMatchObject({ ok: true, deleted: 1 })
    expect(existsSync(f1)).toBe(false)
  })

  it('a write in flight when the wipe starts cannot bring the meeting back', async () => {
    const f1 = await oneMeeting()
    const original = readFileSync(f1)
    let open!: () => void
    const gate = new Promise<void>((r) => {
      open = r
    })
    const held = withMeetingMutation(f1, async () => {
      await gate
      await writeFile(f1, original)
    })
    const wipe = deleteAllMeetings()
    await settle()
    open()
    await held
    const r = await wipe
    expect(existsSync(f1)).toBe(false)
    expect(r).toMatchObject({ ok: true, deleted: 1 })
    expect((await listMeetings()).length).toBe(0)
  })
})

describe('recall — sweepExpiredMeetings (retention)', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('retentionDays <= 0 means off — never deletes anything', async () => {
    await saveMeeting(testSettings, {
      title: 'Ancient',
      mode: 'meeting',
      startedAt: Date.now() - 400 * 24 * 60 * 60 * 1000,
      lines: [],
      recap: 'r'
    })
    const r = await sweepExpiredMeetings(0)
    expect(r.deleted).toBe(0)
    expect((await listMeetings()).length).toBe(1)
  })

  it('deletes only meetings older than the retention window, keeps recent ones', async () => {
    const old = await saveMeeting(testSettings, {
      title: 'Old one',
      mode: 'meeting',
      startedAt: Date.now() - 100 * 24 * 60 * 60 * 1000, // 100 days ago
      lines: [],
      recap: 'r'
    })
    const recent = await saveMeeting(testSettings, {
      title: 'Recent one',
      mode: 'meeting',
      startedAt: Date.now() - 1 * 24 * 60 * 60 * 1000, // yesterday
      lines: [],
      recap: 'r'
    })

    const r = await sweepExpiredMeetings(30) // 30-day retention
    expect(r.deleted).toBe(1)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(recent)).toBe(true)

    const remaining = await listMeetings()
    expect(remaining.length).toBe(1)
    expect(remaining[0].title).toBe('Recent one')
  })

  it('retention sweep removes the published note card of each expired meeting', async () => {
    testSettings = { ...testSettings, publishBrainPages: true } as Settings
    const old = await saveMeeting(testSettings, {
      title: 'Old pricing call',
      mode: 'meeting',
      startedAt: Date.now() - 100 * 24 * 60 * 60 * 1000,
      lines: [{ speaker: 'them', text: 'Quote the enterprise tier', t: Date.now() - 100 * 24 * 60 * 60 * 1000 }],
      recap: '## Overview:\nPricing was discussed.'
    })
    const recent = await saveMeeting(testSettings, {
      title: 'Recent pricing call',
      mode: 'meeting',
      startedAt: Date.now() - 24 * 60 * 60 * 1000,
      lines: [{ speaker: 'them', text: 'Follow up on the quote', t: Date.now() - 24 * 60 * 60 * 1000 }],
      recap: '## Overview:\nFollow up.'
    })
    await publishMeetingCard(testSettings, basename(old))
    await publishMeetingCard(testSettings, basename(recent))
    const cards = (): string[] => readdirSync(join(wikiDir(testSettings), 'meetings'))
    expect(cards()).toHaveLength(2)

    const purgeGraph = vi.fn(() => true)
    const rebuildGraph = vi.fn(async () => {})
    const r = await sweepExpiredMeetings(30, { purgeGraph, rebuildGraph })
    expect(r.deleted).toBe(1)
    expect(existsSync(old)).toBe(false)
    // exactly the expired meeting's card is gone, the recent meeting's card stays
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).toContain('recent')
    // the derived graph still names the deleted meeting, so it is purged and rebuilt once
    expect(purgeGraph).toHaveBeenCalledTimes(1)
    expect(rebuildGraph).toHaveBeenCalledTimes(1)
  })

  it('does not touch the graph when nothing expired', async () => {
    await saveMeeting(testSettings, {
      title: 'Fresh',
      mode: 'meeting',
      startedAt: Date.now(),
      lines: [],
      recap: 'r'
    })
    const purgeGraph = vi.fn(() => true)
    const rebuildGraph = vi.fn(async () => {})
    expect((await sweepExpiredMeetings(30, { purgeGraph, rebuildGraph })).deleted).toBe(0)
    expect(purgeGraph).not.toHaveBeenCalled()
    expect(rebuildGraph).not.toHaveBeenCalled()
  })
})

describe('recall — recallRead recap extraction', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  // Regression: RECAP_PROMPT's real output starts with its own "## Overview:" heading, so a saved
  // meeting's file always has a "## " line immediately inside "## Notes & follow-ups". A prior version
  // of the extraction regex stopped at ANY "## " and captured nothing — reopening any past meeting from
  // History showed a permanently empty recap. This reproduces that exact shape end to end (save → read).
  const REAL_SHAPE_RECAP = [
    '## Overview:',
    'We aligned on the Q3 launch and the budget.',
    '',
    '## Topics:',
    '- Launch timeline',
    '',
    '## Action items:',
    '- Send the deck (Alice)'
  ].join('\n')

  it('recovers the full recap even though it contains its own "## " headings', async () => {
    const file = await saveMeeting(testSettings, {
      title: 'Q3 planning sync',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [{ speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 }],
      recap: REAL_SHAPE_RECAP
    })
    const r = await recallRead(file)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.recap).toBe(REAL_SHAPE_RECAP)
  })

  it('recovers the transcript lines alongside the recap', async () => {
    const file = await saveMeeting(testSettings, {
      title: 'Q3 planning sync',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [
        { speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 },
        { speaker: 'you', text: 'Agreed, ship Q3', t: 1_700_000_005_000 }
      ],
      recap: REAL_SHAPE_RECAP
    })
    const r = await recallRead(file)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.lines).toHaveLength(2)
      expect(linesOf(r)[0]).toMatchObject({ speaker: 'them', text: 'Let us lock the roadmap' })
      expect(linesOf(r)[1]).toMatchObject({ speaker: 'you', text: 'Agreed, ship Q3' })
    }
  })

  it('returns an empty recap (not an error) when the meeting had no recap at all', async () => {
    const file = await saveMeeting(testSettings, {
      title: 'No recap meeting',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [{ speaker: 'them', text: 'Quick chat', t: 1_700_000_000_000 }],
      recap: ''
    })
    const r = await recallRead(file)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.recap).toBe('')
  })
})

// Editable AI recap: after a recap is generated it is read-only in the UI; this backend lets the user fix
// a wrong name / tick an action item / annotate. The load-bearing property is PARSEABILITY — the edited
// "## Notes & follow-ups" section must still start/end exactly where recallRead expects, so reopening the
// meeting (and all CRM/follow-up parsing) keeps working. These drive the real save → edit → read path.
describe('recall — updateMeetingRecap', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Q3 planning sync',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [
      { speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 },
      { speaker: 'you', text: 'Agreed, ship Q3', t: 1_700_000_005_000 }
    ],
    // Real-shape recap: its own "## " sub-headings live inside "## Notes & follow-ups".
    recap: '## Overview:\nInitial notes.\n\n## Action items:\n- Send deck (Bob)'
  }

  it('writes a late recap with the names the transcript got since Stop', async () => {
    const t = 1_700_000_000_000
    const lines = [{ speaker: 'them' as const, name: 'Speaker 1', text: 'I will send the deck', t }]
    const file = await saveMeeting(testSettings, { ...meeting, lines, recap: '' })
    const named = lines.map((line) => ({ ...line, name: 'Ada Quill' }))
    await expect(updateMeetingTranscript(testSettings, file, named)).resolves.toEqual({ ok: true })
    // The recap was written from the live transcript and only now comes back.
    await updateMeetingRecap(testSettings, file, '- Speaker 1 sends the deck.', 'complete')
    const read = await recallRead(file)
    expect(read.ok && read.recap).toBe('- Ada Quill sends the deck.')
  })

  it('leaves a label a person typed in the notes, whatever it was renamed to', async () => {
    const t = 1_700_000_000_000
    const lines = [{ speaker: 'them' as const, name: 'Speaker 1', text: 'I will send the deck', t }]
    const file = await saveMeeting(testSettings, { ...meeting, lines, recap: '' })
    await updateMeetingTranscript(testSettings, file, [{ ...lines[0], name: 'Ada Quill' }])
    await updateMeetingRecap(testSettings, file, 'Speaker 1 was misheard: it was Bo.')
    const read = await recallRead(file)
    expect(read.ok && read.recap).toBe('Speaker 1 was misheard: it was Bo.')
  })

  it('says when only the boxes of tasks changed, and not when a word or the status did', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const ticked = meeting.recap!.replace('- Send deck', '- [x] Send deck')
    expect(await updateMeetingRecap(testSettings, file, ticked)).toEqual({ ok: true, ticksOnly: true })
    const unticked = ticked.replace('[x]', '[ ]')
    expect(await updateMeetingRecap(testSettings, file, unticked)).toEqual({ ok: true, ticksOnly: true })
    expect(await updateMeetingRecap(testSettings, file, unticked)).toEqual({ ok: true })
    expect(await updateMeetingRecap(testSettings, file, ticked.replace('deck', 'plan'))).toEqual({ ok: true })
    expect(await updateMeetingRecap(testSettings, file, meeting.recap!.replace('deck', 'plan'), 'complete')).toEqual({
      ok: true
    })
  })

  /** The meeting saved with one marked moment, as Stop writes it. */
  const saveMarked = async (): Promise<string> => {
    setMeetingMark(meeting.startedAt, { t: meeting.startedAt + 1_000, note: 'keep this' })
    const file = await saveMeeting(testSettings, meeting)
    resetMeetingMarks()
    return file
  }
  const marksIn = (file: string): number => (readFileSync(file, 'utf8').match(/^## Marked moments/gm) ?? []).length

  it('a summary the app writes later keeps the marked moments, once', async () => {
    const file = await saveMarked()
    expect(marksIn(file)).toBe(1)
    await updateMeetingRecap(testSettings, file, '## Overview:\nWritten again.', 'complete')
    expect(marksIn(file)).toBe(1)
    expect(readFileSync(file, 'utf8')).toMatch(/keep this\n\n## Full transcript/)
    // The stored summary written back, marks and all, as the catch-up does.
    const read = await recallRead(file)
    await updateMeetingRecap(testSettings, file, read.ok ? (read.recap ?? '') : '', 'complete')
    await updateMeetingRecap(testSettings, file, '## Overview:\nA third one.', 'complete')
    expect(marksIn(file)).toBe(1)
  })

  it('a box ticked on a screen without the marked moments keeps them, in an encrypted file too', async () => {
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    vi.spyOn(safeStorage, 'encryptString').mockImplementation((v: string) =>
      Buffer.from('B64:' + Buffer.from(v, 'utf8').toString('base64'))
    )
    vi.spyOn(safeStorage, 'decryptString').mockImplementation((b: Buffer) =>
      Buffer.from(b.toString('utf8').slice(4), 'base64').toString('utf8')
    )
    testSettings = { ...testSettings, encryptTranscripts: true } as Settings
    const file = await saveMarked()
    const ticked = meeting.recap!.replace('- Send deck', '- [x] Send deck')
    expect(await updateMeetingRecap(testSettings, file, ticked)).toEqual({ ok: true, ticksOnly: true })
    const read = await recallRead(file)
    expect(read.ok && read.recap).toContain('## Marked moments')
    expect(isEncryptedFile(file)).toBe(true)
  })

  it("a person's own edit of the notes is free to remove the marked moments", async () => {
    const file = await saveMarked()
    await updateMeetingRecap(testSettings, file, 'Only my words.')
    expect(marksIn(file)).toBe(0)
  })

  it('rewrites only the recap section; recallRead returns the edit and the transcript still parses', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const edited = '## Overview:\nAlice (not Bob) owns the deck.\n\n## Action items:\n- Send deck (Alice)'
    const r = await updateMeetingRecap(testSettings, file, edited)
    expect(r.ok).toBe(true)

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.recap).toBe(edited) // round-trips through its own internal "## " headings
      expect(read.lines).toHaveLength(2) // "## Full transcript" boundary intact
      expect(linesOf(read)[1]).toMatchObject({ speaker: 'you', text: 'Agreed, ship Q3' })
      expect(read.title).toBe('Q3 planning sync') // frontmatter untouched by a recap edit
    }
  })

  it('refuses a recap replace when the final writer admission callback rejects it', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const original = readFileSync(file, 'utf8')
    const refusal = new Error('held import')
    const beforeReplace = vi.fn(() => {
      throw refusal
    })

    await expect(
      updateMeetingRecap(testSettings, file, 'A replacement recap.', 'complete', beforeReplace)
    ).rejects.toBe(refusal)
    expect(beforeReplace).toHaveBeenCalledTimes(1)
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it.each([null, undefined])('preserves a falsy final writer refusal (%s)', async (refusal) => {
    const file = await saveMeeting(testSettings, meeting)
    const original = readFileSync(file, 'utf8')

    await expect(
      updateMeetingRecap(testSettings, file, 'A replacement recap.', 'complete', () => {
        throw refusal
      })
    ).rejects.toBe(refusal)
    expect(readFileSync(file, 'utf8')).toBe(original)
  })

  it('preserves a transcript recap that uses a Retention heading', async () => {
    const recap =
      '## Retention\n\nKeep the approved decision record for two years.\n\n## Action items:\n- Confirm policy owner'
    const file = await saveMeeting(testSettings, { ...meeting, recap })
    const raw = readFileSync(file, 'utf8')

    expect(meetingTextNeedsRecap(raw)).toBe(false)
    await expect(recallRead(file)).resolves.toMatchObject({ ok: true, recap })

    const edited = '## Retention\n\nKeep the final record for one year.\n\n## Action items:\n- Confirm policy owner'
    await expect(updateMeetingRecap(testSettings, file, edited)).resolves.toEqual({ ok: true })
    await expect(recallRead(file)).resolves.toMatchObject({ ok: true, recap: edited })
  })

  it('accepts a bare basename (what the renderer sends)', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const base = basename(file)
    const r = await updateMeetingRecap(testSettings, base, 'New notes.')
    expect(r.ok).toBe(true)
    const read = await recallRead(file)
    if (read.ok) expect(read.recap).toBe('New notes.')
  })

  it('inserts a notes section when the meeting was saved without a recap', async () => {
    const file = await saveMeeting(testSettings, { ...meeting, recap: '' })
    let read = await recallRead(file)
    if (read.ok) expect(read.recap).toBe('') // no notes section yet

    const r = await updateMeetingRecap(testSettings, file, 'Added after the fact.')
    expect(r.ok).toBe(true)
    read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.recap).toBe('Added after the fact.')
      expect(read.lines).toHaveLength(2) // transcript preserved
    }
  })

  it('rejects an edit that injects the reserved "## Full transcript" heading, leaving the file untouched', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const before = readFileSync(file, 'utf8')
    const r = await updateMeetingRecap(testSettings, file, 'Notes\n\n## Full transcript\nfake line')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/reserved/i)
    expect(readFileSync(file, 'utf8')).toBe(before) // never written
  })

  it('refuses index.md / README.md / non-.md / empty names', async () => {
    for (const bad of ['index.md', 'README.md', 'notes.txt', '']) {
      const r = await updateMeetingRecap(testSettings, bad, 'x')
      expect(r.ok).toBe(false)
    }
  })

  it('reports a clear error on a missing file', async () => {
    const r = await updateMeetingRecap(testSettings, '2024-01-01_000000-gone.md', 'x')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/not found/i)
  })

  it('saves a long recap whole and caps only past the shared limit', async () => {
    const file = await saveMeeting(testSettings, meeting)
    await updateMeetingRecap(testSettings, file, 'A'.repeat(45_000))
    const long = await recallRead(file)
    expect(long.ok && long.recap).toBe('A'.repeat(45_000))
    const r = await updateMeetingRecap(testSettings, file, 'A'.repeat(125_000))
    expect(r.ok).toBe(true)
    const read = await recallRead(file)
    expect(read.ok && read.recap).toBe('A'.repeat(100_000))
  })

  it("preserves the file's own encryption state — encrypted stays encrypted, and follows the file, not the live setting", async () => {
    // Real base64 round-trip through a mocked keychain (mirrors transcripts.test.ts's encryption test).
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    vi.spyOn(safeStorage, 'encryptString').mockImplementation((v: string) =>
      Buffer.from('B64:' + Buffer.from(v, 'utf8').toString('base64'))
    )
    vi.spyOn(safeStorage, 'decryptString').mockImplementation((b: Buffer) => {
      const s = b.toString('utf8')
      return s.startsWith('B64:') ? Buffer.from(s.slice(4), 'base64').toString('utf8') : s
    })
    const enc = { ...testSettings, encryptTranscripts: true } as Settings
    const file = await saveMeeting(enc, meeting)
    expect(isEncryptedFile(file)).toBe(true)

    // Toggle the SETTING off to prove the edit follows the FILE's own encrypted state (isEncryptedFile),
    // not the live encryptTranscripts toggle (which may have changed since the file was saved).
    const settingOff = { ...enc, encryptTranscripts: false } as Settings
    const r = await updateMeetingRecap(settingOff, file, 'Edited while encrypted.')
    expect(r.ok).toBe(true)
    expect(isEncryptedFile(file)).toBe(true) // still encrypted after the edit
    expect(readFileSync(file, 'utf8')).not.toContain('Edited while encrypted.') // ciphertext, not plaintext

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.recap).toBe('Edited while encrypted.')
  })
})

describe('recall — renameMeeting', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Q3 planning sync',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 }],
    recap: 'Decided to ship in Q3.'
  }

  // Regression test: a title containing $-replacement patterns ($&, $1, $`, $$) used to corrupt the
  // frontmatter and H1 because renameMeeting fed the title as the REPLACEMENT STRING to String.replace,
  // where $ is special. Fixed by using replacement functions instead, so it must round-trip verbatim.
  it('rewrites the title verbatim when it contains $-replacement patterns, round-tripping through disk', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const title = 'Deal $500 (A&B) $1 win'
    const r = await renameMeeting(testSettings, file, title)
    expect(r.ok).toBe(true)

    const raw = readFileSync(file, 'utf8')
    expect(raw).toContain(`title: "${title}"`)
    expect(raw).toContain(`# ${title}`)
    // The frontmatter block must still be well-formed (single quoted title: line, closed by ---).
    expect(raw.match(/^---\n[\s\S]*?\n---/)?.[0]).toContain(`title: "${title}"`)

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.title).toBe(title)
  })

  it("handles other $-patterns ($$, $`, $') without corrupting the file", async () => {
    const file = await saveMeeting(testSettings, meeting)
    const title = "cost $$ high $` tail $' end"
    const r = await renameMeeting(testSettings, file, title)
    expect(r.ok).toBe(true)
    const raw = readFileSync(file, 'utf8')
    expect(raw).toContain(`title: "${title}"`)
    expect(raw).toContain(`# ${title}`)
  })

  it('still rewrites a plain title with no special characters', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const r = await renameMeeting(testSettings, file, 'Renamed sync')
    expect(r.ok).toBe(true)
    const read = await recallRead(file)
    if (read.ok) expect(read.title).toBe('Renamed sync')
  })
})

// A meeting file can become undecryptable (corrupted bytes, or encrypted under a different device's
// keychain — common when OneDrive syncs an encrypted transcript to another machine). Before, a per-row
// decrypt failure had to degrade gracefully; these lock that in so one bad row never takes down History.
describe('recall — undecryptable rows degrade gracefully', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-test-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const goodMeeting: SaveMeeting = {
    title: 'Readable meeting',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'This one decrypts fine', t: 1_700_000_000_000 }],
    recap: 'All good.'
  }

  /** Write a file with the v2 envelope marker but malformed JSON after it, so the per-file decrypt
   *  throws internally exactly like a corrupted-on-disk or foreign-keychain transcript would. */
  function writeCorruptEncryptedFile(name: string): string {
    const path = join(folder, name)
    writeFileSync(path, Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.from('not valid json{{{')]))
    return path
  }

  it('listMeetings surfaces an undecryptable meeting as a locked stub instead of dropping it', async () => {
    const goodFile = await saveMeeting(testSettings, goodMeeting)
    writeCorruptEncryptedFile('2024-01-01_000000-corrupt.md')

    const list = await listMeetings()
    // The readable meeting is present, and the encrypted-but-undecryptable file is now visible as a
    // locked stub (was silently dropped before — hiding real meetings the user couldn't decrypt).
    expect(list.some((m) => goodFile.endsWith(m.file))).toBe(true)
    const locked = list.find((m) => m.file === '2024-01-01_000000-corrupt.md')
    expect(locked).toBeDefined()
    expect(locked?.locked).toBe(true)
    expect(list).toHaveLength(2)
  })

  it('searchMeetings skips a corrupt row instead of throwing, and still finds the good ones', async () => {
    await saveMeeting(testSettings, goodMeeting)
    writeCorruptEncryptedFile('2024-01-01_000000-corrupt.md')

    const { hits } = await searchMeetings('decrypts')
    expect(hits).toHaveLength(1)
    expect(hits[0].title).toBe('Readable meeting')
  })

  it('recallRead reports a clear error instead of throwing on a corrupt/undecryptable file', async () => {
    const corruptFile = writeCorruptEncryptedFile('2024-01-01_000000-corrupt.md')
    const r = await recallRead(corruptFile)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/could not be decrypted/i)
  })
})

// MQA-032 — the meetings folder is an arbitrary user-chosen directory (Settings → Change folder), so
// "Delete all Métis data" matching on the .md extension alone permanently unlinked the user's own
// unrelated markdown alongside Métis's files: no backup, no undo, and a confirmation that never
// promised anything but transcripts, notes and the graph. See docs/qa/BUG-LEDGER.md → MQA-032.
describe("recall — deleteAllMeetings erases only Métis's own files (MQA-032)", () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-own-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Q3 planning sync',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Let us lock the roadmap', t: 1_700_000_000_000 }],
    recap: 'Decided to ship in Q3.'
  }

  it("MQA-032: leaves the user's own markdown on disk and reports it as skipped", async () => {
    const saved = await saveMeeting(testSettings, meeting)
    // The user's own notes, sitting in the directory they pointed Métis at.
    const foreign = ['ideas.md', 'todo.md', '2026-budget.md']
    writeFileSync(join(folder, 'ideas.md'), '# Ideas\n\n- Pitch the pilot\n', 'utf8')
    writeFileSync(join(folder, 'todo.md'), '- [ ] Renew the contract\n', 'utf8')
    // Carries a `type:` key of its own (Obsidian/Dataview style) — the exact shape listMeetings drops,
    // so the confirm dialog never counted it either.
    writeFileSync(join(folder, '2026-budget.md'), '---\ntype: book\n---\n\n# Budget\n', 'utf8')

    const r = await deleteAllMeetings()

    expect(existsSync(saved)).toBe(false)
    for (const f of foreign) expect(existsSync(join(folder, f))).toBe(true)
    expect(r.deleted).toBe(1)
    expect([...r.skipped].sort()).toEqual([...foreign].sort())
    expect(r.ok).toBe(true)
  })

  it('MQA-032: still erases every shape Métis owns — meeting, note, draft, renamed and undecryptable', async () => {
    const saved = await saveMeeting(testSettings, meeting)
    // A quick note (saveNote's filename shape) and an in-progress autosave (saveDraftTranscript's).
    writeFileSync(join(folder, '2024-01-01_000000-note-idea.md'), '---\ntype: note\n---\n\n# Idea\n', 'utf8')
    writeFileSync(
      join(folder, '.autosave-draft-2024-01-01_000000-123.md'),
      '---\ntype: meeting-transcript-draft\n---\n',
      'utf8'
    )
    // A transcript the user renamed by hand: the filename no longer identifies it, the frontmatter does.
    writeFileSync(join(folder, 'renault-kickoff.md'), '---\ntype: meeting-transcript\n---\n\n# Renault\n', 'utf8')
    // An encrypted save this device cannot decrypt — still ours, and a GDPR wipe must still remove it.
    writeFileSync(
      join(folder, 'export.md'),
      Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.from('not valid json{{{')])
    )

    const r = await deleteAllMeetings()

    expect(r.skipped).toEqual([])
    expect(r.deleted).toBe(5)
    expect(existsSync(saved)).toBe(false)
    for (const f of [
      '2024-01-01_000000-note-idea.md',
      '.autosave-draft-2024-01-01_000000-123.md',
      'renault-kickoff.md',
      'export.md'
    ]) {
      expect(existsSync(join(folder, f))).toBe(false)
    }
  })

  // MQA-103 (docs/qa/BUG-LEDGER.md): a hand-renamed transcript whose ownership READ throws transiently
  // (an EBUSY/EPERM lock, or an unhydrated OneDrive placeholder — routine on this folder) must be
  // reported as FAILED, never silently folded into `skipped` as if it were the user's own foreign file.
  // An erasure request that reports success while a real transcript survives is a GDPR/CCPA violation.
  it('MQA-103: an unreadable hand-renamed transcript is FAILED, not silently skipped, and ok is false', async () => {
    const saved = await saveMeeting(testSettings, meeting)
    // A transcript the user renamed by hand — its filename no longer identifies it, so ownership can only
    // be decided by reading the frontmatter.
    const renamed = 'acme-renewal.md'
    writeFileSync(join(folder, renamed), '---\ntype: meeting-transcript\n---\n\n# Acme\n', 'utf8')
    // The read of exactly that file throws (a transient lock); every other read passes through untouched.
    const fsp = await import('node:fs/promises')
    const realReadFile = fsp.readFile
    vi.spyOn(fsp, 'readFile').mockImplementation((async (p: Parameters<typeof realReadFile>[0], ...rest: unknown[]) => {
      if (String(p).endsWith(renamed))
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return (realReadFile as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof realReadFile)

    const r = await deleteAllMeetings()

    expect(r.failed).toContain(renamed) // surfaced so the user can retry
    expect(r.skipped).not.toContain(renamed) // NOT quietly treated as a foreign file
    expect(r.ok).toBe(false) // the wipe cannot report success while a real transcript may remain
    expect(existsSync(join(folder, renamed))).toBe(true) // and it was NOT deleted — we could not confirm it ours
    expect(existsSync(saved)).toBe(false) // the readable meeting still got erased
  })
})

// MQA-033 — a transient read error (unhydrated OneDrive Files-On-Demand placeholder, AV/EDR share-lock)
// was indistinguishable from "not a meeting file": the meeting vanished from History AND search with no
// signal, and the null was cached against a stat() that hydration never changes, so it stayed invisible
// for the rest of the session. See docs/qa/BUG-LEDGER.md → MQA-033.
describe('recall — a transient read failure never hides a meeting (MQA-033)', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'asktoto-recall-unreadable-')))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    unreadablePaths.clear()
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Renault kickoff',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Renault wants the pilot live in March', t: 1_700_000_000_000 }],
    recap: 'Pilot in March.'
  }

  it('MQA-033: lists it as an unavailable stub while the read fails, and recovers once it succeeds', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    const before = statSync(file)

    unreadablePaths.add(file)
    const during = await listMeetings()
    const row = during.find((m) => m.file === name)
    expect(row).toBeDefined() // the row must survive the failed read, not silently disappear
    expect(row?.locked).toBe(true)
    expect(row?.title).toContain('Unavailable')
    expect(row?.unavailable).toBe(true) // History renders it as Unavailable, not as a Locked meeting

    // Hydration / lock release changes neither mtimeMs nor size — the readCache key — so a cached null
    // would keep the meeting invisible until the app restarts.
    unreadablePaths.delete(file)
    const after = statSync(file)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.size).toBe(before.size)

    const recovered = await listMeetings()
    expect(recovered.find((m) => m.file === name)?.title).toBe('Renault kickoff')
  })

  it('MQA-033: search finds the meeting again as soon as the file reads, without an app restart', async () => {
    const file = await saveMeeting(testSettings, meeting)

    unreadablePaths.add(file)
    expect((await searchMeetings('march')).hits).toHaveLength(0) // nothing to match on while it can't be read

    unreadablePaths.delete(file)
    const { hits } = await searchMeetings('march')
    expect(hits).toHaveLength(1)
    expect(hits[0].title).toBe('Renault kickoff')
  })

  it('MQA-033: a genuinely non-meeting file is still dropped, and still cached as such', async () => {
    await saveMeeting(testSettings, meeting)
    writeFileSync(join(folder, '2024-01-01_000000-other.md'), '---\ntype: book\n---\n\n# Not a meeting\n', 'utf8')

    const list = await listMeetings()
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe('Renault kickoff')
  })
})

// MQA-078 — the writers escape a title for YAML (`\` → `\\`, `"` → `\"`: transcripts.ts's yamlSafeTitle
// and this module's yamlSafeRenameTitle), but the single reader never unescaped. History showed the raw
// escapes, and the rename box — pre-filled from that same value — re-escaped what was already escaped on
// every commit, doubling the backslashes without bound. See docs/qa/BUG-LEDGER.md → MQA-078.
describe('recall — quote/backslash titles round-trip through the reader (MQA-078)', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-quote-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting: SaveMeeting = {
    title: 'Renault "Phase 2" renewal',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Phase 2 starts in March', t: 1_700_000_000_000 }],
    recap: 'Phase 2 agreed.'
  }

  /** The single level of escaping the writers put in the quoted frontmatter scalar — never more. */
  const onDisk = (s: string): string => `title: "${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

  it('MQA-078: a saved title keeps its quotes in History and on reopen', async () => {
    const file = await saveMeeting(testSettings, meeting)
    expect(readFileSync(file, 'utf8')).toContain(onDisk(meeting.title))

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.title).toBe(meeting.title)
    expect((await listMeetings()).find((m) => m.file === basename(file))?.title).toBe(meeting.title)
  })

  it('MQA-078: two consecutive renames never double the escaping', async () => {
    const file = await saveMeeting(testSettings, meeting)

    const first = 'Renault "Phase 3" renewal'
    expect((await renameMeeting(testSettings, file, first)).ok).toBe(true)
    const afterFirst = await recallRead(file)
    expect(afterFirst.ok).toBe(true)
    if (afterFirst.ok) expect(afterFirst.title).toBe(first)

    // RecallView pre-fills the rename input with the value it just displayed, so the second commit sends
    // back whatever the reader returned — the exact path that escalated \" → \\\" → \\\\\\\" on disk.
    const second = `${afterFirst.ok ? afterFirst.title : ''} \\ Q4`
    expect((await renameMeeting(testSettings, file, second)).ok).toBe(true)

    const expected = 'Renault "Phase 3" renewal \\ Q4'
    const afterSecond = await recallRead(file)
    expect(afterSecond.ok).toBe(true)
    if (afterSecond.ok) expect(afterSecond.title).toBe(expected)
    const raw = readFileSync(file, 'utf8')
    expect(raw).toContain(onDisk(expected))
    expect(raw).toContain(`# ${expected}`)
  })
})

// 514c24b9 updateMeetingTranscript rewrites the transcript clocks and leaves frontmatter alone.
// On 20c2cca0 a leftover offset_ms of [0, 500] was added to the moved 10:00:05 line.
describe('an old transcript edit keeps offset_ms but not its milliseconds', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-offset-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('a line moved to 10:00:05 falls back to that whole second', async () => {
    const started = new Date(2026, 1, 2, 10, 0, 0, 0).getTime()
    const moved = new Date(2026, 1, 2, 10, 0, 5, 0).getTime()
    const file = await saveMeeting(testSettings, {
      title: 'Synthetic',
      mode: 'meeting',
      startedAt: started,
      lines: [
        { speaker: 'you', text: 'Start.', t: started },
        { speaker: 'them', text: 'Half.', t: started }
      ],
      recap: ''
    })
    const seeded = readFileSync(file, 'utf8').replace('---\n', '---\noffset_ms: [0, 500]\n')
    writeFileSync(file, seeded)

    const edited = await updateMeetingTranscript(testSettings, basename(file), [
      { speaker: 'you', text: 'Start.', t: started },
      { speaker: 'them', text: 'Moved.', t: moved }
    ])
    expect(edited.ok).toBe(true)
    const after = readFileSync(file, 'utf8')
    expect(after).toContain('offset_ms: [0, 500]')
    expect(after).toContain('**[10:00:05] Them:** Moved.')
    const read = readLegacyTranscript(after, started)
    const line = read.find((entry) => entry.text === 'Moved.')
    expect(line).toBeDefined()
    expect(line?.t).toBe(moved)
  })
})

// MQA-097 — the midnight-crossing guard seeded prevT with the millisecond-precision frontmatter start
// while every reconstructed line time is floored to the whole second, so a first line inside the start's
// own second looked like a crossing and pushed the whole transcript a day forward. Imported recordings
// (startedAt = raw file mtime, line 0 exactly on it) hit it every time. See docs/qa/BUG-LEDGER.md → MQA-097.
describe('recall — sub-second start times do not shift the transcript a day (MQA-097)', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-midnight-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('MQA-097: an imported meeting whose start carries milliseconds stays on its own calendar day', async () => {
    // What import-jobs.ts produces: startedAt is the source file's raw mtime (a whole second essentially
    // never), and the first chunk's timestamp is that same value.
    const started = new Date(2026, 7, 1, 12, 34, 56, 437).getTime()
    const file = await saveMeeting(testSettings, {
      title: 'Imported call',
      mode: 'meeting',
      startedAt: started,
      lines: [
        { speaker: 'unknown', text: 'So the renewal is agreed for March', t: started },
        { speaker: 'unknown', text: 'And we will confirm the numbers on Friday', t: started + 30_000 },
        { speaker: 'unknown', text: 'Good, I will send the summary over', t: started + 60_000 }
      ],
      recap: 'Renewal agreed.'
    })

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.lines).toHaveLength(3)
    // The full offset keeps this 12:34:56.437 start, on that calendar day.
    expect(linesOf(read)[0].t).toBe(started)
    expect(new Date(linesOf(read)[0].t).toDateString()).toBe(new Date(started).toDateString())
    // Backfill derives endedAt from the last line (index.ts) — a day-shifted span widens the calendar
    // lookup to ~24.5h and guarantees named: 0.
    expect(linesOf(read)[2].t - linesOf(read)[0].t).toBe(60_000)
  })

  it('MQA-097: a genuine midnight crossing still pushes the later lines to the next day', async () => {
    const started = new Date(2026, 7, 1, 23, 59, 30, 250).getTime()
    const file = await saveMeeting(testSettings, {
      title: 'Late night sync',
      mode: 'meeting',
      startedAt: started,
      lines: [
        { speaker: 'them', text: 'We are almost out of time for today', t: started },
        { speaker: 'you', text: 'One more point before we close this out', t: started + 40_000 }
      ],
      recap: 'Ran late.'
    })

    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.lines).toHaveLength(2)
    expect(new Date(linesOf(read)[0].t).toDateString()).toBe(new Date(started).toDateString())
    expect(linesOf(read)[1].t - linesOf(read)[0].t).toBe(40_000) // 00:00:10 the next day, not 23 hours back
  })
})

// MQA-092 — Review's session Set stops the in-session re-arm; this marker is what survives a relaunch.
// Without it, pushing a recap, quitting, relaunching and reopening the meeting re-arms "Push to CRM" and
// a second Confirm files a byte-identical duplicate record in the user's CRM.
describe('setMeetingCrmPushed — the durable "already pushed to the CRM" marker', () => {
  let folder: string
  const meeting: SaveMeeting = {
    title: 'Acme renewal',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Send the revised pricing', t: 1_700_000_000_000 }],
    recap: 'Agreed to revise pricing.'
  }

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-crm-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('writes the fingerprint into frontmatter and reads it back through recallRead', async () => {
    const file = await saveMeeting(testSettings, meeting)
    expect((await recallRead(basename(file))).crmPushedKey).toBeUndefined()

    expect(await setMeetingCrmPushed(testSettings, basename(file), 'a1b2c3')).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toMatch(/^crm_pushed: a1b2c3$/m)
    expect((await recallRead(basename(file))).crmPushedKey).toBe('a1b2c3')
  })

  it('leaves the H1, notes and transcript untouched — only the frontmatter block is rewritten', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const before = readFileSync(file, 'utf8')
    await setMeetingCrmPushed(testSettings, basename(file), 'zz9')
    const after = readFileSync(file, 'utf8')
    expect(after.slice(after.indexOf('\n---', 4))).toBe(before.slice(before.indexOf('\n---', 4)))
  })

  it('replaces an earlier fingerprint rather than appending a second line', async () => {
    const file = await saveMeeting(testSettings, meeting)
    await setMeetingCrmPushed(testSettings, basename(file), 'first')
    await setMeetingCrmPushed(testSettings, basename(file), 'second') // the recap was edited and re-pushed
    const text = readFileSync(file, 'utf8')
    expect(text.match(/^crm_pushed:/gm)).toHaveLength(1)
    expect((await recallRead(basename(file))).crmPushedKey).toBe('second')
  })

  // The key is interpolated into a YAML scalar, so a value carrying a newline or a colon could forge
  // frontmatter (e.g. `confidential: true`, or a bogus `type:`). Refused, not escaped.
  it('refuses any key that could break out of the YAML scalar', async () => {
    const file = await saveMeeting(testSettings, meeting)
    for (const bad of ['a\nconfidential: true', 'has: colon', 'UPPER', 'has space', '', 'x'.repeat(33), '../../etc']) {
      expect(await setMeetingCrmPushed(testSettings, basename(file), bad)).toEqual({
        ok: false,
        error: 'Invalid CRM push key.'
      })
    }
    expect(readFileSync(file, 'utf8')).not.toMatch(/crm_pushed/)
  })

  it('refuses a traversing or non-meeting file name, like every other recall write', async () => {
    for (const bad of ['../../secrets.md', 'index.md', 'README.md', 'notes.txt', '']) {
      expect((await setMeetingCrmPushed(testSettings, bad, 'a1')).ok).toBe(false)
    }
  })

  it('reports a missing meeting instead of creating one', async () => {
    expect(await setMeetingCrmPushed(testSettings, 'never-existed.md', 'a1')).toEqual({
      ok: false,
      error: 'Meeting file not found.'
    })
  })

  it('preserves encryption exactly as found', async () => {
    testSettings = { meetingsFolder: folder, encryptTranscripts: true } as Settings
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
    const file = await saveMeeting(testSettings, meeting)
    expect(isEncryptedFile(file)).toBe(true)

    expect(await setMeetingCrmPushed(testSettings, basename(file), 'enc1')).toEqual({ ok: true })
    expect(isEncryptedFile(file)).toBe(true) // still encrypted — never silently downgraded to cleartext
    expect((await recallRead(basename(file))).crmPushedKey).toBe('enc1')
  })
})

// Q07 (D4-6): ClickUp and "Book next steps" pushes had only module memory, so a remount or relaunch re-armed
// them and a second Confirm created a duplicate task in the team tracker. Same durable-marker shape as the CRM.
describe('setMeetingPushMarker — durable markers for every outbound push (Q07, D4-6)', () => {
  let folder: string
  const meeting: SaveMeeting = {
    title: 'Acme renewal',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Send the revised pricing', t: 1_700_000_000_000 }],
    recap: 'Agreed to revise pricing.'
  }

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-push-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('push markers round-trip', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    const before = await recallRead(name)
    expect(before.clickupPushedKey).toBeUndefined()
    expect(before.nextStepsPushedKeys).toBeUndefined()

    expect(await setMeetingPushMarker(testSettings, name, 'crm_pushed', 'crm1')).toEqual({ ok: true })
    expect(await setMeetingPushMarker(testSettings, name, 'clickup_pushed', 'click1')).toEqual({ ok: true })
    expect(await setMeetingPushMarker(testSettings, name, 'next_steps_pushed', 'step1')).toEqual({ ok: true })
    expect(await setMeetingPushMarker(testSettings, name, 'next_steps_pushed', 'step2')).toEqual({ ok: true })
    expect(await setMeetingPushMarker(testSettings, name, 'next_steps_pushed', 'step1')).toEqual({ ok: true })

    const text = readFileSync(file, 'utf8')
    expect(text).toMatch(/^clickup_pushed: click1$/m)
    expect(text).toMatch(/^next_steps_pushed: step1,step2$/m)
    const read = await recallRead(name)
    expect(read.crmPushedKey).toBe('crm1')
    expect(read.clickupPushedKey).toBe('click1')
    expect(read.nextStepsPushedKeys).toEqual(['step1', 'step2'])
  })

  it('keeps the next-steps list within 2 KB, dropping the oldest keys first', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    for (let i = 0; i < 200; i++) {
      await setMeetingPushMarker(
        testSettings,
        name,
        'next_steps_pushed',
        `k${String(i).padStart(3, '0')}${'a'.repeat(20)}`
      )
    }
    const line = readFileSync(file, 'utf8').match(/^next_steps_pushed: (.*)$/m)?.[1] ?? ''
    expect(line.length).toBeGreaterThan(0)
    expect(line.length).toBeLessThanOrEqual(2048)
    const read = await recallRead(name)
    expect(read.nextStepsPushedKeys?.at(-1)).toMatch(/^k199/)
    expect(read.nextStepsPushedKeys).not.toContain(`k000${'a'.repeat(20)}`)
  })

  it('refuses an unknown field and any key that could break out of the YAML scalar', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    expect((await setMeetingPushMarker(testSettings, name, 'confidential' as never, 'x1')).ok).toBe(false)
    for (const bad of ['a\nconfidential: true', 'has: colon', 'UPPER', '', 'x'.repeat(33), 'a,b']) {
      expect((await setMeetingPushMarker(testSettings, name, 'clickup_pushed', bad)).ok).toBe(false)
      expect((await setMeetingPushMarker(testSettings, name, 'next_steps_pushed', bad)).ok).toBe(false)
    }
    const text = readFileSync(file, 'utf8')
    expect(text).not.toMatch(/clickup_pushed|next_steps_pushed|confidential/)
  })

  it('concurrent markers on one meeting keep every one of them', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    await Promise.all([
      setMeetingPushMarker(testSettings, name, 'next_steps_pushed', 'aa1'),
      setMeetingPushMarker(testSettings, name, 'next_steps_pushed', 'bb2'),
      setMeetingPushMarker(testSettings, name, 'clickup_pushed', 'cc3'),
      setMeetingCrmPushed(testSettings, name, 'dd4')
    ])
    const read = await recallRead(name)
    expect(read.nextStepsPushedKeys?.slice().sort()).toEqual(['aa1', 'bb2'])
    expect(read.clickupPushedKey).toBe('cc3')
    expect(read.crmPushedKey).toBe('dd4')
  })
})

// Q07 (D4-3): Regenerate and Retry share one handler, so a regeneration silently replaced hand-edited notes.
// A durable `recap_edited` marker lets Review ask first, across a relaunch.
describe('updateMeetingRecap — the recap_edited marker (Q07, D4-3)', () => {
  let folder: string
  const meeting: SaveMeeting = {
    title: 'Acme renewal',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Send the revised pricing', t: 1_700_000_000_000 }],
    recap: 'Generated notes.'
  }

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-edited-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('human recap edit sets recap_edited; a generated write clears it', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    expect((await recallRead(name)).recapEdited).toBeUndefined()

    expect(await updateMeetingRecap(testSettings, name, 'My own wording.')).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toMatch(/^recap_edited: true$/m)
    expect((await recallRead(name)).recapEdited).toBe(true)

    expect(await updateMeetingRecap(testSettings, name, '## Overview:\nA fresh summary.', 'complete')).toEqual({
      ok: true
    })
    expect(readFileSync(file, 'utf8')).not.toMatch(/recap_edited/)
    expect((await recallRead(name)).recapEdited).toBeUndefined()
  })

  it('a failed regeneration that restores the edited text keeps the marker', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    await updateMeetingRecap(testSettings, name, 'My own wording.')
    // recapPersistAction writes target.priorText back with an 'incomplete' status when the run produced nothing.
    expect(await updateMeetingRecap(testSettings, name, 'My own wording.', 'incomplete')).toEqual({ ok: true })
    expect((await recallRead(name)).recapEdited).toBe(true)
  })
})

describe('isMeetingConfidentialOnDisk — MCP push defense-in-depth', () => {
  let folder: string
  const meeting: SaveMeeting = {
    title: 'Secret pricing',
    mode: 'meeting',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'them', text: 'Keep this internal', t: 1_700_000_000_000 }],
    recap: 'Internal only.'
  }

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-recall-conf-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('is false for a normal meeting and true after setMeetingConfidential', async () => {
    const file = await saveMeeting(testSettings, meeting)
    await expect(isMeetingConfidentialOnDisk(testSettings, basename(file))).resolves.toBe(false)
    expect(await setMeetingConfidential(testSettings, basename(file), true)).toEqual({ ok: true })
    await expect(isMeetingConfidentialOnDisk(testSettings, basename(file))).resolves.toBe(true)
  })

  it('concurrent setMeetingConfidential and updateMeetingRecap keep both changes', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    const recap = '## Overview:\nBoth writers must survive.'
    const results = await Promise.all([
      setMeetingConfidential(testSettings, name, true),
      updateMeetingRecap(testSettings, name, recap)
    ])
    expect(results).toEqual([{ ok: true }, { ok: true }])
    await expect(isMeetingConfidentialOnDisk(testSettings, name)).resolves.toBe(true)
    const read = await recallRead(name)
    expect(read.ok && read.recap).toBe(recap)
  })

  it('serialises a burst of writers on one file and releases the lock after a failure', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    const burst = await Promise.all([
      renameMeeting(testSettings, name, 'Renamed once'),
      setMeetingCrmPushed(testSettings, name, 'abc123'),
      setMeetingConfidential(testSettings, name, true),
      updateMeetingRecap(testSettings, name, 'Final recap.')
    ])
    expect(burst.every((r) => r.ok)).toBe(true)
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('title: "Renamed once"')
    expect(text).toContain('crm_pushed: abc123')
    expect(text).toContain('confidential: true')
    expect(text).toContain('Final recap.')
    // a writer that cannot read its file fails alone and does not wedge the next one
    expect((await renameMeeting(testSettings, 'missing.md', 'x')).ok).toBe(false)
    expect(await setMeetingConfidential(testSettings, name, false)).toEqual({ ok: true })
  })

  it('fails closed when a duplicated confidential field has any true value', async () => {
    const file = await saveMeeting(testSettings, meeting)
    const name = basename(file)
    const text = readFileSync(file, 'utf8').replace('\n---\n', '\nconfidential: true\nconfidential: false\n---\n')
    writeFileSync(file, text, 'utf8')

    await expect(isMeetingConfidentialOnDisk(testSettings, name)).resolves.toBe(true)
  })

  it('fails closed on a missing or path-traversal file name', async () => {
    await expect(isMeetingConfidentialOnDisk(testSettings, 'no-such-meeting.md')).resolves.toBe(true)
    await expect(isMeetingConfidentialOnDisk(testSettings, '../escape.md')).resolves.toBe(true)
  })
})

// M2-0193 — History list and search classify the listing once and never read a file whose bytes are not
// on this device; a cloud-only meeting is a 'Not downloaded' row, not a hydration.
describe('recall — dataless files are listed, never read (M2-0193)', () => {
  let folder: string
  let reads: string[]
  let cloudOnly: Set<string>
  let notRegular: Set<string>
  let probes: number
  let hold: Promise<void> | undefined
  // A download the provider has not finished yet: the read of this one path waits until `until` settles.
  let heldRead: { path: string; until: Promise<void> } | undefined

  beforeEach(async () => {
    const { readdir, readFile, realpath, stat, lstat } = await import('node:fs/promises')
    reads = []
    cloudOnly = new Set()
    notRegular = new Set()
    probes = 0
    hold = undefined
    heldRead = undefined
    useStorageForTests({
      detector: {
        classify: async (files) => {
          probes += 1
          await hold
          return new Map(files.map((f) => [f.path, cloudOnly.has(f.path) ? 'dataless' : 'local'] as const))
        }
      },
      fs: {
        readdir: (p) => readdir(p),
        readFile: async (p) => {
          reads.push(p)
          if (heldRead?.path === p) await heldRead.until
          return readFile(p)
        },
        realpath: (p) => realpath(p),
        stat: async (p) => {
          const s = await stat(p)
          return notRegular.has(p) ? { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, size: s.size, isFile: () => false } : s
        },
        lstat: (p) => lstat(p).then((s) => ({ isSymbolicLink: s.isSymbolicLink() }))
      }
    })
    folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'asktoto-recall-dataless-')))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    unreadablePaths.clear()
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const meeting = (title: string, startedAt: number): SaveMeeting => ({
    title,
    mode: 'meeting',
    startedAt,
    lines: [{ speaker: 'them', text: 'Pilot goes live in March', t: startedAt }],
    recap: 'Pilot in March.'
  })

  it('keeps the calendar event of a confidential meeting hidden when its file is deleted unread', async () => {
    const hour = 3_600_000
    const [layoffs, pricing, townHall] = ['Layoffs', 'Pricing', 'Town hall'].map((subject, i) => {
      const startMs = 1_700_000_000_000 + i * 2 * hour
      return { subject, startMs, endMs: startMs + hour, allDay: false, attendees: [] }
    })
    await recordAgendaEvents(testSettings, [layoffs, pricing, townHall], { nowMs: townHall.endMs })
    const save = async (event: typeof layoffs): Promise<string> =>
      basename(await saveMeeting(testSettings, meeting(event.subject, event.startMs)))
    // Marked by an earlier version, which leaves no note, and only in the cloud since.
    const marked = await save(layoffs)
    await setMeetingConfidential(testSettings, marked, true)
    // An ordinary one, and one that is gone already.
    const stored = await save(pricing)
    const gone = await save(townHall)
    // Both were read before they went to the cloud. Marking the first took out what was read in it, not its row.
    const row = { at: 1, ok: true }
    await writeIndex(testSettings, { ...readIndex(testSettings), ingested: { [marked]: row, [stored]: row } })
    const read = { ...MeetingExtractionSchema.parse({ title24: 'Pricing' }), source_file: stored }
    await writeMeetingExtraction(testSettings, extractionSlug(stored), read)
    rmSync(join(folder, gone))
    for (const file of [marked, stored]) cloudOnly.add(join(folder, file))
    reads = []

    for (const file of [marked, stored]) expect((await deleteMeeting(file)).ok).toBe(true)
    expect((await deleteMeeting(gone)).ok).toBe(false)
    expect(reads.filter((path) => path.endsWith('.md') && cloudOnly.has(path))).toEqual([])
    const shown = readAgendaMemory(testSettings).map((r) => r.subject)
    expect(shown.sort()).toEqual(['Pricing', 'Town hall'])
  })

  it('lists a dataless meeting as a not-downloaded row without reading it, and keeps the local one whole', async () => {
    const local = await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
    const remote = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
    cloudOnly.add(remote)
    reads.length = 0

    const list = await listMeetings()
    expect(reads).toEqual([local])
    const row = list.find((m) => m.file === basename(remote))
    expect(row?.notDownloaded).toBe(true)
    expect(row?.title).toContain('Not downloaded')
    expect(list.find((m) => m.file === basename(local))?.title).toBe('Local sync')
  })

  it('searches without reading the dataless meeting', async () => {
    const remote = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
    cloudOnly.add(remote)
    reads.length = 0

    expect((await searchMeetings('march')).hits).toHaveLength(0)
    expect((await searchMeetings('marc')).hits).toHaveLength(0)
    expect(reads).toEqual([])
  })

  it('an explicit open hydrates the one dataless file, reports progress, and list and search still do not', async () => {
    const remote = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
    cloudOnly.add(remote)
    reads.length = 0

    await listMeetings()
    await searchMeetings('march')
    expect(reads).toEqual([])

    const progress: string[] = []
    const opened = await recallRead(basename(remote), { hydrate: true, onProgress: (p) => progress.push(p.state) })
    expect(opened.ok).toBe(true)
    expect(reads).toEqual([remote])
    expect(progress).toEqual(['hydrating', 'done'])

    reads.length = 0
    await listMeetings()
    expect(reads).toEqual([])
  })

  it('never reads a non-regular entry on list, search or open, and lists it as unavailable', async () => {
    const odd = await saveMeeting(testSettings, meeting('Pipe sync', 1_700_200_000_000))
    notRegular.add(odd)
    reads.length = 0

    const row = (await listMeetings()).find((m) => m.file === basename(odd))
    expect(row?.title).toContain('Unavailable')
    expect(row?.unavailable).toBe(true)
    expect((await searchMeetings('march')).hits).toHaveLength(0)
    expect(await recallRead(basename(odd))).toEqual({ ok: false, error: 'Could not read the meeting file.' })
    expect(reads).toEqual([])
  })

  it('a background read (no hydrate) never hydrates a dataless meeting', async () => {
    const remote = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
    cloudOnly.add(remote)
    reads.length = 0

    expect(await recallRead(basename(remote))).toEqual({ ok: false, error: 'Could not read the meeting file.' })
    expect(reads).toEqual([])
  })

  it('after an explicit open hydrates a meeting, the next listing shows its real row', async () => {
    const remote = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
    cloudOnly.add(remote)

    expect((await listMeetings()).find((m) => m.file === basename(remote))?.notDownloaded).toBe(true)
    expect((await recallRead(basename(remote), { hydrate: true })).ok).toBe(true)
    cloudOnly.delete(remote)

    const row = (await listMeetings()).find((m) => m.file === basename(remote))
    expect(row?.title).toBe('Cloud sync')
    expect(row?.notDownloaded).toBeUndefined()
  })

  const plainMeeting = (name: string, body: string): string => {
    const file = join(folder, name)
    writeFileSync(
      file,
      `---\ntype: meeting-transcript\ntitle: "${name}"\ndate: 2026-03-01T10:00:00Z\n---\n\n${body}\n`,
      'utf8'
    )
    return file
  }

  it('search caps terms at 16 and reports total', async () => {
    for (let i = 0; i < 27; i += 1) plainMeeting(`2026-03-01_1000${String(i).padStart(2, '0')}-m${i}.md`, 'pilot march')
    plainMeeting('2026-03-02_100000-tail.md', 'needleword')
    const found = await searchMeetings('march')
    expect(found.hits).toHaveLength(25)
    expect(found.total).toBe(27)

    const filler = (n: number): string => Array.from({ length: n }, (_, i) => `filler${i}`).join(' ')
    expect((await searchMeetings(`${filler(15)} needleword`)).hits.map((h) => h.file)).toEqual([
      '2026-03-02_100000-tail.md'
    ])
    // The 17th term is dropped, so the one meeting that holds it no longer matches.
    expect(await searchMeetings(`${filler(16)} needleword`)).toEqual({ hits: [], total: 0 })
  })

  it('projection error is cached for unchanged bytes', async () => {
    const name = '2026-03-03_100000-broken.md'
    const file = plainMeeting(name, '<!-- /metis-speech-provenance -->')
    const row = (await listMeetings()).find((m) => m.file === name)
    expect(row?.title).toContain('Could not read this meeting file')
    expect(row?.unavailable).toBe(true)

    const readsAfterFirst = reads.filter((p) => p === file).length
    expect(readsAfterFirst).toBeGreaterThan(0)
    await listMeetings()
    await searchMeetings('broken')
    expect(reads.filter((p) => p === file)).toHaveLength(readsAfterFirst)

    // Changed bytes are read (and judged) again.
    plainMeeting(name, 'now a readable body, longer than before')
    expect((await listMeetings()).find((m) => m.file === name)?.title).toBe(name)
  })

  it('a search superseded by a newer one returns nothing while the newer one answers', async () => {
    await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
    const first = searchMeetingsLatest('march')
    const second = searchMeetingsLatest('march')
    expect(await first).toEqual({ hits: [], total: 0 })
    expect((await second).hits).toHaveLength(1)
  })

  it('an aborted search returns nothing and reads nothing', async () => {
    await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
    reads.length = 0
    const controller = new AbortController()
    controller.abort()
    expect(await searchMeetings('march', controller.signal)).toEqual({ hits: [], total: 0 })
    expect(reads).toEqual([])
  })

  it('a search aborted while its classify waits on the detector answers at once and reads nothing', async () => {
    await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
    reads.length = 0
    probes = 0
    let release!: () => void
    hold = new Promise((resolve) => (release = resolve))
    const controller = new AbortController()
    const search = searchMeetings('march', controller.signal)
    await vi.waitFor(() => expect(probes).toBeGreaterThan(0))
    controller.abort()
    const settled = await Promise.race([
      search,
      new Promise((resolve) => setTimeout(() => resolve('still classifying'), 1_000))
    ])
    release()
    expect(settled).toEqual({ hits: [], total: 0 })
    expect(reads).toEqual([])
  })

  describe('an explicit open reports its download to History (openExplicitly)', () => {
    const openRead = (file: string, send: (event: RecallHydration) => void) =>
      openExplicitly(file, send, (options) => recallRead(file, options))

    it('a cloud-only meeting sends hydrating, then done, and opens', async () => {
      const path = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
      cloudOnly.add(path)
      const events: RecallHydration[] = []

      const opened = await openRead(basename(path), (event) => events.push(event))

      expect(opened.ok).toBe(true)
      expect(events).toEqual([
        { file: basename(path), state: 'hydrating' },
        { file: basename(path), state: 'done' }
      ])
    })

    it('a meeting already on this device opens without a download event', async () => {
      const local = basename(await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000)))
      const events: RecallHydration[] = []

      expect((await openRead(local, (event) => events.push(event))).ok).toBe(true)
      expect(events).toEqual([])
    })

    it('a download that fails sends failed, and the open answers the same retry message', async () => {
      const path = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
      cloudOnly.add(path)
      unreadablePaths.add(path)
      const events: RecallHydration[] = []

      const opened = await openRead(basename(path), (event) => events.push(event))

      expect(opened).toEqual({ ok: false, error: HYDRATION_FAILED_MSG })
      expect(events).toEqual([
        { file: basename(path), state: 'hydrating' },
        { file: basename(path), state: 'failed', error: HYDRATION_FAILED_MSG }
      ])
    })

    it('hydrates one file at a time: a second cloud-only open is refused, a local one still opens', async () => {
      const firstPath = await saveMeeting(testSettings, meeting('Cloud one', 1_700_100_000_000))
      const secondPath = await saveMeeting(testSettings, meeting('Cloud two', 1_700_200_000_000))
      const localPath = await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
      const [first, second] = [basename(firstPath), basename(secondPath)]
      cloudOnly.add(firstPath)
      cloudOnly.add(secondPath)
      let finishDownload!: () => void
      heldRead = { path: firstPath, until: new Promise((resolve) => (finishDownload = resolve)) }
      const events: RecallHydration[] = []
      const send = (event: RecallHydration): void => void events.push(event)

      const downloading = openRead(first, send)
      await vi.waitFor(() => expect(events).toEqual([{ file: first, state: 'hydrating' }]))
      reads.length = 0

      expect(await openRead(second, send)).toEqual({ ok: false, error: HYDRATION_BUSY_MSG })
      expect(await openExplicitly(second, send, (options) => meetingOpenTarget(folder, second, options))).toEqual({
        ok: false,
        error: HYDRATION_BUSY_MSG
      })
      expect((await openRead(basename(localPath), send)).ok).toBe(true)
      expect(reads).toEqual([localPath])

      finishDownload()
      expect((await downloading).ok).toBe(true)
      expect((await openRead(second, send)).ok).toBe(true)
      expect(events).toEqual([
        { file: first, state: 'hydrating' },
        { file: first, state: 'done' },
        { file: second, state: 'hydrating' },
        { file: second, state: 'done' }
      ])
    })

    it('a download past its deadline sends failed and keeps the slot until its read settles; list, search and local opens still answer', async () => {
      const firstPath = await saveMeeting(testSettings, meeting('Cloud one', 1_700_100_000_000))
      const secondPath = await saveMeeting(testSettings, meeting('Cloud two', 1_700_200_000_000))
      const localPath = await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
      const [first, second, local] = [basename(firstPath), basename(secondPath), basename(localPath)]
      cloudOnly.add(firstPath)
      cloudOnly.add(secondPath)
      let finishDownload!: () => void
      heldRead = { path: firstPath, until: new Promise((resolve) => (finishDownload = resolve)) }
      const events: RecallHydration[] = []
      let downloadStarted!: () => void
      const started = new Promise<void>((resolve) => (downloadStarted = resolve))
      const send = (event: RecallHydration): void => {
        events.push(event)
        if (event.state === 'hydrating') downloadStarted()
      }

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const downloading = openRead(first, send)
        await started
        await vi.advanceTimersByTimeAsync(HYDRATE_DEADLINE_MS)
        expect(await downloading).toEqual({ ok: false, error: HYDRATION_FAILED_MSG })
        expect(events).toEqual([
          { file: first, state: 'hydrating' },
          { file: first, state: 'failed', error: HYDRATION_FAILED_MSG }
        ])

        // The timed-out read still holds its content permit: a second download would hold the other one.
        reads.length = 0
        expect(await openRead(second, send)).toEqual({ ok: false, error: HYDRATION_BUSY_MSG })
        expect(await openExplicitly(second, send, (options) => meetingOpenTarget(folder, second, options))).toEqual({
          ok: false,
          error: HYDRATION_BUSY_MSG
        })
        const list = await listMeetings()
        expect(list.find((m) => m.file === first)?.notDownloaded).toBe(true)
        expect(list.find((m) => m.file === second)?.notDownloaded).toBe(true)
        expect(list.find((m) => m.file === local)?.title).toBe('Local sync')
        expect((await searchMeetings('march')).hits.map((m) => m.file)).toEqual([local])
        expect((await openRead(local, send)).ok).toBe(true)
        expect(reads).not.toContain(secondPath)
        expect(events).toHaveLength(2)
      } finally {
        finishDownload()
        vi.useRealTimers()
      }

      await vi.waitFor(async () => expect((await openRead(second, send)).ok).toBe(true))
      expect(events.slice(2)).toEqual([
        { file: second, state: 'hydrating' },
        { file: second, state: 'done' }
      ])
    })

    it('an open of a meeting already on this device never holds the download slot', async () => {
      const localPath = await saveMeeting(testSettings, meeting('Local sync', 1_700_000_000_000))
      const remotePath = await saveMeeting(testSettings, meeting('Cloud sync', 1_700_100_000_000))
      cloudOnly.add(remotePath)
      let finishLocalRead!: () => void
      heldRead = { path: localPath, until: new Promise((resolve) => (finishLocalRead = resolve)) }
      const events: RecallHydration[] = []
      const send = (event: RecallHydration): void => void events.push(event)

      const localOpen = openRead(basename(localPath), send)
      await vi.waitFor(() => expect(reads).toContain(localPath))

      expect((await openRead(basename(remotePath), send)).ok).toBe(true)
      finishLocalRead()
      expect((await localOpen).ok).toBe(true)
      expect(events).toEqual([
        { file: basename(remotePath), state: 'hydrating' },
        { file: basename(remotePath), state: 'done' }
      ])
    })
  })
})
