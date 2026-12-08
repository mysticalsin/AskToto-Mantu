import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXTERNAL_IMPORT_IPC, registerExternalImportIpc } from './external-import-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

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

    const folderRes = await handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({}, { path: docsDir })
    expect(folderRes).toMatchObject({ ok: true, imported: 1, skipped: 0, scanned: 1 })

    const archiveRes = await handlers.get(EXTERNAL_IMPORT_IPC.runDictationArchive)!({}, { path: archiveFile })
    expect(archiveRes).toMatchObject({ ok: true, imported: 1, skipped: 0, scanned: 1 })
  })

  it('returns cancelled cleanly when user dismisses the folder picker', async () => {
    const { handlers } = setupIpc({
      pickDirectory: async () => null
    })
    const res = await handlers.get(EXTERNAL_IMPORT_IPC.runFolder)!({})
    expect(res).toEqual({ ok: true, cancelled: true, imported: 0, skipped: 0, scanned: 0 })
  })
})
