import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import * as brainStore from './store'
import {
  INTELLIGENCE_INDEX_STATE_FILE,
  catchUpIntelligenceIndexIfNeeded,
  intelligenceIndexStatus,
  lastIndexedAt,
  loadIntelligenceIndexState,
  resetIntelligenceIndexLockForTests,
  runIntelligenceIndex,
  setIntelligenceIndexWork,
  writeIntelligenceIndexState,
  zonedDateTimeToUtc
} from './intelligence-index'

vi.mock('electron')
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const folders: string[] = []

function savedState(lastSuccessAt: number) {
  const folder = mkdtempSync(join(tmpdir(), 'metis-index-state-'))
  folders.push(folder)
  const s = { ...DEFAULT_SETTINGS, meetingsFolder: folder, encryptTranscripts: false }
  const path = join(folder, '.brain', INTELLIGENCE_INDEX_STATE_FILE)
  mkdirSync(join(folder, '.brain'))
  writeFileSync(path, JSON.stringify({ lastSuccessAt }))
  return { s, path }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetIntelligenceIndexLockForTests()
  setIntelligenceIndexWork(null)
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('Intelligence state on a cloud-backed folder', () => {
  it('hydrates the saved timestamp asynchronously without a synchronous brain-store read', async () => {
    const at = zonedDateTimeToUtc(2026, 8, 31, 12)
    const { s } = savedState(at)
    const synchronousRead = vi.spyOn(brainStore, 'readJson').mockImplementation(() => {
      throw new Error('synchronous read on the main thread')
    })

    expect(lastIndexedAt(s)).toBeUndefined()
    expect(intelligenceIndexStatus(s).state).toBe('loading')
    expect((await loadIntelligenceIndexState(s))?.lastSuccessAt).toBe(at)
    expect(lastIndexedAt(s)).toBe(at)
    expect(intelligenceIndexStatus(s).state).toBe('ready')
    expect(synchronousRead).not.toHaveBeenCalled()
  })

  it('times out an unavailable read, leaves existing bytes untouched, then recovers the timestamp', async () => {
    const at = zonedDateTimeToUtc(2026, 8, 31, 12)
    const now = zonedDateTimeToUtc(2026, 8, 31, 13)
    const { s, path } = savedState(at)
    const original = readFileSync(path)
    const work = vi.fn(async () => ({ result: { ran: true, queued: 1 }, completion: Promise.resolve({ ok: true }) }))
    setIntelligenceIndexWork(work)
    let release!: (error: Error) => void
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<never>((_, reject) => { release = reject }))

    vi.useFakeTimers()
    const pending = catchUpIntelligenceIndexIfNeeded(now, s)
    await vi.advanceTimersByTimeAsync(5_000)
    const unavailable = await pending
    expect(unavailable).toMatchObject({ ran: false, queued: 0, error: expect.stringMatching(/unavailable/i) })
    expect(intelligenceIndexStatus(s).state).toBe('unavailable')
    expect(work).not.toHaveBeenCalled()
    expect(readFileSync(path)).toEqual(original)

    release(new Error('underlying read released'))
    await Promise.resolve()
    vi.useRealTimers()
    const recovered = await catchUpIntelligenceIndexIfNeeded(now, s)
    expect(recovered).toEqual({ ran: false, queued: 0, reason: 'current' })
    expect(lastIndexedAt(s)).toBe(at)
    expect(intelligenceIndexStatus(s).state).toBe('ready')
    expect(readFileSync(path)).toEqual(original)
  })

  it('does not start a second OS read while a timed-out read is still outstanding', async () => {
    const { s } = savedState(123)
    let release!: (error: Error) => void
    vi.mocked(readFile).mockClear()
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<never>((_, reject) => { release = reject }))

    vi.useFakeTimers()
    const first = loadIntelligenceIndexState(s)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toBeNull()
    expect(await loadIntelligenceIndexState(s)).toBeNull()
    expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1)

    release(new Error('underlying read released'))
    await Promise.resolve()
    vi.useRealTimers()
    expect((await loadIntelligenceIndexState(s))?.lastSuccessAt).toBe(123)
  })

  it('treats a missing meetings folder as unavailable, not a new empty index', async () => {
    const { s } = savedState(123)
    rmSync(s.meetingsFolder, { recursive: true, force: true })
    const work = vi.fn(async () => ({ result: { ran: true, queued: 1 }, completion: Promise.resolve({ ok: true }) }))
    setIntelligenceIndexWork(work)

    const result = await catchUpIntelligenceIndexIfNeeded(zonedDateTimeToUtc(2026, 8, 31, 13), s)
    expect(result).toMatchObject({ ran: false, queued: 0, error: expect.stringMatching(/unavailable/i) })
    expect(work).not.toHaveBeenCalled()
    expect(intelligenceIndexStatus(s).state).toBe('unavailable')
  })

  it('does not overwrite an invalid saved state with a new success timestamp', async () => {
    const { s, path } = savedState(123)
    writeFileSync(path, '{not-json')
    const original = readFileSync(path)
    const work = vi.fn(async () => ({ result: { ran: true, queued: 1 }, completion: Promise.resolve({ ok: true }) }))
    setIntelligenceIndexWork(work)

    const result = await catchUpIntelligenceIndexIfNeeded(zonedDateTimeToUtc(2026, 8, 31, 13), s)
    expect(result).toMatchObject({ ran: false, queued: 0, error: expect.stringMatching(/unavailable/i) })
    expect(work).not.toHaveBeenCalled()
    expect(readFileSync(path)).toEqual(original)
  })

  it('keeps a last-known timestamp visible but marks it stale when refresh fails', async () => {
    const at = zonedDateTimeToUtc(2026, 8, 31, 12)
    const { s, path } = savedState(at)
    const original = readFileSync(path)
    expect((await loadIntelligenceIndexState(s))?.lastSuccessAt).toBe(at)
    vi.mocked(readFile).mockRejectedValueOnce(new Error('synthetic cloud read failure'))

    expect(await loadIntelligenceIndexState(s)).toBeNull()
    expect(lastIndexedAt(s)).toBe(at)
    expect(intelligenceIndexStatus(s)).toMatchObject({ state: 'stale', lastError: expect.stringMatching(/unchanged/i) })
    expect(readFileSync(path)).toEqual(original)
  })

  it('keeps a prior timestamp stale when a later cloud read says ENOENT', async () => {
    const { s } = savedState(123)
    expect((await loadIntelligenceIndexState(s))?.lastSuccessAt).toBe(123)
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 'ENOENT' }))

    expect(await loadIntelligenceIndexState(s)).toBeNull()
    expect(lastIndexedAt(s)).toBe(123)
    expect(intelligenceIndexStatus(s).state).toBe('stale')
  })

  it('reads the existing encrypted state without changing its bytes', async () => {
    const at = zonedDateTimeToUtc(2026, 8, 31, 12)
    const { s, path } = savedState(0)
    const encrypted = { ...s, encryptTranscripts: true }
    await writeIntelligenceIndexState({ lastSuccessAt: at }, encrypted)
    const original = readFileSync(path)
    expect(original.subarray(0, 8).toString('utf8')).toBe('ATKENC2\n')

    expect((await loadIntelligenceIndexState(encrypted))?.lastSuccessAt).toBe(at)
    expect(readFileSync(path)).toEqual(original)
  })

  it('preserves a newer synced timestamp when a running pass later fails', async () => {
    const { s, path } = savedState(123)
    let finish!: (outcome: { ok: boolean; error?: string }) => void
    const completion = new Promise<{ ok: boolean; error?: string }>((resolve) => { finish = resolve })
    setIntelligenceIndexWork(async () => ({ result: { ran: true, queued: 1 }, completion }))
    await runIntelligenceIndex('click', s)

    writeFileSync(path, JSON.stringify({ lastSuccessAt: 456 }))
    finish({ ok: false, error: 'Retry Update Intelligence.' })
    await vi.waitFor(() => expect(intelligenceIndexStatus(s).running).toBe(false))
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ lastSuccessAt: 456 })
  })

  it('does not publish a completion over state that became unreadable during the run', async () => {
    const { s, path } = savedState(123)
    let finish!: (outcome: { ok: boolean }) => void
    const completion = new Promise<{ ok: boolean }>((resolve) => { finish = resolve })
    setIntelligenceIndexWork(async () => ({ result: { ran: true, queued: 1 }, completion }))
    await runIntelligenceIndex('click', s)

    writeFileSync(path, '{unreadable-state')
    const original = readFileSync(path)
    finish({ ok: true })
    await vi.waitFor(() => expect(intelligenceIndexStatus(s).running).toBe(false))
    expect(readFileSync(path)).toEqual(original)
    expect(intelligenceIndexStatus(s).state).toBe('stale')
  })
})
