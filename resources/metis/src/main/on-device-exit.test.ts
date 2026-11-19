import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { onDeviceOffPatch } from '@shared/on-device-exit'
import type { StreamHandlers, StreamOptions, StreamHandle } from './llm/shared'
import { clearApiKey, getSettings, readUserRaw, setSettings } from './store'
import {
  onDeviceKeysHeld,
  onDeviceKeysHeldNow,
  onDeviceOnlyRequested,
  storedAskedForOnDevice
} from './on-device-intent'
import { startRebuild } from './brain/ingest'
import { useStorageForTests } from './infra/storage/meetings-storage'
import { settleBrainWritesForTests } from './test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './brain/__fixtures__/speech-read-policy'
import {
  ON_DEVICE_CHOICES,
  writeStoredProfile,
  type OnDeviceChoice
} from './brain/__fixtures__/stored-on-device-profile'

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
vi.mock('./llm', () => ({ createStream: createStreamMock }))

describe('Use Company AI instead: the settings write that ends the on-device refusal', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy = (): void => {}
  const choices = Object.keys(ON_DEVICE_CHOICES) as OnDeviceChoice[]

  const storeProfile = (choice: OnDeviceChoice): void => {
    writeStoredProfile(userData, {
      meetingsFolder,
      provider: 'claude-cli',
      cliConnected: { 'claude-cli': true },
      ...ON_DEVICE_CHOICES[choice]
    })
  }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-on-device-exit-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-on-device-exit-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const provider of PROVIDER_IDS) clearApiKey(provider)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    writeFileSync(join(meetingsFolder, 'one.md'), '---\ndate: 2026-08-01\n---\nAcme renewal next quarter.', 'utf8')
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

  it.each(choices)('clears the stored %s choice from the raw profile', (choice) => {
    storeProfile(choice)
    expect(storedAskedForOnDevice(readUserRaw())).toBe(true)
    expect(onDeviceOnlyRequested()).toBe(true)

    setSettings(onDeviceOffPatch(getSettings()))

    expect(storedAskedForOnDevice(readUserRaw())).toBe(false)
    expect(onDeviceOnlyRequested()).toBe(false)
  })

  it.each(choices)('after the switch from %s a rebuild reaches the provider instead of refusing', async (choice) => {
    storeProfile(choice)
    const refused = await startRebuild(getSettings())
    expect(refused.error).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
    expect(createStreamMock).not.toHaveBeenCalled()

    setSettings(onDeviceOffPatch(getSettings()))
    const result = await startRebuild(getSettings())
    await settleBrainWritesForTests()

    expect(result.error).toBeUndefined()
    expect(createStreamMock).toHaveBeenCalled()
  })

  it('a locked key that is already safe does not hold the profile on-device', () => {
    storeProfile('local routing')
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({ routingMode: 'api', lockedKeys: ['routingMode'] }),
      'utf8'
    )

    expect(onDeviceKeysHeldNow()).toEqual([])
    expect(onDeviceOnlyRequested()).toBe(false)
  })

  it('an unlocked key still holds the profile when another key is locked safe', () => {
    writeStoredProfile(userData, {
      meetingsFolder,
      provider: 'anthropic',
      routingMode: 'local',
      brainConsolidation: { preferLocal: true }
    })
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({ routingMode: 'api', lockedKeys: ['routingMode'] }),
      'utf8'
    )

    expect(onDeviceKeysHeldNow()).toEqual(['brainConsolidation'])
    expect(onDeviceOnlyRequested()).toBe(true)
  })
})

describe('onDeviceKeysHeld judges a locked key by its managed value', () => {
  const stored = {
    routingMode: 'local',
    localLlm: { useFor: { summary: true } },
    brainConsolidation: { preferLocal: true }
  }

  it('drops a locked key whose managed value is safe, whatever the stored layer says', () => {
    expect(onDeviceKeysHeld(stored, ['routingMode'], { routingMode: 'api' })).toEqual([
      'localLlm',
      'brainConsolidation'
    ])
    expect(onDeviceKeysHeld(stored, ['localLlm'], { localLlm: { useFor: { summary: false } } })).toEqual([
      'routingMode',
      'brainConsolidation'
    ])
  })

  it('keeps a locked key whose managed value is still on-device, even when the stored layer is clean', () => {
    expect(onDeviceKeysHeld({}, ['routingMode'], { routingMode: 'local' })).toEqual(['routingMode'])
  })

  it('an unreadable profile holds every unlocked key and judges locked keys by the managed layer', () => {
    expect(onDeviceKeysHeld(null, [], {})).toEqual(['routingMode', 'localLlm', 'brainConsolidation'])
    expect(onDeviceKeysHeld(null, ['routingMode'], { routingMode: 'api' })).toEqual(['localLlm', 'brainConsolidation'])
  })

  it('nothing is held for a clean profile', () => {
    expect(onDeviceKeysHeld({ provider: 'anthropic' }, [], {})).toEqual([])
  })
})
