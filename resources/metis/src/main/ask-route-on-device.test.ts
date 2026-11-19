import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { onDeviceOffPatch } from '@shared/on-device-exit'
import { planAsk, type AskPlanInput } from './ask-route'
import { clearApiKey, getSettings, setApiKey, setSettings } from './store'
import {
  ON_DEVICE_CHOICES,
  writeStoredProfile,
  type OnDeviceChoice
} from './brain/__fixtures__/stored-on-device-profile'

vi.mock('electron')

/**
 * Stop, Summarize, the import recap and live suggest all carry the transcript to a provider. A profile that chose
 * on-device processing must get none of them, even with a Company AI key present. The guard sits in planAsk,
 * which askStart calls after its last await and immediately before it opens a provider stream.
 */
const MODES_WITH_TRANSCRIPT = ['summary', 'recap', 'suggest'] as const

const settings = (): AskPlanInput['settings'] =>
  ({
    thinkingMode: 'auto',
    cliConnected: {},
    routingMode: 'auto',
    localLlm: { enabled: false, fallback: false, useFor: {} }
  }) as unknown as AskPlanInput['settings']

const plan = (mode: AskPlanInput['req']['mode']): ReturnType<typeof planAsk> =>
  planAsk({
    req: { id: 'a', mode, prompt: 'Summarise the meeting', history: [] } as unknown as AskPlanInput['req'],
    settings: settings(),
    allowed: null,
    orgAllowed: null,
    policy: null,
    metrics: { increment: () => {} }
  })

describe('planAsk refuses transcript asks for a profile that chose on-device processing', () => {
  let userData: string
  const choices = Object.keys(ON_DEVICE_CHOICES) as OnDeviceChoice[]

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-ask-on-device-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const provider of PROVIDER_IDS) clearApiKey(provider)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setApiKey('anthropic', 'fake-anthropic-key')
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.unstubAllEnvs()
  })

  it.each(
    choices.flatMap((choice) => MODES_WITH_TRANSCRIPT.map((mode) => [choice, mode] as const))
  )('a stored %s profile with a cloud key: %s is refused with the on-device copy', (choice, mode) => {
    writeStoredProfile(userData, { provider: 'anthropic', ...ON_DEVICE_CHOICES[choice] })

    expect(plan(mode).unavailable).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('an ordinary profile is not refused', () => {
    for (const mode of MODES_WITH_TRANSCRIPT) expect(plan(mode).unavailable).toBeNull()
  })

  it('reads the stored choice at plan time, so a choice made after an earlier ask still refuses the next one', () => {
    expect(plan('summary').unavailable).toBeNull()

    writeStoredProfile(userData, { provider: 'anthropic', ...ON_DEVICE_CHOICES['local routing'] })

    expect(plan('summary').unavailable).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
  })

  it('the Company AI switch ends the refusal', () => {
    writeStoredProfile(userData, { provider: 'anthropic', ...ON_DEVICE_CHOICES['local summaries'] })
    expect(plan('suggest').unavailable).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)

    setSettings(onDeviceOffPatch(getSettings()))

    for (const mode of MODES_WITH_TRANSCRIPT) expect(plan(mode).unavailable).toBeNull()
  })
})
