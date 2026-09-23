import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { getSettings, setSettings, setApiKey } from '../store'
import { canConsolidateToday, recordConsolidationPass, runConsolidationIfDue, resetConsolidationLockForTests } from './consolidate'
import { brainBackfillProgress, whenIndexWritesSettle } from './ingest'
import * as brainStore from './store'

vi.mock('electron')
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

// Same fake as ingest-progress.test.ts: every completion resolves instantly with a minimal valid
// extraction — only startBackfill's synchronous QUEUEING is under test here, not extraction content.
vi.mock('../llm', () => ({
  createStream: vi.fn((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    queueMicrotask(() => {
      opts.handlers.onDelta('{"title24":"Synthetic fixture"}')
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  })
}))

let userData: string
let meetingsFolder: string

beforeEach(() => {
  // No consolidation job from a previous case may survive into a fresh profile.
  expect(brainBackfillProgress().running).toBe(false)
  resetConsolidationLockForTests()
  userData = mkdtempSync(join(tmpdir(), 'asktoto-consolidate-test-'))
  meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-consolidate-meetings-'))
  // Defense in depth: a missing settings file must resolve inside this fixture, never real OneDrive.
  vi.stubEnv('ASKTOTO_USERDATA', userData)
  ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
    if (name === 'userData') return userData
    return join(userData, name)
  })
  // See ingest-progress.test.ts's identical sweep: keeps anthropic the ONLY eligible candidate
  // regardless of what real provider env vars this machine happens to export.
  for (const name of Object.keys(process.env)) {
    if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
  }
  setSettings({ meetingsFolder, encryptTranscripts: false })
})

afterEach(async () => {
  vi.useRealTimers()
  // Dispatch/budget persistence returns before extraction, merge, lint, and publication. The current
  // index-lock tail alone cannot observe writes those still-active jobs have not enqueued yet.
  await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 10_000 })
  await whenIndexWritesSettle()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('consolidation state on a cloud-backed meetings folder', () => {
  it('MQA-397 returns without freezing the event loop when a saved budget read stalls, without scanning or overwriting it', async () => {
    const s = getSettings()
    await recordConsolidationPass(s)
    const path = join(meetingsFolder, '.brain', 'consolidate-state.json')
    const original = readFileSync(path)
    writeFileSync(join(meetingsFolder, 'meeting-1.md'), '---\ndate: 2026-01-01\n---\nhello', 'utf8')
    setApiKey('anthropic', 'fake-test-key-not-real')
    const synchronousRead = vi.spyOn(brainStore, 'readJson').mockImplementation(() => {
      throw new Error('main-thread consolidation read')
    })
    let release!: (error: Error) => void
    vi.mocked(readFile).mockClear()
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<never>((_, reject) => { release = reject }))

    vi.useFakeTimers()
    try {
      const pending = runConsolidationIfDue(s).then(value => ({ value }), error => ({ error }))
      let eventLoopTicked = false
      setTimeout(() => { eventLoopTicked = true }, 10)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await pending).toEqual({ value: { ran: false, queued: 0, reason: 'state-unavailable' } })
      expect(eventLoopTicked).toBe(true)
      expect(synchronousRead).not.toHaveBeenCalled()
      expect(brainBackfillProgress().running).toBe(false)
      expect(readFileSync(path)).toEqual(original)
      expect(await canConsolidateToday(s)).toBe(false)
      expect(vi.mocked(readFile)).toHaveBeenCalledTimes(1)
    } finally {
      release?.(new Error('synthetic cloud read released'))
      vi.useRealTimers()
    }
  })

  it('does not reset or overwrite a saved budget whose bytes are invalid', async () => {
    const s = getSettings()
    await recordConsolidationPass(s)
    const path = join(meetingsFolder, '.brain', 'consolidate-state.json')
    writeFileSync(path, '{invalid-state')
    const original = readFileSync(path)

    expect(await canConsolidateToday(s)).toBe(false)
    expect(await runConsolidationIfDue(s)).toEqual({ ran: false, queued: 0, reason: 'state-unavailable' })
    await expect(recordConsolidationPass(s)).rejects.toThrow()
    expect(readFileSync(path)).toEqual(original)
  })

  it('does not treat an offline meetings folder as a fresh budget or recreate it', async () => {
    const s = getSettings()
    rmSync(meetingsFolder, { recursive: true, force: true })

    expect(await canConsolidateToday(s)).toBe(false)
    expect(await runConsolidationIfDue(s)).toEqual({ ran: false, queued: 0, reason: 'state-unavailable' })
    await expect(recordConsolidationPass(s)).rejects.toThrow(/unavailable/)
    expect(brainBackfillProgress().running).toBe(false)
  })

  it('does not replace a budget that becomes unreadable between the first read and the write', async () => {
    const s = getSettings()
    await recordConsolidationPass(s)
    const path = join(meetingsFolder, '.brain', 'consolidate-state.json')
    const original = readFileSync(path)
    vi.mocked(readFile).mockResolvedValueOnce(original)
    vi.mocked(readFile).mockRejectedValueOnce(new Error('synthetic cloud read failure'))

    await expect(recordConsolidationPass(s)).rejects.toThrow(/unavailable/)
    expect(readFileSync(path)).toEqual(original)
  })

  it('keeps the same encrypted state format while enforcing the daily pass cap', async () => {
    setSettings({ encryptTranscripts: true, brainConsolidation: { enabled: true, maxPassesPerDay: 1, preferLocal: true } })
    const s = getSettings()
    await recordConsolidationPass(s)
    const path = join(meetingsFolder, '.brain', 'consolidate-state.json')

    expect(readFileSync(path).subarray(0, 8).toString('utf8')).toBe('ATKENC2\n')
    expect(await canConsolidateToday(s)).toBe(false)
    expect(await runConsolidationIfDue(s)).toEqual({ ran: false, queued: 0, reason: 'budget-spent' })
  })
})

describe('canConsolidateToday', () => {
  it('true by default (enabled, 0 of maxPassesPerDay spent)', async () => {
    expect(await canConsolidateToday(getSettings())).toBe(true)
  })

  it('false the instant brainConsolidation.enabled is off, even with a fresh budget', async () => {
    setSettings({ brainConsolidation: { enabled: false, maxPassesPerDay: 2, preferLocal: true } })
    expect(await canConsolidateToday(getSettings())).toBe(false)
  })

  it('false once today\u2019s recorded passes reach maxPassesPerDay', async () => {
    setSettings({ brainConsolidation: { enabled: true, maxPassesPerDay: 2, preferLocal: true } })
    const s = getSettings()
    expect(await canConsolidateToday(s)).toBe(true)
    await recordConsolidationPass(s)
    expect(await canConsolidateToday(s)).toBe(true) // 1 of 2 spent
    await recordConsolidationPass(s)
    expect(await canConsolidateToday(s)).toBe(false) // 2 of 2 spent
  })

  it('a lower maxPassesPerDay (1) is spent after a single pass', async () => {
    setSettings({ brainConsolidation: { enabled: true, maxPassesPerDay: 1, preferLocal: true } })
    const s = getSettings()
    await recordConsolidationPass(s)
    expect(await canConsolidateToday(s)).toBe(false)
  })

  it('the budget resets on a new calendar day', async () => {
    setSettings({ brainConsolidation: { enabled: true, maxPassesPerDay: 1, preferLocal: true } })
    const s = getSettings()
    const yesterday = Date.now() - 25 * 60 * 60 * 1000
    await recordConsolidationPass(s, yesterday)
    expect(await canConsolidateToday(s, yesterday)).toBe(false) // spent yesterday
    expect(await canConsolidateToday(s)).toBe(true) // today's counter is fresh
  })
})

describe('recordConsolidationPass', () => {
  it('increments the durable per-day counter across separate reads (survives a fresh settings read)', async () => {
    const s = getSettings()
    const first = await recordConsolidationPass(s)
    expect(first.passes).toBe(1)
    const second = await recordConsolidationPass(getSettings())
    expect(second.passes).toBe(2)
  })

  it('two consolidate.ts instances agree on the same day key (no drift from the caller\u2019s own now())', async () => {
    const s = getSettings()
    const fixedNow = new Date('2026-03-15T10:00:00Z').getTime()
    const r = await recordConsolidationPass(s, fixedNow)
    expect(r.date).toBe('2026-03-15')
  })
})

describe('runConsolidationIfDue', () => {
  it('reports disabled and never scans when brainConsolidation.enabled is false', async () => {
    setSettings({ brainConsolidation: { enabled: false, maxPassesPerDay: 2, preferLocal: true } })
    writeFileSync(join(meetingsFolder, 'meeting-1.md'), '---\ndate: 2026-01-01\n---\nhello', 'utf8')
    const r = await runConsolidationIfDue(getSettings())
    expect(r).toEqual({ ran: false, queued: 0, reason: 'disabled' })
  })

  it('reports budget-spent once today\u2019s passes are exhausted, without re-scanning', async () => {
    setSettings({ brainConsolidation: { enabled: true, maxPassesPerDay: 1, preferLocal: true } })
    const s = getSettings()
    await recordConsolidationPass(s)
    writeFileSync(join(meetingsFolder, 'meeting-1.md'), '---\ndate: 2026-01-01\n---\nhello', 'utf8')
    const r = await runConsolidationIfDue(getSettings())
    expect(r).toEqual({ ran: false, queued: 0, reason: 'budget-spent' })
  })

  it('queues every not-yet-ingested meeting and records exactly one pass when something was found', async () => {
    setApiKey('anthropic', 'fake-test-key-not-real')
    writeFileSync(join(meetingsFolder, 'meeting-1.md'), '---\ndate: 2026-01-01\n---\nhello', 'utf8')
    writeFileSync(join(meetingsFolder, 'meeting-2.md'), '---\ndate: 2026-01-02\n---\nworld', 'utf8')
    const s = getSettings()
    expect(await canConsolidateToday(s)).toBe(true)
    const r = await runConsolidationIfDue(s)
    expect(r.ran).toBe(true)
    expect(r.queued).toBe(2)
    // One pass recorded for this call, not one per queued file.
    const after = getSettings()
    expect(await canConsolidateToday(after)).toBe(true) // default budget is 2/day
    await recordConsolidationPass(after)
    expect(await canConsolidateToday(getSettings())).toBe(false)
  })

  it('never spends the daily budget on a tick that finds nothing to do', async () => {
    setApiKey('anthropic', 'fake-test-key-not-real')
    // No meetings on disk at all.
    const s = getSettings()
    const r = await runConsolidationIfDue(s)
    expect(r).toEqual({ ran: false, queued: 0 })
    expect(await canConsolidateToday(getSettings())).toBe(true) // budget untouched
  })
})
