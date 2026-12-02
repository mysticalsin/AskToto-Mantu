import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import * as meetingSendConsent from '../meeting-send-consent'
import { registerMeetingSendConsentIpc } from './meeting-send-consent-ipc'

type Handler = (event: unknown, raw?: unknown) => Promise<unknown>

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'metis-consent-ipc-'))
  const consentFile = join(dir, 'meeting-send-consent.json')
  const meetingsFolder = join(dir, 'meetings')
  mkdirSync(meetingsFolder)
  meetingSendConsent.setMeetingSendConsentPathForTests(consentFile)
  const handlers = new Map<string, Handler>()
  const enqueueIngest = vi.fn(async () => {})
  const runIntelligenceIndex = vi.fn(async () => {})
  const flush = vi.spyOn(meetingSendConsent, 'flushConsentedImports')
  registerMeetingSendConsentIpc({
    ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) } as never,
    assertMainWindow: vi.fn(),
    consentFile: () => consentFile,
    meetingsFolder: () => meetingsFolder,
    enqueueIngest,
    runIntelligenceIndex,
    logError: vi.fn()
  })
  const write = handlers.get(IPC.meetingSendConsentWrite)
  if (!write) throw new Error('meetingSendConsentWrite was not registered')
  return {
    dir,
    meetingsFolder,
    enqueueIngest,
    runIntelligenceIndex,
    flush,
    write: (raw: unknown) => write({}, raw)
  }
}

let dir = ''

afterEach(() => {
  meetingSendConsent.setMeetingSendConsentPathForTests(null)
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('registerMeetingSendConsentIpc write', () => {
  it('refuses an invalid payload without enqueue or flush', async () => {
    const h = harness()
    dir = h.dir
    for (const raw of [
      undefined,
      {},
      { id: '', choice: 'agree' },
      { id: 'ok.md', choice: 'maybe' },
      { id: 'ok.md', choice: 'agree', extra: 1 }
    ]) {
      expect(await h.write(raw)).toEqual({ ok: false, ids: [] })
    }
    expect(h.enqueueIngest).not.toHaveBeenCalled()
    expect(h.flush).not.toHaveBeenCalled()
    expect(h.runIntelligenceIndex).not.toHaveBeenCalled()
  })

  it('does not enqueue a path-traversal agree id', async () => {
    const h = harness()
    dir = h.dir
    expect(await h.write({ id: '../x.md', choice: 'agree' })).toEqual({ ok: true, ids: ['../x.md'] })
    expect(await h.write({ id: 'a/b.md', choice: 'agree' })).toEqual({ ok: true, ids: ['a/b.md'] })
    expect(h.enqueueIngest).not.toHaveBeenCalled()
  })

  it('enqueues the meetings-folder path of an existing basename after takeConsentedIngestPaths', async () => {
    const h = harness()
    dir = h.dir
    const basename = 'notes.md'
    const full = join(h.meetingsFolder, basename)
    writeFileSync(full, '# notes\n')
    expect(await h.write({ id: basename, choice: 'agree' })).toEqual({ ok: true, ids: [basename] })
    expect(h.flush).toHaveBeenCalled()
    expect(h.enqueueIngest).toHaveBeenCalledTimes(1)
    expect(h.enqueueIngest).toHaveBeenCalledWith(full, { deferred: true })
  })
})
