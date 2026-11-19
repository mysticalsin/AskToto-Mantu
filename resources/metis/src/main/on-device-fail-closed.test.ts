import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { clearApiKey, getSettings } from './store'
import { pickImportRecapCandidates } from './import-recap'
import type { BackgroundRouteDeps } from './llm/background-route'
import { pickIntelligencePassCandidates } from './brain/intelligence-pass-route'
import { startIntelligencePass } from './brain/intelligence-pass'
import { useStorageForTests } from './infra/storage/meetings-storage'
import { settleBrainWritesForTests } from './test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './brain/__fixtures__/speech-read-policy'
import {
  ON_DEVICE_CHOICES,
  writeStoredProfile,
  type OnDeviceChoice
} from './brain/__fixtures__/stored-on-device-profile'

vi.mock('electron')

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('./llm', () => ({ createStream: createStreamMock }))

describe('background LLM jobs fail closed for a profile that chose on-device processing', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy = (): void => {}
  const choices = Object.keys(ON_DEVICE_CHOICES) as OnDeviceChoice[]

  const storeProfile = (choice: OnDeviceChoice | null): void => {
    writeStoredProfile(userData, {
      meetingsFolder,
      provider: 'claude-cli',
      cliConnected: { 'claude-cli': true },
      ...(choice ? ON_DEVICE_CHOICES[choice] : {})
    })
  }
  // The company route with no Operator link: only the connected CLI can be a candidate.
  const gate: BackgroundRouteDeps = {
    getAllowedProviders: () => null,
    operatorFundedProviders: () => [],
    operatorAskTransport: () => null
  }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-on-device-closed-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-on-device-closed-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const provider of PROVIDER_IDS) clearApiKey(provider)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    writeFileSync(join(meetingsFolder, 'one.md'), '---\ndate: 2026-08-01\n---\nAcme renewal.', 'utf8')
    createStreamMock.mockReset()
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

  it('control: without an on-device choice the connected CLI is a candidate on both routes', () => {
    storeProfile(null)

    expect(pickIntelligencePassCandidates(getSettings()).map((c) => c.provider)).toEqual(['claude-cli'])
    expect(pickImportRecapCandidates(getSettings(), gate).map((c) => c.provider)).toEqual(['claude-cli'])
  })

  it.each(choices)('the intelligence pass has no candidate for a stored choice of %s', (choice) => {
    storeProfile(choice)

    expect(pickIntelligencePassCandidates(getSettings())).toEqual([])
  })

  it.each(choices)('the import recap has no candidate for a stored choice of %s', (choice) => {
    storeProfile(choice)

    expect(pickImportRecapCandidates(getSettings(), gate)).toEqual([])
  })

  it('Update Intelligence says plainly why nothing was indexed and calls no provider', async () => {
    storeProfile('local routing')

    const result = await startIntelligencePass()

    expect(result).toEqual({ queued: 0, error: LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE })
    expect(createStreamMock).not.toHaveBeenCalled()
  })

  it('the refusal copy is the one the product promised', () => {
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).toBe(
      'On-device processing is no longer available, so Métis will not index these meetings. Use Company AI instead in Settings.'
    )
  })

  it('an unreadable profile refuses rather than uploading', () => {
    writeFileSync(join(userData, 'settings.json'), '{ not json', 'utf8')

    expect(pickIntelligencePassCandidates(getSettings())).toEqual([])
  })
})
