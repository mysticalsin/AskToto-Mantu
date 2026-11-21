import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { brainBackfillProgress, startBackfill } from './ingest'
import { startIntelligencePass } from './intelligence-pass'
import { INTELLIGENCE_PASS_NO_PROVIDER } from './intelligence-pass-route'
import { readIndex } from './store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import { ipcModuleSource } from '../../../scripts/lib/ipc-module-source'

vi.mock('electron')
// These scenarios drive the extraction walk through a keyed provider; the key policy has its own tests.
vi.mock('../company-key-policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  personalKeyAllowed: () => true
}))

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

describe('Update Intelligence pass: API once', () => {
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
    (json = '{}') =>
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
    userData = mkdtempSync(join(tmpdir(), 'asktoto-intel-pass-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-intel-pass-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({
      meetingsFolder,
      provider: 'anthropic',
      localLlm: {
        enabled: true,
        modelId: 'qwen3.5-0.8b',
        useFor: { suggest: false, summary: false, vision: false },
        fallback: false
      }
    })
    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respondJson())
  })

  afterEach(async () => {
    try {
      await settleBrainWritesForTests()
    } finally {
      try {
        rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
      } finally {
        restoreSpeechReadPolicy()
      }
    }
  })

  it('uses the configured API even when the profile asked for Local, and never calls Local', async () => {
    writeFileSync(join(meetingsFolder, 'api-only.md'), '---\ndate: 2026-08-01\n---\nAcme renewal.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondJson())

    expect(await startIntelligencePass()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['api-only.md']?.ok).toBe(true)
    expect(createStreamMock).toHaveBeenCalledTimes(1)
    expect(createStreamMock.mock.calls[0][0].providerId).toBe('anthropic')
  })

  it('fails loud when no API is configured', async () => {
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: [] }), 'utf8')
    writeFileSync(join(meetingsFolder, 'none.md'), '---\ndate: 2026-08-04\n---\nNo provider.', 'utf8')
    expect(await startIntelligencePass()).toEqual({ queued: 0, error: INTELLIGENCE_PASS_NO_PROVIDER })
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('records a loud failure when the API errors', async () => {
    writeFileSync(join(meetingsFolder, 'both-fail.md'), '---\ndate: 2026-08-06\n---\nRoute down.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondError('provider down'))

    expect(await startIntelligencePass()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(readIndex(getSettings()).ingested['both-fail.md']?.ok).toBe(false)
    expect(createStreamMock.mock.calls.every((call) => call[0].providerId === 'anthropic')).toBe(true)
  })

  it('default backfill also uses the API', async () => {
    writeFileSync(join(meetingsFolder, 'default-cloud.md'), '---\ndate: 2026-08-05\n---\nCloud first default.', 'utf8')
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondJson())

    expect(await startBackfill()).toEqual({ queued: 1 })
    await waitForIdle()

    expect(createStreamMock.mock.calls[0][0].providerId).toBe('anthropic')
  })
})

describe('Update Intelligence pass — never auto, never auto-send', () => {
  it('is not started from auto-backfill, consolidation, or reconcile', () => {
    const ingest = readFileSync(join(__dirname, 'ingest.ts'), 'utf8')
    const consolidate = readFileSync(join(__dirname, 'consolidate.ts'), 'utf8')
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    const brainIpc = ipcModuleSource('brain-ipc')
    expect(ingest).not.toMatch(/startIntelligencePass/)
    expect(consolidate).not.toMatch(/startIntelligencePass|intelligence-pass/)
    // The explicit-click channel lives in the brain IPC module; the entry point no longer starts a pass.
    expect(index).not.toMatch(/startIntelligencePass/)
    expect(brainIpc).toMatch(/IPC\.brainIntelligencePass/)
    expect([...brainIpc.matchAll(/startIntelligencePass\(/g)]).toHaveLength(1)
    expect(brainIpc).toMatch(/return startIntelligencePass\(\)/)
  })

  it('never auto-sends mail or MCP from this pass', () => {
    const pass = readFileSync(join(__dirname, 'intelligence-pass.ts'), 'utf8')
    const route = readFileSync(join(__dirname, 'intelligence-pass-route.ts'), 'utf8')
    for (const src of [pass, route]) {
      expect(src).not.toMatch(/mcpPush|sendMail|autoSend|outlook.*send/i)
    }
  })
})
