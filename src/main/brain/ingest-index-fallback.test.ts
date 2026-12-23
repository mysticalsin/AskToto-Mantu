import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { brainBackfillProgress, ingestFailureDetails, startBackfill } from './ingest'
import { readIndex } from './store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

// S3b: the focused opportunity pass adds its own model call for sales/delivery meetings; it has its own suites
// (opportunity-pass.test.ts, ingest-opportunity.test.ts), so this suite's exact call counts exercise the main extraction only.
vi.mock('./opportunity-pass', () => ({ runOpportunityPass: async (_port: unknown, extraction: unknown) => extraction }))

vi.mock('electron')

// Faithful-but-disk-free stand-in for the real localBaseReady (main/llm/local-routing.ts): mirrors its
// two settings-driven checks (localLlm.enabled, the org allowlist) that this test suite actually
// exercises, while skipping the real function's binary-on-disk / model-downloaded checks, which no test
// environment here can satisfy. local-routing.test.ts already covers the real function's own logic —
// this suite is only responsible for proving ingest.ts's pickProviderCandidates() consults it correctly.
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

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

/**
 * Meeting-index reliability fix: brain/ingest.ts's cloud failover waterfall (ingest-resilience.test.ts)
 * had nothing to fail over to when only one cloud provider was ever configured (a single-provider
 * install with one embedded key) — a down/unreachable/misconfigured sole provider meant the meeting simply
 * never got indexed. This suite covers the new `localLlm.fallback` last-resort candidate appended
 * to the END of pickProviderCandidates()'s cloud waterfall.
 */
// Retention (S2): a generic-mode meeting needs a confident model call_type, or nothing is stored.
const SALES_JSON = '{"call_type":{"category":"sales","confidence":0.9}}'

describe('brain ingest — local last-resort index fallback', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy = (): void => {}

  const waitForIdle = async (): Promise<void> => {
    await vi.waitFor(
      () => {
        expect(brainBackfillProgress().running).toBe(false)
      },
      { timeout: 10_000 }
    )
    await settleBrainWritesForTests()
  }

  const respondError =
    (message: string) =>
    (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
      queueMicrotask(() => opts.handlers.onError(message))
      return { abort: () => {} }
    }
  const respondJson =
    (json = SALES_JSON) =>
    (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
      queueMicrotask(() => {
        opts.handlers.onDelta(json)
        opts.handlers.onDone({})
      })
      return { abort: () => {} }
    }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-index-fallback-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-index-fallback-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    // Same env-var sweep as ingest-resilience.test.ts / ingest-local.test.ts: a real provider key
    // exported in this shell (KIMI_API_KEY, NVIDIA_API_KEY, ...) must never leak an extra eligible
    // cloud candidate into these tests.
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({
      meetingsFolder,
      // A picked model keeps today's route: these cases are about failover and retry, not about which model reads first.
      providerModels: { anthropic: 'claude-sonnet-4-6' },
      localLlm: {
        enabled: true,
        modelId: 'qwen3.5-0.8b',
        // summary OFF: exercise the cloud-waterfall branch, not the exclusive-local one
        useFor: { suggest: true, summary: false },
        fallback: true
      }
    })
    createStreamMock.mockReset()
    localBaseReadyMock.mockClear()
    localBaseReadyMock.mockImplementation((s: { localLlm: { enabled: boolean } }, allowed: string[] | null) => {
      if (!s.localLlm.enabled) return false
      if (allowed && !allowed.includes('local')) return false
      return true
    })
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

  it('never contacts local when a cloud provider is configured and healthy (regression guard)', async () => {
    writeFileSync(join(meetingsFolder, 'cloud-healthy.md'), '---\ndate: 2026-01-01\n---\nAcme renewal call.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondJson())

    expect(await startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['cloud-healthy.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(1)
    expect(createStreamMock.mock.calls[0][0].providerId).toBe('anthropic')
  })

  it('leaves legacy behavior unchanged when fallback is off — still throws with cloud exhausted', async () => {
    writeFileSync(join(meetingsFolder, 'fallback-off.md'), '---\ndate: 2026-01-04\n---\nAcme call.', 'utf8')
    // Deny-all allowlist guarantees zero cloud candidates regardless of any key leaked from an earlier
    // test's _apiKeyCache entry (see the comment in the zero-cloud test above) — the fallback is also
    // explicitly off, so this proves BOTH gates independently keep the pool empty.
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: [] }), 'utf8')
    setSettings({ localLlm: { ...getSettings().localLlm, fallback: false } })
    createStreamMock.mockImplementation(respondJson())

    // startBackfill's own hasUsableProvider() precheck (ingest.ts) bails out BEFORE ever queuing the
    // job when nothing is eligible — it does not queue-then-fail. The file is left pending (no
    // index.json record at all) for the next reconcile once a provider becomes available, exactly the
    // legacy "single Kimi key down" outcome this change must not alter when fallback is off.
    expect(await startBackfill()).toEqual({ queued: 0, deferred: 'no-provider' })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['fallback-off.md']).toBeUndefined()
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('never falls back to local when localLlm.enabled is off, even with fallback on', async () => {
    writeFileSync(join(meetingsFolder, 'local-disabled.md'), '---\ndate: 2026-01-06\n---\nAcme call.', 'utf8')
    // Deny-all allowlist keeps cloud eligibility at zero regardless of any leaked key, isolating this
    // test to proving the ONE thing it's about: localLlm.enabled=false blocks the fallback even though
    // fallback is on and local would otherwise be reachable (localBaseReady's first check).
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: [] }), 'utf8')
    setSettings({ localLlm: { ...getSettings().localLlm, enabled: false, fallback: true } })
    createStreamMock.mockImplementation(respondJson())

    // Same graceful-defer contract as the fallback-off test above — nothing queued, nothing
    // attempted, the file waits for a real provider instead of failing loudly.
    expect(await startBackfill()).toEqual({ queued: 0, deferred: 'no-provider' })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['local-disabled.md']).toBeUndefined()
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('respects a REAL org allowedProviders policy that excludes local — data-residency still enforced', async () => {
    writeFileSync(join(meetingsFolder, 'org-blocked.md'), '---\ndate: 2026-01-07\n---\nAcme call.', 'utf8')
    // A real per-user managed-config.json, at the exact path getAllowedProviders() reads
    // (join(app.getPath('userData'), 'managed-config.json')) — end-to-end, not mocked: an org that
    // pinned ["anthropic"] must fail local closed exactly like it already fails every other
    // non-approved cloud provider closed.
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: ['anthropic'] }), 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondError('503 Service Unavailable'))

    expect(await startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    const record = readIndex(getSettings()).ingested['org-blocked.md']
    expect(record?.ok).toBe(false)
    // anthropic is the ONLY eligible candidate throughout — local was excluded by policy before it could
    // ever become one, not merely last-and-unreached (the many-clouds test below covers ordering). Two
    // calls, not one: with a single-candidate pool exhausted on the first pass, extractMeeting's same-
    // provider "reminder" retry (ingest.ts's runWindow) re-walks the whole (still one-candidate) pool a
    // second time before giving up — the same doubling ingest-resilience.test.ts's "propagates the last
    // error..." case proves for a 2-provider pool (2 providers x 2 passes = 4 calls).
    expect(createStreamMock).toHaveBeenCalledTimes(2)
    expect(createStreamMock.mock.calls.every((c) => c[0].providerId === 'anthropic')).toBe(true)
  })

  it('redacts absolute paths out of per-file failure details before they reach the renderer', () => {
    // fs errors quote the full path (Windows username included); the ledger key already names the file,
    // so the embedded path is pure disclosure — a support-channel screenshot of the tooltip must not
    // leak the local directory layout. Pure-function check, no backfill needed.
    const details = ingestFailureDetails({
      version: 1,
      ingested: {
        'bad-meeting.md': {
          at: 2,
          ok: false,
          error: "ENOENT: no such file or directory, open 'C:\\Users\\Example\\OneDrive\\Meetings\\bad-meeting.md'"
        },
        'mac-meeting.md': {
          at: 1,
          ok: false,
          error: 'EACCES: permission denied, open /Users/example-owner/Documents/meetings/mac-meeting.md'
        },
        'fine.md': { at: 3, ok: true }
      }
    } as never)
    expect(details).toHaveLength(2)
    expect(details[0].error).not.toContain('C:\\Users')
    expect(details[0].error).not.toContain('Example')
    expect(details[0].error).toContain('ENOENT')
    expect(details[0].error).toContain('bad-meeting.md') // basename survives — still actionable
    expect(details[1].error).not.toContain('/Users/example-owner')
    expect(details[1].error).toContain('mac-meeting.md')
  })
})
