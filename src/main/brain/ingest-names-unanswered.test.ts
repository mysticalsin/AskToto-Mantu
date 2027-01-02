import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import type { StreamHandlers, StreamHandle, StreamOptions } from '../llm/shared'
import type { StorageFs } from '../infra/storage/gateway'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { getSettings, setApiKey, setSettings } from '../store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { brainBackfillProgress, startBackfill } from './ingest'
import { brainDir, listEntities, loadMeetingExtraction, readIndex, slugify } from './store'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

/** The real disk, except that one record's content does not answer. */
const silentFor = (name: string): StorageFs => ({
  readdir: (path) => readdir(path),
  readFile: async (path) => {
    if (path.endsWith(name)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
    return readFile(path)
  },
  // the transcript is read with a size limit
  readFileBounded: async (path, maxBytes) => (await readFile(path)).subarray(0, maxBytes + 1),
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  lstat: async (path) => {
    const stats = await lstat(path)
    return { isSymbolicLink: stats.isSymbolicLink(), stats }
  }
})

const REPLY = JSON.stringify({ account: { name: 'Northwind', sector: 'other', confidence: 'EXTRACTED' } })

const idle = async (): Promise<void> => {
  await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 10_000 })
  await settleBrainWritesForTests()
}

describe('a meeting learned while the known names do not answer', () => {
  let userData = ''
  let meetingsFolder = ''
  let restoreSpeechReadPolicy = (): void => {}

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    userData = mkdtempSync(join(tmpdir(), 'metis-names-ud-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-names-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    setSettings({ meetingsFolder })
    setApiKey('anthropic', 'fake-test-key-not-real')
    createStreamMock.mockReset()
    createStreamMock.mockImplementation((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
      queueMicrotask(() => {
        opts.handlers.onDelta(REPLY)
        opts.handlers.onDone({})
      })
      return { abort: () => {} }
    })
  })

  afterEach(async () => {
    await idle()
    useStorageForTests()
    restoreSpeechReadPolicy()
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('keeps what the model answered and does not ask it again', async () => {
    writeFileSync(
      join(meetingsFolder, 'call.md'),
      '---\ntype: meeting-transcript\nmode: "sales"\ndate: 2026-02-01\n---\n\n**[10:00:00] You:** How is the renewal going?\n\n**[10:00:20] Them (Dana):** Northwind wants the proposal by Friday.',
      'utf8'
    )
    const people = join(brainDir(getSettings()), 'entities', 'person')
    mkdirSync(people, { recursive: true })
    writeFileSync(join(people, 'sam-sample.json'), JSON.stringify({ id: 'sam-sample', name: 'Sam Sample' }), 'utf8')

    useStorageForTests({ fs: silentFor('sam-sample.json') })
    await startBackfill()
    await idle()
    expect(readIndex(getSettings()).ingested['call.md']?.ok).toBe(false)
    expect(await loadMeetingExtraction(getSettings(), slugify('call.md'))).toMatchObject({
      account: { name: 'Northwind' }
    })
    expect(listEntities(getSettings(), 'account')).toEqual([])
    const asked = createStreamMock.mock.calls.length
    expect(asked).toBeGreaterThan(0)

    useStorageForTests()
    // the person asks to try again
    await startBackfill(undefined, { trigger: 'user' })
    await idle()
    expect(readIndex(getSettings()).ingested['call.md']?.ok).toBe(true)
    expect(listEntities(getSettings(), 'account')).toEqual(['northwind'])
    expect(createStreamMock).toHaveBeenCalledTimes(asked)
  })
})
