import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AskStart } from '@shared/ipc'
import { planAsk } from './ask-route'
import {
  getSettings,
  resetAdminManagedCacheForTests,
  resetSettingsCacheForTests,
  setApiKey,
  setSettings
} from './store'
import { decryptSecret } from './secrets'
import { registerFleetPolicy } from './settings-origin'

vi.mock('electron')

/** A fleet model policy that approves one provider for chat, or none published. */
const fleet = { only: null as string | null }
registerFleetPolicy({
  current: () => fleet.only,
  narrow: (_settings, allowed) =>
    fleet.only === null ? allowed : [fleet.only].filter((p) => !allowed || allowed.includes(p))
})

const ENC = Buffer.from('ATKENC2\n')

describe('the provider of a profile that never chose one', () => {
  let userData: string
  const reset = (): void => {
    resetSettingsCacheForTests()
    resetAdminManagedCacheForTests()
  }
  const persisted = (): Record<string, unknown> => {
    const path = join(userData, 'settings.json')
    if (!existsSync(path)) return {}
    const buf = readFileSync(path)
    return JSON.parse(buf.subarray(0, ENC.length).equals(ENC) ? decryptSecret(buf.subarray(ENC.length)) : String(buf))
  }

  beforeEach(() => {
    fleet.only = null
    // A profile of its own: the mocked userData is one folder for the whole run, written by other files meanwhile.
    userData = mkdtempSync(join(tmpdir(), 'metis-first-ready-'))
    vi.mocked(app.getPath).mockImplementation((name) => (name === 'userData' ? userData : join(userData, name)))
    reset()
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    reset()
  })

  it('is the placeholder default when nothing is ready, and is never Cloudflare', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('anthropic')
    expect(getSettings().provider).toBe(DEFAULT_SETTINGS.provider)
  })

  it('follows the first stored key without writing the choice to disk', () => {
    setApiKey('groq', 'gsk_acme_test_key_000000000000')
    expect(getSettings().provider).toBe('groq')
    setSettings({ mode: 'interview' })
    expect(persisted()).not.toHaveProperty('provider')
  })

  it('prefers a connected CLI over a stored key', () => {
    setApiKey('openai', 'sk-acme-test-key-000000000000')
    setSettings({ cliConnected: { 'codex-cli': true } })
    expect(getSettings().provider).toBe('codex-cli')
  })

  it('never picks Dust by itself, and keeps a Dust the person chose', () => {
    setApiKey('dust', 'sk-acme-dust-key-000000000000')
    setSettings({ dustWorkspaceId: 'acme' })
    expect(getSettings().provider).toBe(DEFAULT_SETTINGS.provider)
    setSettings({ provider: 'dust' })
    expect(getSettings().provider).toBe('dust')
  })

  it('follows the saved fallback order before the registry order', () => {
    setApiKey('anthropic', 'sk-ant-acme-test-key-000000000000')
    setApiKey('openai', 'sk-acme-test-key-000000000000')
    setSettings({ providerFallbackOrder: ['openai', 'anthropic'] })
    expect(getSettings().provider).toBe('openai')
  })

  it('stays inside the fleet model policy, also when that policy arrives after the first read', () => {
    setApiKey('anthropic', 'sk-ant-acme-test-key-000000000000')
    setApiKey('openai', 'sk-acme-test-key-000000000000')
    expect(getSettings().provider).toBe('anthropic')
    fleet.only = 'openai'
    expect(getSettings().provider).toBe('openai')
  })

  it('picks no other vendor while the saved settings cannot be read, and Ask says why', () => {
    setApiKey('openai', 'sk-acme-test-key-000000000000')
    mkdirSync(join(userData, 'settings.json'))
    reset()
    const settings = getSettings()
    expect(settings.provider).toBe(DEFAULT_SETTINGS.provider)
    const req = { id: 'a', mode: 'answer', prompt: 'hello' } as unknown as AskStart
    const plan = planAsk({
      req,
      settings,
      allowed: null,
      orgAllowed: null,
      policy: null,
      metrics: { increment: () => {} }
    })
    expect(plan.unavailable).toMatch(/cannot read your saved settings/)
  })

  it('leaves a saved choice alone, and a profile that chose Cloudflare counts as never having chosen', () => {
    setApiKey('groq', 'gsk_acme_test_key_000000000000')
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'mistral' }))
    reset()
    expect(getSettings().provider).toBe('mistral')
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ provider: 'cloudflare' }))
    reset()
    expect(getSettings().provider).toBe('groq')
  })

  it('stays inside the organisation allowlist', () => {
    setApiKey('openai', 'sk-acme-test-key-000000000000')
    setApiKey('groq', 'gsk_acme_test_key_000000000000')
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: ['groq'] }))
    reset()
    expect(getSettings().provider).toBe('groq')
  })
})
