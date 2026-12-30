import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  importDictationArchive,
  importTranscriptFolder,
  parseDictationSqliteArchive,
  scanZoomRecordings
} from './external-history-importer'
import { sweepDictationDatabaseCopies } from './read-dictation-database'

/** Names a listing shows as plain files although they cannot be read, as a cloud-only file does while offline. */
const unreadable = vi.hoisted(() => new Set<string>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readdir = async (...args: Parameters<typeof actual.readdir>): Promise<unknown> => {
    const entries = (await actual.readdir(...args)) as unknown as {
      name: string
      isFile(): boolean
      isDirectory(): boolean
    }[]
    return entries.map((entry) =>
      unreadable.has(entry.name) ? { name: entry.name, isFile: () => true, isDirectory: () => false } : entry
    )
  }
  return { ...actual, readdir }
})

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-import-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('scanZoomRecordings', () => {
  it('discovers Zoom local recording folders, parses VTT/chat, and deduplicates on re-import', async () => {
    const root = await makeTempDir()
    const meetingDir = join(root, '2026-04-12 14.30.00 Weekly Architecture Review')
    await mkdir(meetingDir, { recursive: true })
    await writeFile(join(meetingDir, 'audio_only.m4a'), Buffer.from('fake-m4a-bytes'))
    await writeFile(join(meetingDir, 'meeting_saved_chat.txt'), '14:31:02 From Alice : Let us ship Track D.\n')
    await writeFile(
      join(meetingDir, 'audio_transcript.vtt'),
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v Alice Martin>Welcome everyone.</v>\n\n2\n00:00:04.500 --> 00:00:07.000\n<v Bob Leroy>Thanks Alice.</v>\n'
    )

    const first = await scanZoomRecordings(root)
    expect(first.errors).toEqual([])
    expect(first.scanned).toBe(1)
    expect(first.skipped).toBe(0)
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toMatchObject({
      title: 'Weekly Architecture Review',
      recordedAt: '2026-04-12T14:30:00Z',
      source: 'zoom-local',
      transcriptText: 'Alice Martin: Welcome everyone.\nBob Leroy: Thanks Alice.',
      chatText: '14:31:02 From Alice : Let us ship Track D.'
    })

    // Re-importing with existing hashes skips the duplicate cleanly.
    const existing = new Set(first.items.map((item) => item.contentHash))
    const second = await scanZoomRecordings(root, { existingHashes: existing })
    expect(second.scanned).toBe(1)
    expect(second.skipped).toBe(1)
    expect(second.items).toEqual([])
  })

  it('leaves a recording whose transcript gives no answer for the next import, and says so', async () => {
    const root = await makeTempDir()
    const meetingDir = join(root, '2026-04-12 14.30.00 Weekly Architecture Review')
    // A folder where the transcript belongs: listed as a file by the stand-in below, and every read of it fails.
    await mkdir(join(meetingDir, 'late.vtt'), { recursive: true })
    await writeFile(join(meetingDir, 'audio_only.m4a'), Buffer.from('fake-m4a-bytes'))
    unreadable.add('late.vtt')

    const first = await scanZoomRecordings(root)
    expect(first).toMatchObject({ items: [], scanned: 1, skipped: 0 })
    expect(first.errors).toEqual([expect.stringContaining('Could not read ')])

    unreadable.clear()
    await rm(join(meetingDir, 'late.vtt'), { recursive: true })
    await writeFile(
      join(meetingDir, 'late.vtt'),
      'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Alice Martin>Welcome.</v>\n'
    )
    const second = await scanZoomRecordings(root)
    expect(second.errors).toEqual([])
    expect(second.items).toMatchObject([{ transcriptText: 'Alice Martin: Welcome.' }])
  })

  it('names a recording without a usable topic by a word and its date', async () => {
    const root = await makeTempDir()
    for (const folder of ['2026-04-12 14.30.00', '2026-04-13 09.00.00 1-1']) {
      await mkdir(join(root, folder), { recursive: true })
      await writeFile(join(root, folder, 'meeting_saved_chat.txt'), `Talk of ${folder}`)
    }
    const { items } = await scanZoomRecordings(root)
    expect(items.map((item) => item.title)).toEqual(['Zoom Recording 2026-04-12', 'Zoom Recording 1-1'])
  })
})

describe('importTranscriptFolder', () => {
  it('imports .md, .txt, .vtt, and .srt files cleanly and skips duplicates', async () => {
    const dir = await makeTempDir()
    await writeFile(
      join(dir, 'kickoff.md'),
      '---\ntitle: Ignored FM\n---\n# Q3 Kickoff\nAction item: finalize scope.\n'
    )
    await writeFile(join(dir, 'standup.txt'), 'Daily standup notes from Tuesday.\n')
    await writeFile(join(dir, 'call.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n<v Claire>Status is green.</v>\n')
    await writeFile(
      join(dir, 'clip.srt'),
      '1\n00:00:00,000 --> 00:00:02,500\nFirst subtitle line.\n\n2\n00:00:03,000 --> 00:00:05,000\nSecond subtitle line.\n'
    )
    await writeFile(join(dir, 'ignored.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const res = await importTranscriptFolder(dir)
    expect(res.errors).toEqual([])
    expect(res.scanned).toBe(4)
    expect(res.skipped).toBe(0)
    expect(res.items).toHaveLength(4)

    const byFormat = Object.fromEntries(res.items.map((item) => [item.format, item]))
    expect(byFormat.md.title).toBe('Q3 Kickoff')
    expect(byFormat.md.text).toContain('Action item: finalize scope.')
    expect(byFormat.md.text).not.toContain('Ignored FM')
    expect(byFormat.txt.title).toBe('standup')
    expect(byFormat.vtt.text).toBe('Claire: Status is green.')
    expect(byFormat.srt.text).toBe('First subtitle line.\nSecond subtitle line.')

    const rerun = await importTranscriptFolder(dir, {
      existingHashes: new Set(res.items.map((item) => item.contentHash))
    })
    expect(rerun.items).toEqual([])
    expect(rerun.skipped).toBe(4)
  })

  it('keeps the date of a file that is called only by it, since History drops a title without letters', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, '2026-05-01.txt'), 'We met.')
    await writeFile(join(dir, 'short.md'), '# Q3\nWe met again.')
    const { items } = await importTranscriptFolder(dir)
    expect(items.map((item) => item.title)).toEqual(['Imported Transcript 2026 05 01', 'Imported Transcript Q3'])
  })
})

describe('parseDictationSqliteArchive & importDictationArchive', () => {
  it('normalizes external dictation database (flow.sqlite) rows and deduplicates existing entries', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'flow.sqlite')
    await writeFile(dbPath, 'placeholder-sqlite')

    const rows = [
      {
        formattedText: 'Send the Q4 forecast before 5 PM.',
        asrText: 'send the q four forecast before five pm',
        timestamp: 1712932200,
        app: 'Slack',
        language: 'en',
        durationMs: 2450
      },
      // Duplicate row inside same archive
      {
        formattedText: 'Send the Q4 forecast before 5 PM.',
        timestamp: 1712932200
      },
      // Empty row should be skipped
      { formattedText: '   ', timestamp: 1712932210 }
    ]

    const first = await importDictationArchive(dbPath, async () => rows)
    expect(first.errors).toEqual([])
    expect(first.scanned).toBe(3)
    expect(first.items).toHaveLength(1)
    expect(first).toMatchObject({ skipped: 1, empty: 1 })
    expect(first.items[0]).toMatchObject({
      text: 'Send the Q4 forecast before 5 PM.',
      rawText: 'send the q four forecast before five pm',
      appName: 'Slack',
      language: 'en',
      durationMs: 2450,
      source: 'external-dictation-archive'
    })

    const existingHashes = new Set(first.items.map((item) => item.contentHash))
    const directRepeat = parseDictationSqliteArchive(rows, { existingHashes })
    expect(directRepeat.items).toEqual([])
    expect(directRepeat).toMatchObject({ skipped: 2, empty: 1 })
  })

  it('imports JSON and CSV external dictation archives cleanly', async () => {
    const dir = await makeTempDir()
    const jsonPath = join(dir, 'dictations.json')
    await writeFile(
      jsonPath,
      JSON.stringify({
        entries: [{ text: 'Follow up with Marc on Monday.', created_at: '2026-04-10T09:00:00Z', app_name: 'Mail' }]
      })
    )
    const csvPath = join(dir, 'dictations.csv')
    await writeFile(
      csvPath,
      'created_at,text,app_name\n2026-04-11T10:00:00Z,"Reviewed budget, approved phase 2.",Notes\n'
    )

    const jsonRes = await importDictationArchive(jsonPath)
    expect(jsonRes.errors).toEqual([])
    expect(jsonRes.items).toHaveLength(1)
    expect(jsonRes.items[0].text).toBe('Follow up with Marc on Monday.')

    const csvRes = await importDictationArchive(csvPath)
    expect(csvRes.errors).toEqual([])
    expect(csvRes.items).toHaveLength(1)
    expect(csvRes.items[0].text).toBe('Reviewed budget, approved phase 2.')
    expect(csvRes.items[0].appName).toBe('Notes')
  })
})

describe('the time of a dictation row', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const read = (timestamp: unknown) => parseDictationSqliteArchive([{ text: 'Words.', timestamp }]).items[0]!

  it.each(['0', 0, '20261105'])('takes %j for no time, and still knows the row as it was hashed before', (value) => {
    const entry = read(value)
    expect(entry.createdAt).toBeUndefined()
    const seconds = new Date(Number(value) * 1000).toISOString()
    expect(entry.contentHash).toBe(
      createHash('sha256').update(`external-dictation-archive\0${seconds}\0Words.\0`).digest('hex')
    )
  })

  it('keeps a date without a time of day on that day, west of Greenwich too', () => {
    vi.stubEnv('TZ', 'America/Toronto')
    expect(read('2026-11-05').createdAt).toBe('2026-11-05T05:00:00.000Z')
  })
})

describe('a database copy left behind by a quit', () => {
  it('is removed at the next start, and nothing else is', async () => {
    const dir = await makeTempDir()
    const hourAgo = new Date(Date.now() - 3_600_000)
    for (const name of ['metis-dictation-db-old', 'metis-dictation-db-now', 'someone-else']) {
      await mkdir(join(dir, name))
      await writeFile(join(dir, name, 'archive.sqlite'), 'rows')
      if (name !== 'metis-dictation-db-now') await utimes(join(dir, name), hourAgo, hourAgo)
    }

    await sweepDictationDatabaseCopies(dir)

    expect((await readdir(dir)).sort()).toEqual(['metis-dictation-db-now', 'someone-else'])
  })
})
