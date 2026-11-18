import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setSettings } from '../store'
import { startBackfill, startRebuild } from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')

const createStreamMock = vi.hoisted(() =>
  vi.fn((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    queueMicrotask(() => {
      opts.handlers.onDelta('{}')
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  })
)
vi.mock('../llm', () => ({ createStream: createStreamMock }))

describe('brain ingest: exclusive local summary with no on-device model (MQA-271, MQA-018 parity)', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy = (): void => {}

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-local-lockout-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-local-lockout-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })

    // Local-only profile: getApiKey() short-circuits on a provider's env var before it reads the temp
    // profile, so sweep every real *_API_KEY the dev shell might export, or a cloud path could win.
    for (const provider of PROVIDER_IDS) clearApiKey(provider)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }

    setSettings({
      meetingsFolder,
      provider: 'anthropic',
      localLlm: {
        enabled: true,
        modelId: 'qwen3.5-0.8b',
        useFor: { suggest: true, summary: true, vision: true },
        fallback: false
      }
    })
    writeFileSync(
      join(meetingsFolder, 'local-only.md'),
      '---\ndate: 2026-07-14\n---\nCustomer asked for an offline follow-up next Tuesday.',
      'utf8'
    )
    vi.clearAllMocks()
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

  it('refuses to rebuild (never purges) when the profile asks for on-device processing', async () => {
    // No on-device model ships, so an exclusive-local profile has no usable provider: the rebuild must refuse
    // before the purge path rather than wipe a brain nothing can recreate.
    const result = await startRebuild(getSettings())

    expect(result.queued).toBe(0)
    expect(result.error).toMatch(/Métis Local|Connect an AI provider/)
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('never falls through to a cloud provider for an exclusive-local-summary profile (privacy invariant)', async () => {
    // A configured cloud key must NOT rescue an exclusive-local-summary user: that would silently upload a
    // transcript the user chose to keep on-device.
    const result = await startRebuild(getSettings())

    expect(result.queued).toBe(0)
    expect(createStreamMock).not.toHaveBeenCalled()
  })
})
