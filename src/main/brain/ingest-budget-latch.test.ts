import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { getSettings, setSettings, setApiKey } from '../store'
import type { StreamOptions, StreamHandlers } from '../llm/shared'
import { createStream } from '../llm'
import { readIndex, writeIndex } from './store'
import { scanMeetingSources } from './inputs'
import {
  brainBackfillProgress,
  requestBackfill,
  requestBackfillRun,
  startBackfill,
  type BackfillCompletion
} from './ingest'
import {
  INCOMPLETE_INDEX_COPY,
  intelligenceIndexStatus,
  resetIntelligenceIndexLockForTests,
  runIntelligenceIndex,
  setIntelligenceIndexWork,
  settleIntelligenceIndexForTests
} from './intelligence-index'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('./opportunity-pass', () => ({ runOpportunityPass: async (_port: unknown, extraction: unknown) => extraction }))

vi.mock('electron')
vi.mock('../llm', () => ({ createStream: vi.fn() }))
vi.mock('./inputs', async (original) => {
  const actual = await original<typeof import('./inputs')>()
  return { ...actual, scanMeetingSources: vi.fn(actual.scanMeetingSources) }
})

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

describe('a forced run that joins a budget-capped automatic request', () => {
  let profile: string
  let folder: string
  let entered: ReturnType<typeof gate>
  let held: ReturnType<typeof gate>
  let restoreSpeechReadPolicy: () => void = () => {}
  const realScan = vi.mocked(scanMeetingSources).getMockImplementation()!
  const success = (opts: StreamOptions & { handlers: StreamHandlers }) => {
    queueMicrotask(() => {
      opts.handlers.onDelta('{"call_type":{"category":"sales","confidence":0.9}}')
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  }

  beforeEach(async () => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    profile = mkdtempSync(join(tmpdir(), 'metis-budget-latch-profile-'))
    folder = mkdtempSync(join(tmpdir(), 'metis-budget-latch-meetings-'))
    vi.mocked(app.getPath).mockImplementation((name) => (name === 'userData' ? profile : join(profile, name)))
    for (const name of Object.keys(process.env)) if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    setSettings({ meetingsFolder: folder, teamTranscriptFolders: [], publishBrainPages: false })
    setApiKey('anthropic', 'synthetic-test-key')
    vi.mocked(createStream).mockReset().mockImplementation(success)
    writeFileSync(join(folder, 'a.md'), '---\ndate: 2026-01-01\n---\nSynthetic meeting transcript.\n')
    const s = getSettings()
    await writeIndex(s, {
      ...readIndex(s),
      dailyRunDate: new Date().toLocaleDateString('en-CA'),
      dailyRunCount: 3
    } as never)
    entered = gate()
    held = gate()
    vi.mocked(scanMeetingSources).mockImplementationOnce(async (settings) => {
      entered.release()
      await held.promise
      return realScan(settings)
    })
  })
  afterEach(async () => {
    try {
      entered.release()
      held.release()
      vi.restoreAllMocks()
      setApiKey('anthropic', 'synthetic-test-key')
      vi.mocked(createStream).mockImplementation(success)
      setSettings({ meetingsFolder: folder, teamTranscriptFolders: [] })
      await startBackfill(undefined, { force: true })
      await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 10_000 })
      await settleBrainWritesForTests()
    } finally {
      try {
        await settleBrainWritesForTests()
      } finally {
        resetIntelligenceIndexLockForTests()
        setIntelligenceIndexWork(null)
        restoreSpeechReadPolicy()
        restoreSpeechReadPolicy = () => {}
        rmSync(profile, { recursive: true, force: true })
        rmSync(folder, { recursive: true, force: true })
        vi.unstubAllEnvs()
      }
    }
  })

  it('completes once the automatic request exits on the daily budget', async () => {
    const auto = requestBackfill()
    await entered.promise
    expect(brainBackfillProgress().preparing).toBe(true)
    const run = await requestBackfillRun({ force: true, trigger: 'user' })
    expect(run.result).toEqual({ queued: 0, preparing: true })
    let outcome: BackfillCompletion | undefined
    void run.completion.then((c) => {
      outcome = c
    })
    held.release()
    await expect(auto).resolves.toEqual({ queued: 0, preparing: true })
    await vi.waitFor(() => expect(outcome).toBeDefined(), { timeout: 5_000 })
    expect(outcome).toMatchObject({ ok: false, error: 'incomplete' })
  })

  it('releases the Update Intelligence lock instead of holding it until the next day', async () => {
    resetIntelligenceIndexLockForTests()
    setIntelligenceIndexWork(null)
    const auto = requestBackfill()
    await entered.promise
    const r = await runIntelligenceIndex('click')
    expect(r).toMatchObject({ ran: true, queued: 0, preparing: true })
    expect(intelligenceIndexStatus().running).toBe(true)
    held.release()
    await auto
    await vi.waitFor(() => expect(intelligenceIndexStatus().running).toBe(false), { timeout: 5_000 })
    expect(intelligenceIndexStatus().lastError).toBe(INCOMPLETE_INDEX_COPY)
    await settleIntelligenceIndexForTests()
  })
})
