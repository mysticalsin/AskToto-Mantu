import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  brainBackfillProgress,
  brainLiveIngestProgress,
  enqueueIngest,
  exciseDeletedMeeting,
  extractionSlug,
  startBackfill
} from './ingest'
import { listEntities, readIndex, readMeetingExtraction } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

// The focused opportunity pass adds its own model call for sales/delivery meetings; it has its own suites,
// so this suite's exact call counts exercise the main extraction only.
vi.mock('./opportunity-pass', () => ({ runOpportunityPass: async (_port: unknown, extraction: unknown) => extraction }))

vi.mock('electron')

// Local AI is forced off. This suite injects a synthetic cloud key the way the other ingest suites do,
// so a job still has a provider to run against. The local mocks stay so a stray local check cannot throw.
const localBaseReadyMock = vi.hoisted(() =>
  vi.fn((s: { localLlm: { enabled: boolean } }, allowed: string[] | null) => {
    if (!s.localLlm.enabled) return false
    if (allowed && !allowed.includes('local')) return false
    return true
  })
)
vi.mock('../llm/local-routing', () => ({
  localBaseReady: localBaseReadyMock,
  resolveRoutingMode: (s: { routingMode?: string }) => s.routingMode ?? 'auto'
}))

// The sidecar's live state plus its attached-stream count: the two things brain ingest reads before
// it is willing to occupy a local slot. Everything else stays real.
const localRuntimeStateMock = vi.hoisted(() =>
  vi.fn<() => 'stopped' | 'starting' | 'running' | 'unavailable'>(() => 'stopped')
)
const activeStreamsMock = vi.hoisted(() => vi.fn<() => number>(() => 0))
vi.mock('../llm/local-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm/local-runtime')>()),
  getState: localRuntimeStateMock,
  activeStreams: activeStreamsMock
}))

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

const refreshDustOAuthSessionMock = vi.hoisted(() => vi.fn())
vi.mock('../dust-oauth', () => ({ refreshDustOAuthSession: refreshDustOAuthSessionMock }))

// The model reply names a person so the entity merge of the deleted meeting is observable.
const ALICE_JSON = '{"call_type":{"category":"sales","confidence":0.9},"people":[{"name":"Alice Example"}]}'

describe('T35: a deleted meeting is never written back by a job already running for it', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy: () => void = () => {}

  const waitForIdle = async (): Promise<void> => {
    await vi.waitFor(
      () => {
        expect(brainBackfillProgress().running).toBe(false)
        // A live job is not an Index batch: wait for it to leave the queue and the in-flight set as well.
        expect(brainLiveIngestProgress().running).toBe(false)
      },
      { timeout: 10_000 }
    )
    await settleBrainWritesForTests()
  }

  // Streams that stay open until the test decides, to hold jobs while the world changes underneath them.
  const held: StreamHandlers[] = []
  const holdStream = (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    held.push(opts.handlers)
    return { abort: () => {} }
  }
  const releaseHeld = (json: string): void => {
    for (const handlers of held.splice(0, held.length)) {
      handlers.onDelta(json)
      handlers.onDone({} as never)
    }
  }
  const allowProviders = (providers: string[]): void => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: providers }), 'utf8')
  }
  const okCount = (): number => Object.values(readIndex(getSettings()).ingested).filter((r) => r.ok).length
  const writeMeeting = (name: string): string => {
    const file = join(meetingsFolder, name)
    writeFileSync(file, `---\ndate: 2026-08-08\n---\nAcme renewal call (${name}).`, 'utf8')
    return file
  }
  const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-delete-in-flight-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-delete-in-flight-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    // A real provider key exported in this shell must never leak an extra eligible cloud candidate.
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({
      meetingsFolder,
      cliConnected: {},
      localLlm: {
        enabled: true,
        modelId: 'qwen3.5-0.8b',
        useFor: { suggest: true, summary: false },
        fallback: true
      }
    })
    held.length = 0
    createStreamMock.mockReset()
    refreshDustOAuthSessionMock.mockReset()
    localRuntimeStateMock.mockReturnValue('stopped')
    activeStreamsMock.mockReturnValue(0)
    localBaseReadyMock.mockClear()
    localBaseReadyMock.mockImplementation((s: { localLlm: { enabled: boolean } }, allowed: string[] | null) => {
      if (!s.localLlm.enabled) return false
      if (allowed && !allowed.includes('local')) return false
      return true
    })
    allowProviders(['anthropic'])
    setApiKey('anthropic', 'synthetic-test-key')
  })

  afterEach(async () => {
    try {
      await settleBrainWritesForTests()
    } finally {
      try {
        rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } finally {
        try {
          rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        } finally {
          try {
            vi.unstubAllEnvs()
          } finally {
            try {
              vi.restoreAllMocks()
            } finally {
              restoreSpeechReadPolicy()
            }
          }
        }
      }
    }
  })

  it('a live job still waiting on the model writes nothing after the meeting is deleted', async () => {
    const file = writeMeeting('a.md')
    createStreamMock.mockImplementation(holdStream)
    await enqueueIngest(file)
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 10_000 })

    // The delete, as recallDelete does it.
    rmSync(file)
    await exciseDeletedMeeting(getSettings(), 'a.md')
    releaseHeld(ALICE_JSON)
    await waitForIdle()

    expect(readMeetingExtraction(getSettings(), extractionSlug('a.md'))).toBeNull()
    expect(readIndex(getSettings()).ingested['a.md']).toBeUndefined()
    expect(listEntities(getSettings(), 'person')).toEqual([])
    expect(okCount()).toBe(0)

    // The lane still works for the next meeting.
    const next = writeMeeting('c.md')
    await enqueueIngest(next)
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 10_000 })
    releaseHeld(ALICE_JSON)
    await waitForIdle()
    expect(readIndex(getSettings()).ingested['c.md']?.ok).toBe(true)
    expect(listEntities(getSettings(), 'person')).toHaveLength(1)
  })

  it('a job still queued behind another extraction never starts for a deleted meeting', async () => {
    const names = ['a.md', 'b.md', 'c.md', 'd.md']
    for (const name of names) writeMeeting(name)
    createStreamMock.mockImplementation(holdStream)
    // Cloud extraction runs three at a time, so the fourth meeting stays queued.
    expect(await startBackfill()).toEqual({ queued: 4 })
    await vi.waitFor(() => expect(held).toHaveLength(3), { timeout: 10_000 })
    const running = names.filter((name) =>
      createStreamMock.mock.calls.some((call) => JSON.stringify(call).includes(`Acme renewal call (${name})`))
    )
    expect(running).toHaveLength(3)
    const queued = names.find((name) => !running.includes(name))
    expect(queued).toBeTruthy()
    rmSync(join(meetingsFolder, queued!))
    await exciseDeletedMeeting(getSettings(), queued!)
    for (let i = 0; i < 3; i++) {
      await settle(100)
      releaseHeld(ALICE_JSON)
    }
    await waitForIdle()

    expect(createStreamMock).toHaveBeenCalledTimes(3)
    expect(readIndex(getSettings()).ingested[queued!]).toBeUndefined()
    expect(readMeetingExtraction(getSettings(), extractionSlug(queued!))).toBeNull()
    for (const name of running) expect(readIndex(getSettings()).ingested[name]?.ok).toBe(true)
  })

  it('a re-ingest asked for during the extraction is dropped with the deleted meeting', async () => {
    const file = writeMeeting('a.md')
    createStreamMock.mockImplementation(holdStream)
    await enqueueIngest(file)
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 10_000 })

    // The debrief path during extraction marks the running job for one more pass.
    await enqueueIngest(file, { force: true, reingest: true })
    rmSync(file)
    await exciseDeletedMeeting(getSettings(), 'a.md')
    releaseHeld(ALICE_JSON)
    await waitForIdle()

    expect(createStreamMock).toHaveBeenCalledTimes(1)
    expect(readIndex(getSettings()).ingested['a.md']).toBeUndefined()
    expect(brainBackfillProgress().running).toBe(false)
  })
})
