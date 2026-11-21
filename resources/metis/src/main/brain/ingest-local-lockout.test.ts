import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings } from '../store'
import { hasUsableProvider, pickProviderCandidates, startBackfill, startRebuild } from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import { ON_DEVICE_CHOICES, writeStoredProfile, type OnDeviceChoice } from './__fixtures__/stored-on-device-profile'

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

describe('brain ingest: a profile that chose on-device processing never uploads (MQA-271, MQA-018 parity)', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy = (): void => {}

  /** A connected CLI is present in every case: the refusal must come from the stored choice, not from a missing route. */
  const storeProfile = (choice: OnDeviceChoice | null): void => {
    writeStoredProfile(userData, {
      meetingsFolder,
      provider: 'claude-cli',
      cliConnected: { 'claude-cli': true },
      ...(choice ? ON_DEVICE_CHOICES[choice] : {})
    })
  }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-local-lockout-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-local-lockout-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })

    // getApiKey() short-circuits on a provider's env var before it reads the temp profile, so sweep every
    // real *_API_KEY the dev shell might export. The company route is the CLI the stored profile connects.
    for (const provider of PROVIDER_IDS) clearApiKey(provider)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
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

  it('control: the same profile with a connected CLI and no on-device choice has a provider', () => {
    storeProfile(null)

    expect(hasUsableProvider(getSettings())).toBe(true)
    expect(pickProviderCandidates(getSettings()).map((c) => c.provider)).toContain('claude-cli')
  })

  it.each(
    Object.keys(ON_DEVICE_CHOICES) as OnDeviceChoice[]
  )('a stored choice of %s leaves the provider list empty even with a connected CLI', (choice) => {
    storeProfile(choice)

    expect(pickProviderCandidates(getSettings())).toEqual([])
    expect(hasUsableProvider(getSettings())).toBe(false)
  })

  it.each(
    Object.keys(ON_DEVICE_CHOICES) as OnDeviceChoice[]
  )('a rebuild for a stored choice of %s refuses with the plain copy and calls no provider', async (choice) => {
    storeProfile(choice)

    const result = await startRebuild(getSettings())

    expect(result.queued).toBe(0)
    expect(result.error).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('a backfill for a stored on-device choice queues nothing and calls no provider', async () => {
    storeProfile('local summaries')

    const result = await startBackfill(undefined, { trigger: 'user' })

    expect(result.queued).toBe(0)
    expect(result.deferred).toBe('no-provider')
    expect(createStreamMock).not.toHaveBeenCalled()
  })
})
