import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { meetingDurationMinutes } from '@shared/meeting-duration'
import { SUMMARY_ONLY_IMPORT_REFUSAL } from '../../import-retention-policy'
import { importTranscriptFolder, scanZoomRecordings, type ImportedZoomMeeting } from './external-history-importer'
import { saveImportedTranscripts, saveImportedZoomMeetings, type ImportedMeetingDeps } from './save-imported-meetings'

const tempDirs: string[] = []

async function makeFolder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-imported-meetings-'))
  tempDirs.push(dir)
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function setup(overrides: Partial<ImportedMeetingDeps> = {}) {
  const saved: SaveMeeting[] = []
  const hashes = new Set<string>()
  const events: string[] = []
  const deps: ImportedMeetingDeps = {
    getSettings: () => ({}) as Settings,
    saveMeeting: async (_settings, meeting) => {
      saved.push(meeting)
      events.push(`saved ${meeting.title}`)
      return `/meetings/${saved.length}.md`
    },
    enqueueIngest: vi.fn(async () => undefined),
    rememberHashes: async (added) => {
      events.push('remembered')
      for (const hash of added) hashes.add(hash)
    },
    signedIn: () => true,
    accountMark: () => '',
    erased: () => false,
    logWarn: vi.fn(),
    ...overrides
  }
  return { deps, saved, hashes, events }
}

const vtt = (body: string): string => `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n${body}\n`

describe('saveImportedTranscripts', () => {
  it('saves a vtt as a meeting with its speakers, dated by the file, and hands it to ingest', async () => {
    const dir = await makeFolder({ 'talk.vtt': vtt('<v Quentin Vale>Status is green.</v>') })
    const { items } = await importTranscriptFolder(dir)
    const { deps, saved } = setup()

    await expect(saveImportedTranscripts(deps, items)).resolves.toEqual({ failed: 0 })

    const startedAt = Date.parse(items[0]!.createdAt)
    expect(saved).toEqual([
      {
        title: 'talk',
        mode: 'general',
        startedAt,
        lines: [{ speaker: 'unknown', name: 'Quentin Vale', text: 'Status is green.', t: startedAt }],
        recap: ''
      }
    ])
    expect(deps.enqueueIngest).toHaveBeenCalledWith('/meetings/1.md', expect.any(Function))
  })

  it('names nobody for plain text or for a label before a colon', async () => {
    const dir = await makeFolder({ 'notes.txt': 'We agreed on the scope.\nDecision: ship on Friday\nat 10: review\n' })
    const { items } = await importTranscriptFolder(dir)
    const { deps, saved } = setup()

    await saveImportedTranscripts(deps, items)

    expect(saved[0]!.lines.map((line) => [line.name, line.text])).toEqual([
      [undefined, 'We agreed on the scope.'],
      [undefined, 'Decision: ship on Friday'],
      [undefined, 'at 10: review']
    ])
  })

  it('keeps two items that carry the same title and time', async () => {
    const dir = await makeFolder({ 'a.txt': 'First words.' })
    const { items } = await importTranscriptFolder(dir)
    const twin = { ...items[0]!, text: 'Other words.', contentHash: 'other' }
    const { deps, saved, hashes } = setup()

    await saveImportedTranscripts(deps, [items[0]!, twin])

    expect(saved.map((meeting) => meeting.title)).toEqual([items[0]!.title, items[0]!.title])
    expect(hashes.size).toBe(2)
  })

  it('goes on past an item that cannot be saved, and remembers each hash only after its save', async () => {
    const dir = await makeFolder({ 'a.txt': 'One.', 'b.txt': 'Two.', 'c.txt': 'Three.' })
    const { items } = await importTranscriptFolder(dir)
    const base = setup()
    const deps: ImportedMeetingDeps = {
      ...base.deps,
      saveMeeting: async (settings, meeting, beforeReplace) => {
        if (meeting.lines[0]?.text === 'Two.') throw new Error('disk full')
        return base.deps.saveMeeting(settings, meeting, beforeReplace)
      }
    }

    await expect(saveImportedTranscripts(deps, items)).resolves.toEqual({ failed: 1 })

    expect(base.events).toEqual([
      'saved Imported Transcript a',
      'remembered',
      'saved Imported Transcript c',
      'remembered'
    ])
    expect(base.hashes).toEqual(new Set([items[0]!.contentHash, items[2]!.contentHash]))
  })

  it('leaves out what auto-delete would remove again, counts it, and does not remember it as imported', async () => {
    const dir = await makeFolder({ 'old call.txt': 'Old.', 'new call.txt': 'New.' })
    const { items } = await importTranscriptFolder(dir)
    const { deps, saved, hashes } = setup({ getSettings: () => ({ transcriptRetentionDays: 90 }) as Settings })
    const aged = items.map((item) =>
      item.title === 'old call' ? { ...item, createdAt: new Date(Date.now() - 91 * 86_400_000).toISOString() } : item
    )

    await expect(saveImportedTranscripts(deps, aged)).resolves.toEqual({ failed: 0, expired: 1 })
    expect(saved.map((meeting) => meeting.title)).toEqual(['new call'])
    expect(hashes.size).toBe(1)
  })

  it('does not report a saved meeting as failed when indexing it fails', async () => {
    const dir = await makeFolder({ 'a.txt': 'One.' })
    const { items } = await importTranscriptFolder(dir)
    const { deps } = setup({ enqueueIngest: async () => Promise.reject(new Error('index busy')) })

    await expect(saveImportedTranscripts(deps, items)).resolves.toEqual({ failed: 0 })
    await vi.waitFor(() =>
      expect(deps.logWarn).toHaveBeenCalledWith('[history-import] saved, but not yet indexed', 'index busy')
    )
  })

  it('skips on a second import what the first one saved, and counts empty files apart', async () => {
    const dir = await makeFolder({ 'a.txt': 'One.', 'blank.txt': '\n' })
    const { deps, hashes } = setup()
    const first = await importTranscriptFolder(dir, { existingHashes: hashes })
    await saveImportedTranscripts(deps, first.items)

    const second = await importTranscriptFolder(dir, { existingHashes: hashes })

    expect(first).toMatchObject({ skipped: 0, empty: 1, scanned: 2 })
    expect(second).toMatchObject({ items: [], skipped: 1, empty: 1, scanned: 2 })
  })

  it('writes nothing once signed out, or under a summary-only policy', async () => {
    const dir = await makeFolder({ 'a.txt': 'One.' })
    const { items } = await importTranscriptFolder(dir)
    const signedOut = setup({ signedIn: () => false })
    const summaryOnly = setup({
      getSettings: () => ({ enterpriseLive: { managed: true, summaryOnly: true } }) as unknown as Settings
    })

    await expect(saveImportedTranscripts(signedOut.deps, items)).resolves.toEqual({ failed: 1 })
    await expect(saveImportedTranscripts(summaryOnly.deps, items)).resolves.toEqual({
      failed: 1,
      error: SUMMARY_ONLY_IMPORT_REFUSAL
    })
    expect([...signedOut.saved, ...summaryOnly.saved]).toEqual([])
    expect(signedOut.hashes.size + summaryOnly.hashes.size).toBe(0)
  })
})

describe('the times of an imported subtitle file', () => {
  const offsets = (meeting: SaveMeeting): number[] => meeting.lines.map((line) => line.t - meeting.startedAt)

  it('keeps each cue time after the file date, so the duration follows the cues', async () => {
    const dir = await makeFolder({
      'a.vtt': 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nOpening.\n\n00:12:05.000 --> 00:12:09.000\nClosing.\n',
      'b.srt': '1\n00:00:01,000 --> 00:00:04,000\nHello.\n\n2\n00:45:10,000 --> 00:45:12,000\nGoodbye.\n'
    })
    const { items } = await importTranscriptFolder(dir)
    const { deps, saved } = setup()

    await saveImportedTranscripts(deps, items)

    expect(saved.map(offsets)).toEqual([
      [1_000, 725_000],
      [1_000, 2_710_000]
    ])
    expect(saved.map(meetingDurationMinutes)).toEqual([12, 45])
  })

  it('reads one-digit hours, and takes no cue name, note or style block for speech', async () => {
    const dir = await makeFolder({
      'a.vtt': [
        'WEBVTT',
        '',
        'STYLE',
        '::cue {',
        '  color: yellow;',
        '}',
        '',
        'NOTE',
        'Written by the recorder.',
        '',
        'intro',
        '0:00:02.000 --> 0:00:04.000',
        'Opening.',
        '',
        '7f3a/2-0',
        '1:02:03.500 --> 1:02:05.000',
        'Closing.',
        ''
      ].join('\n')
    })
    const { items } = await importTranscriptFolder(dir)
    const { deps, saved } = setup()

    await saveImportedTranscripts(deps, items)

    expect(saved[0]!.lines.map((line) => line.text)).toEqual(['Opening.', 'Closing.'])
    expect(offsets(saved[0]!)).toEqual([2_000, 3_723_500])
  })

  it('keeps the cue times of a Zoom transcript', async () => {
    const root = await makeFolder({})
    const folder = join(root, '2026-04-12 14.30.00 Weekly Review')
    await mkdir(folder)
    await writeFile(join(folder, 'audio_transcript.vtt'), 'WEBVTT\n\n00:03:00.000 --> 00:03:04.000\nHello team.\n')
    const { items } = await scanZoomRecordings(root)
    const { deps, saved } = setup()

    await saveImportedZoomMeetings(deps, items)

    expect(offsets(saved[0]!)).toEqual([180_000])
  })
})

describe('saveImportedZoomMeetings', () => {
  it('saves a Zoom recording as a meeting at the local time its folder names', async () => {
    const item: ImportedZoomMeeting = {
      id: 'zoom-1',
      contentHash: 'hash-1',
      title: 'Acme Sync',
      recordedAt: '2026-05-01T09:00:00Z',
      folderPath: '/unused',
      audioPath: null,
      chatPath: null,
      transcriptPath: null,
      transcriptText: 'Quentin Vale: Hello team.',
      chatText: '',
      source: 'zoom-local'
    }
    const { deps, saved, hashes } = setup()

    await saveImportedZoomMeetings(deps, [item])

    const startedAt = new Date(2026, 4, 1, 9, 0, 0).getTime()
    expect(saved[0]).toMatchObject({
      title: 'Acme Sync',
      startedAt,
      lines: [{ speaker: 'unknown', name: 'Quentin Vale', text: 'Hello team.', t: startedAt }]
    })
    expect(hashes).toEqual(new Set(['hash-1']))
  })
})
