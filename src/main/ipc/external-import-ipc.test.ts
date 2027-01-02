import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { importTranscriptFolder } from '../features/import/external-history-importer'
import { EXTERNAL_IMPORT_IPC, registerExternalImportIpc } from './external-import-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

vi.mock('../features/import/external-history-importer', async (importOriginal) => {
  const real = await importOriginal<typeof import('../features/import/external-history-importer')>()
  return { ...real, importTranscriptFolder: vi.fn(real.importTranscriptFolder) }
})

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-import-ipc-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function setupIpc(overrides: Partial<Parameters<typeof registerExternalImportIpc>[0]> = {}) {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const authorizeSender = vi.fn(() => ({
    ownerKey: 'owner-1',
    sessionId: 'sess-1',
    contextRevision: 1
  })) as unknown as AuthorizeSender

  registerExternalImportIpc({
    ipcMain: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (event: unknown, payload?: unknown) => Promise<unknown>)
      }
    },
    authorizeSender,
    requireAuth: () => true,
    ...overrides
  })

  return { handlers, authorizeSender }
}

describe('registerExternalImportIpc', () => {
  it('registers all four import channels and refuses unauthorized senders', async () => {
    const { handlers } = setupIpc({
      authorizeSender: vi.fn(() => {
        throw new SenderRefusal('wrong-window', 'externalImport.scanSources')
      }) as unknown as AuthorizeSender
    })

    expect([...handlers.keys()].sort()).toEqual([
      EXTERNAL_IMPORT_IPC.runDictationArchive,
      EXTERNAL_IMPORT_IPC.runFolder,
      EXTERNAL_IMPORT_IPC.runZoom,
      EXTERNAL_IMPORT_IPC.scanSources
    ])

    await expect(handlers.get(EXTERNAL_IMPORT_IPC.scanSources)!({})).rejects.toThrow('IPC refused: wrong-window')
  })

  it('returns a friendly error when signed out instead of reading disk', async () => {
    const persistTranscripts = vi.fn()
    const { handlers } = setupIpc({
      authorizeSender: vi.fn(() => {
        throw new SenderRefusal('signed-out', 'externalImport.runFolder')
      }) as unknown as AuthorizeSender,
      persistTranscripts
    })

    const res = await handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({}, { path: '/tmp/unused' })
    expect(res).toMatchObject({ ok: false, imported: 0, skipped: 0 })
    expect(persistTranscripts).not.toHaveBeenCalled()
  })

  it('scans Zoom sources and runs deduped Zoom, folder, and dictation archive imports', async () => {
    const root = await makeTempDir()
    const zoomRoot = join(root, 'Zoom')
    const zoomMeeting = join(zoomRoot, '2026-05-01 09.00.00 Client Sync')
    await mkdir(zoomMeeting, { recursive: true })
    await writeFile(join(zoomMeeting, 'audio_only.m4a'), 'audio-bytes')
    await writeFile(join(zoomMeeting, 'audio_transcript.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello team.\n')

    const docsDir = join(root, 'Docs')
    await mkdir(docsDir, { recursive: true })
    await writeFile(join(docsDir, 'notes.md'), '# Sprint Review\nShipped Track D.\n')

    const archiveFile = join(root, 'flow.sqlite')
    await writeFile(archiveFile, 'sqlite-bytes')

    const seenHashes = new Set<string>()
    const { handlers } = setupIpc({
      defaultZoomDir: zoomRoot,
      defaultDictationArchivePaths: [archiveFile],
      pickDirectory: async () => docsDir,
      getExistingHashes: async () => seenHashes,
      persistZoomMeetings: async (items) => {
        for (const item of items) seenHashes.add(item.contentHash)
      },
      persistTranscripts: async (items) => {
        for (const item of items) seenHashes.add(item.contentHash)
      },
      persistDictations: async (items) => {
        for (const item of items) seenHashes.add(item.contentHash)
      },
      sqliteReader: async () => [{ formattedText: 'Prepare board deck by Friday.', timestamp: 1714554000 }]
    })

    const scan = await handlers.get(EXTERNAL_IMPORT_IPC.scanSources)!({})
    expect(scan).toEqual({
      ok: true,
      sources: {
        zoomDir: zoomRoot,
        zoomCount: 1,
        dictationArchivePath: archiveFile
      }
    })

    const zoomFirst = await handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: zoomRoot })
    expect(zoomFirst).toMatchObject({ ok: true, imported: 1, skipped: 0, scanned: 1 })
    const zoomSecond = await handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: zoomRoot })
    expect(zoomSecond).toMatchObject({ ok: true, imported: 0, skipped: 1, scanned: 1 })

    const folderRes = await handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({})
    expect(folderRes).toMatchObject({ ok: true, imported: 1, skipped: 0, scanned: 1 })

    const archiveRes = await handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({}, { path: archiveFile })
    expect(archiveRes).toMatchObject({ ok: true, imported: 1, skipped: 0, scanned: 1 })
  })

  it('makes no meeting of a recording with audio only, says so, and imports it once it has a transcript', async () => {
    const zoomRoot = await makeTempDir()
    const meeting = join(zoomRoot, '2026-05-02 10.00.00 Voice Only')
    await mkdir(meeting)
    await writeFile(join(meeting, 'audio_only.m4a'), 'audio-bytes')
    const seen = new Set<string>()
    const persistZoomMeetings = vi.fn(async (items: readonly { contentHash: string }[]) => {
      for (const item of items) seen.add(item.contentHash)
    })
    const { handlers } = setupIpc({
      defaultZoomDir: zoomRoot,
      getExistingHashes: async () => seen,
      persistZoomMeetings
    })
    const run = () => handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: zoomRoot })

    await expect(run()).resolves.toMatchObject({ ok: true, imported: 0, skipped: 0, untranscribed: 1 })
    expect(persistZoomMeetings).not.toHaveBeenCalled()

    await writeFile(join(meeting, 'audio_transcript.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello.\n')
    await expect(run()).resolves.toMatchObject({ ok: true, imported: 1, skipped: 0 })
  })

  it('says that a policy keeps the audio of a recording from being turned into text', async () => {
    const zoomRoot = await makeTempDir()
    const meeting = join(zoomRoot, '2026-05-02 10.00.00 Voice Only')
    await mkdir(meeting)
    await writeFile(join(meeting, 'audio_only.m4a'), 'audio-bytes')
    const { handlers } = setupIpc({ defaultZoomDir: zoomRoot, recordingImportBlocked: () => true })

    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: zoomRoot })).resolves.toMatchObject({
      untranscribed: 1,
      audioImportBlocked: true
    })
  })

  it('counts a row without text as empty, not as already imported', async () => {
    const archive = join(await makeTempDir(), 'rows.csv')
    await writeFile(archive, 'timestamp,text\n2026-03-05T09:00:00Z,Words.\n2026-03-05T09:01:00Z,\n')
    const { handlers } = setupIpc({ pickArchiveFile: async () => archive })

    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({})).resolves.toMatchObject({
      ok: true,
      imported: 1,
      skipped: 0,
      empty: 1
    })
  })

  it('names a broken archive in a plain sentence, without its folder or the words of the parser', async () => {
    const archive = join(await makeTempDir(), 'broken.json')
    await writeFile(archive, '{"entries": [{"text": "cut')
    const { handlers } = setupIpc({ pickArchiveFile: async () => archive })

    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({})).resolves.toMatchObject({
      ok: false,
      error: 'broken.json could not be read. It is not a complete JSON file.'
    })
  })

  it('rejects arbitrary renderer-supplied filesystem paths across all import handlers', async () => {
    const root = await makeTempDir()
    const zoomRoot = join(root, 'Zoom')
    const docsDir = join(root, 'Docs')
    const archiveFile = join(root, 'flow.sqlite')
    await mkdir(zoomRoot, { recursive: true })
    await mkdir(docsDir, { recursive: true })
    await writeFile(join(docsDir, 'notes.md'), '# Secret\nDo not import.\n')
    await writeFile(archiveFile, 'sqlite-bytes')

    const persistZoomMeetings = vi.fn()
    const persistTranscripts = vi.fn()
    const persistDictations = vi.fn()
    const sqliteReader = vi.fn(async () => [{ formattedText: 'secret', timestamp: 1714554000 }])
    const { handlers } = setupIpc({
      defaultZoomDir: zoomRoot,
      defaultDictationArchivePaths: [archiveFile],
      pickDirectory: async () => docsDir,
      persistZoomMeetings,
      persistTranscripts,
      persistDictations,
      sqliteReader
    })

    const expectedError = 'Choose a folder/archive through the system dialog.'
    const hostilePaths = ['/etc/passwd', '/Users/victim/secrets', join(zoomRoot, '..', 'Docs')]

    for (const hostile of hostilePaths) {
      await expect(handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: hostile })).resolves.toEqual({
        ok: false,
        imported: 0,
        skipped: 0,
        scanned: 0,
        error: expectedError
      })
      await expect(handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({}, { path: hostile })).resolves.toEqual({
        ok: false,
        imported: 0,
        skipped: 0,
        scanned: 0,
        error: expectedError
      })
      await expect(handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({}, { path: hostile })).resolves.toEqual({
        ok: false,
        imported: 0,
        skipped: 0,
        scanned: 0,
        error: expectedError
      })
    }

    // Even a valid directory is refused until returned by the system dialog.
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({}, { path: docsDir })).resolves.toEqual({
      ok: false,
      imported: 0,
      skipped: 0,
      scanned: 0,
      error: expectedError
    })
    // Paths containing NUL bytes are rejected by schema validation.
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: `${zoomRoot}\0` })).resolves.toMatchObject({
      ok: false,
      imported: 0,
      skipped: 0,
      scanned: 0
    })

    expect(persistZoomMeetings).not.toHaveBeenCalled()
    expect(persistTranscripts).not.toHaveBeenCalled()
    expect(persistDictations).not.toHaveBeenCalled()
    expect(sqliteReader).not.toHaveBeenCalled()
  })

  it('allows paths selected through the system dialog pickers on subsequent runs', async () => {
    const root = await makeTempDir()
    const pickedZoom = join(root, 'PickedZoom')
    const pickedArchive = join(root, 'picked-flow.sqlite')
    await mkdir(pickedZoom, { recursive: true })
    await writeFile(pickedArchive, 'sqlite-bytes')

    const { handlers } = setupIpc({
      defaultZoomDir: join(root, 'NonexistentZoom'),
      defaultDictationArchivePaths: [],
      pickDirectory: async () => pickedZoom,
      pickArchiveFile: async () => pickedArchive,
      sqliteReader: async () => [{ formattedText: 'Imported via dialog.', timestamp: 1714554000 }]
    })

    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({})).resolves.toMatchObject({ ok: true })
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runZoom)!({}, { path: pickedZoom })).resolves.toMatchObject({
      ok: true
    })
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({})).resolves.toMatchObject({
      ok: true,
      imported: 1
    })
    await expect(
      handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({}, { path: pickedArchive })
    ).resolves.toMatchObject({ ok: true, imported: 1 })
  })

  it('returns cancelled cleanly when user dismisses the folder picker', async () => {
    const { handlers } = setupIpc({
      pickDirectory: async () => null
    })
    const res = await handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({})
    expect(res).toEqual({ ok: true, cancelled: true, imported: 0, skipped: 0, scanned: 0 })
  })

  it('runs one import at a time, so the same files are never saved twice', async () => {
    const docsDir = await makeTempDir()
    await writeFile(join(docsDir, 'a.txt'), 'One.')
    let finish!: () => void
    const saving = new Promise<void>((done) => (finish = done))
    const persistTranscripts = vi.fn(async () => {
      await saving
      return { failed: 0 }
    })
    const { handlers } = setupIpc({ pickDirectory: async () => docsDir, persistTranscripts })
    const folder = handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!

    const first = folder({})
    await vi.waitFor(() => expect(persistTranscripts).toHaveBeenCalledTimes(1))
    for (const kind of ['runFolder', 'runZoom', 'runDictationArchive'] as const) {
      await expect(handlers.get(EXTERNAL_IMPORT_IPC[kind])!({})).resolves.toMatchObject({
        ok: false,
        error: 'An import is already running. Try again when it is done.'
      })
    }
    finish()
    await expect(first).resolves.toMatchObject({ ok: true, imported: 1 })
    await expect(folder({})).resolves.toMatchObject({ ok: true, imported: 1 })
  })

  it('counts what auto-delete would remove again apart from imported items', async () => {
    const docsDir = await makeTempDir()
    await writeFile(join(docsDir, 'a.txt'), 'One.')
    await writeFile(join(docsDir, 'b.txt'), 'Two.')
    const { handlers } = setupIpc({
      pickDirectory: async () => docsDir,
      persistTranscripts: async () => ({ failed: 0, expired: 1 })
    })
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({})).resolves.toMatchObject({
      ok: true,
      imported: 1,
      expired: 1
    })
  })

  it('names both what was left out and what could not be read when nothing else was there', async () => {
    const errors = ['Could not read /b.txt: offline']
    vi.mocked(importTranscriptFolder).mockResolvedValueOnce({ items: [{}] as never, skipped: 0, scanned: 2, errors })
    const { handlers } = setupIpc({
      pickDirectory: async () => '/picked',
      persistTranscripts: async () => ({ failed: 0, expired: 1 })
    })
    await expect(handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({})).resolves.toMatchObject({
      ok: true,
      imported: 0,
      expired: 1,
      errors
    })
  })

  it('counts items that could not be saved and empty files apart from imported ones', async () => {
    const docsDir = await makeTempDir()
    await writeFile(join(docsDir, 'a.txt'), 'One.')
    await writeFile(join(docsDir, 'b.txt'), 'Two.')
    await writeFile(join(docsDir, 'blank.txt'), ' ')
    let failed = 1
    const { handlers } = setupIpc({
      pickDirectory: async () => docsDir,
      persistTranscripts: async () => ({ failed })
    })
    const run = handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!

    await expect(run({})).resolves.toMatchObject({ ok: true, imported: 1, failed: 1, empty: 1, skipped: 0 })
    failed = 2
    await expect(run({})).resolves.toMatchObject({
      ok: false,
      imported: 0,
      failed: 2,
      error: 'Could not save 2 items. Try again.'
    })
  })
})
