import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { BrainIndexSchema } from '@shared/brain'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { brainBackfillProgress, ingestFailureCounts, ingestFailureDetails, startBackfill, MAX_INGEST_ATTEMPTS, whenIndexWritesSettle } from './ingest'
import { readIndex } from './store'

vi.mock('electron')

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

/**
 * T6 6a (cross-provider extraction failover) + 6b (MAX_INGEST_ATTEMPTS / exhausted terminal state).
 * See ingest.ts's pickProviderCandidates/runCompletion (6a) and the startBackfill requeue-loop
 * exhausted gate + finishJob's `exhausted` write (6b).
 */
describe('brain ingest resilience (T6 6a/6b)', () => {
  let userData: string
  let meetingsFolder: string

  const waitForIdle = async (): Promise<void> => {
    await vi.waitFor(() => {
      expect(brainBackfillProgress().running).toBe(false)
    }, { timeout: 10_000 })
    await whenIndexWritesSettle()
  }

  const respondError = (message: string) => (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    queueMicrotask(() => opts.handlers.onError(message))
    return { abort: () => {} }
  }
  const respondJson = (json = '{"title24":"Synthetic fixture","account":{"name":"Acme"}}') => (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    queueMicrotask(() => {
      opts.handlers.onDelta(json)
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  }

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-resilience-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-resilience-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    // A real provider env var in the test runner's own shell must never leak an extra eligible
    // candidate into these tests — clear every provider's key so only the ones a test explicitly
    // setApiKey()s are "connected".
    for (const p of PROVIDER_IDS) clearApiKey(p)
    // getApiKey() short-circuits on the provider's env var before it reads the temp profile, so a
    // machine exporting a real KIMI_API_KEY / NVIDIA_API_KEY / … silently adds candidates to the
    // failover walk. Sweep by suffix rather than a hand-copied provider→env-var map: the copy drifts
    // (this one still said MOONSHOT_API_KEY long after store.ts moved kimi to KIMI_API_KEY) and the
    // drift is invisible until it changes a walk. Same sweep store.test.ts uses; every name in
    // store.ts's ENV_VAR map ends in `_API_KEY`, so it stays correct as providers are added.
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({ meetingsFolder })
    createStreamMock.mockReset()
  })

  afterEach(async () => {
    // The queue draining is not the same as the writes landing: the last job’s index.json record is
    // still on ingest.ts’s serialized lane at that moment. Await it, or the stale write lands during
    // the NEXT test (and races this rmSync — ENOTEMPTY on the Windows CI runner).
    await whenIndexWritesSettle()
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('fails over to the next eligible provider on a transport failure without needing the same-provider reminder retry', async () => {
    writeFileSync(join(meetingsFolder, 'failover.md'), '---\ndate: 2026-01-01\n---\nAcme wants a renewal.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    setApiKey('openai', 'fake-openai-key')

    createStreamMock.mockImplementationOnce(respondError('503 Service Unavailable')).mockImplementationOnce(respondJson())

    expect(startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['failover.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(2)
    expect(createStreamMock.mock.calls[0][0].providerId).toBe('anthropic')
    expect(createStreamMock.mock.calls[1][0].providerId).toBe('openai')
  })

  it('also fails over on a permanent-looking non-429 4xx from the active provider (the audited HTTP 404 case)', async () => {
    writeFileSync(join(meetingsFolder, 'dead-model.md'), '---\ndate: 2026-01-02\n---\nAcme call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    setApiKey('openai', 'fake-openai-key')

    createStreamMock.mockImplementationOnce(respondError('404 page not found')).mockImplementationOnce(respondJson())

    expect(startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['dead-model.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(2)
    expect(createStreamMock.mock.calls[1][0].providerId).toBe('openai')
  })

  it('keeps the JSON-reminder retry pinned to the SAME provider even when a second provider is eligible', async () => {
    writeFileSync(join(meetingsFolder, 'parse-fail.md'), '---\ndate: 2026-01-03\n---\nAcme discussed pricing.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    setApiKey('openai', 'fake-openai-key')

    // Not valid JSON — a parse failure, not a transport one, so failover must NOT engage here.
    createStreamMock.mockImplementationOnce(respondJson('not json at all')).mockImplementationOnce(respondJson())

    expect(startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['parse-fail.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(2)
    expect(createStreamMock.mock.calls[0][0].providerId).toBe('anthropic')
    expect(createStreamMock.mock.calls[1][0].providerId).toBe('anthropic') // reminder retry, NOT openai
  })

  it('does not accept a parseable object from an explicitly incomplete provider response', async () => {
    writeFileSync(join(meetingsFolder, 'partial.md'), '---\ndate: 2026-01-04\n---\nAcme discussed pricing.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock
      .mockImplementationOnce((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
        queueMicrotask(() => {
          opts.handlers.onDelta('{"title24":"Synthetic fixture"}')
          opts.handlers.onDone({}, { status: 'incomplete', reason: 'length' })
        })
        return { abort: () => {} }
      })
      .mockImplementationOnce(respondJson())

    expect(startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['partial.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(2)
  })

  it('propagates the last error after exhausting every eligible provider, then the reminder retry re-walks them all', async () => {
    writeFileSync(join(meetingsFolder, 'all-down.md'), '---\ndate: 2026-01-05\n---\nAcme call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    setApiKey('openai', 'fake-openai-key')
    createStreamMock.mockImplementation(respondError('503 Service Unavailable'))

    expect(startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['all-down.md']?.ok).toBe(false)
    // 2 eligible providers x (first attempt + reminder retry) = 4 calls total.
    expect(createStreamMock).toHaveBeenCalledTimes(4)
    expect(createStreamMock.mock.calls.map((c) => c[0].providerId)).toEqual([
      'anthropic',
      'openai',
      'anthropic',
      'openai'
    ])
    expect(readIndex(getSettings()).ingested['all-down.md']?.error).toContain('503')
  })

  it('marks a source exhausted after MAX_INGEST_ATTEMPTS consecutive failures and stops the automatic reconcile tick from retrying it', async () => {
    writeFileSync(join(meetingsFolder, 'always-fails.md'), '---\ndate: 2026-01-06\n---\nAcme renewal call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondError('404 page not found'))

    for (let i = 0; i < MAX_INGEST_ATTEMPTS; i++) {
      expect(startBackfill().queued).toBe(1)
      await waitForIdle()
    }

    const record = readIndex(getSettings()).ingested['always-fails.md']
    expect(record?.ok).toBe(false)
    expect(record?.attempts).toBe(MAX_INGEST_ATTEMPTS)
    expect(record?.exhausted).toBe(true)

    // The automatic reconcile tick (respectRetryBackoff) must never touch an exhausted record, even
    // once its own backoff window has already elapsed.
    createStreamMock.mockClear()
    expect(startBackfill(undefined, { respectRetryBackoff: true }).queued).toBe(0)
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('gives an exhausted record a fresh attempts budget on a manual retry instead of re-exhausting after one more failure', async () => {
    writeFileSync(join(meetingsFolder, 'always-fails-2.md'), '---\ndate: 2026-01-07\n---\nAcme call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondError('404 page not found'))

    for (let i = 0; i < MAX_INGEST_ATTEMPTS; i++) {
      startBackfill()
      await waitForIdle()
    }
    expect(readIndex(getSettings()).ingested['always-fails-2.md']?.exhausted).toBe(true)

    // Manual retry (bare startBackfill — the exact call the Retry-index button's IPC handler makes)
    // requeues it despite `exhausted`, and clears the flag + resets attempts before this next failure
    // — one more failure afterward must land at attempts:1, never attempts:7 / re-exhausted.
    expect(startBackfill().queued).toBe(1)
    await waitForIdle()

    const record = readIndex(getSettings()).ingested['always-fails-2.md']
    expect(record?.attempts).toBe(1)
    expect(record?.exhausted).toBeFalsy()
  })

  it('lets a manual retry succeed and clear the exhausted flag entirely', async () => {
    writeFileSync(join(meetingsFolder, 'always-fails-3.md'), '---\ndate: 2026-01-08\n---\nAcme call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondError('404 page not found'))

    for (let i = 0; i < MAX_INGEST_ATTEMPTS; i++) {
      startBackfill()
      await waitForIdle()
    }
    expect(readIndex(getSettings()).ingested['always-fails-3.md']?.exhausted).toBe(true)

    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respondJson())

    expect(startBackfill().queued).toBe(1)
    await waitForIdle()

    const record = readIndex(getSettings()).ingested['always-fails-3.md']
    expect(record?.ok).toBe(true)
    expect(record?.exhausted).toBeFalsy()
  })
})

describe('ingestFailureCounts (T6 6c)', () => {
  it('splits failing sources into failed vs exhausted (disjoint) and names a topError only once 3+ share it', () => {
    const idx = BrainIndexSchema.parse({
      ingested: {
        'a.md': { at: 1, ok: true },
        'b.md': { at: 2, ok: false, error: '404 page not found' },
        'c.md': { at: 3, ok: false, error: '404 page not found' },
        'd.md': { at: 4, ok: false, error: '404 page not found', exhausted: true },
        'e.md': { at: 5, ok: false, error: 'network error' }
      }
    })
    expect(ingestFailureCounts(idx)).toEqual({ failed: 3, exhausted: 1, topError: '404 page not found' })
  })

  it('omits topError when no single error is shared by at least the threshold count', () => {
    const idx = BrainIndexSchema.parse({
      ingested: {
        'a.md': { at: 1, ok: false, error: 'one-off error A' },
        'b.md': { at: 2, ok: false, error: 'one-off error B' }
      }
    })
    const result = ingestFailureCounts(idx)
    expect(result.failed).toBe(2)
    expect(result.exhausted).toBe(0)
    expect(result.topError).toBeUndefined()
  })

  // MQA-049 (docs/qa/BUG-LEDGER.md): enqueueIngest writes an honest durable PENDING record (ok:false, no
  // error, attempts:0) BEFORE extraction starts. That is not a failure — counting it lit a false red
  // "needs attention" banner and an attention item reading "Failed to index: Unknown error" for a meeting
  // that had only just been queued. isPendingIngestRecord must exclude it from both counts and details.
  it('does not count a just-queued pending record as a failure (MQA-049)', () => {
    const idx = BrainIndexSchema.parse({
      ingested: {
        'queued.md': { at: 5, ok: false, attempts: 0 }, // the pre-extraction pending marker — NOT a failure
        'reallyfailed.md': { at: 6, ok: false, error: '503 Service Unavailable', attempts: 2 }
      }
    })
    const counts = ingestFailureCounts(idx)
    expect(counts.failed).toBe(1) // only the genuinely-failed one
    expect(counts.exhausted).toBe(0)
    const details = ingestFailureDetails(idx)
    expect(details.map((d) => d.file)).toEqual(['reallyfailed.md']) // the pending one is absent
    expect(details.some((d) => /unknown error/i.test(d.error))).toBe(false)
  })

  // MQA-108 (docs/qa/BUG-LEDGER.md): topError flows into the dashboard's failure banner. A shared fs
  // error embeds a full absolute path with the Windows username — the exact leak redactPathsInError
  // exists to prevent for the per-file detail list, previously skipped for the aggregate topError.
  it('redacts an absolute path out of a shared topError before it ships to the renderer', () => {
    const shared = "ENOENT: no such file or directory, open 'C:\\Users\\Tony\\OneDrive\\Meetings\\q3-sync.md'"
    const idx = BrainIndexSchema.parse({
      ingested: {
        'a.md': { at: 1, ok: false, error: shared },
        'b.md': { at: 2, ok: false, error: shared },
        'c.md': { at: 3, ok: false, error: shared }
      }
    })
    const result = ingestFailureCounts(idx)
    expect(result.topError).toBeDefined()
    expect(result.topError).not.toContain('C:\\Users')
    expect(result.topError).not.toContain('Tony')
    expect(result.topError).toContain('ENOENT') // the diagnostic reason survives
    expect(result.topError).toContain('q3-sync.md') // basename kept — still actionable
  })
})
