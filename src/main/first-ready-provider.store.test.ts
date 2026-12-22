import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import {
  getSettings,
  resetAdminManagedCacheForTests,
  resetSettingsCacheForTests,
  setApiKey,
  setSettings
} from './store'
import { decryptSecret } from './secrets'

vi.mock('electron')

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
    userData = app.getPath('userData')
    rmSync(userData, { recursive: true, force: true })
    mkdirSync(userData, { recursive: true })
    reset()
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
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

  it('uses Dust when it is fully set up and nothing else is', () => {
    setApiKey('dust', 'sk-acme-dust-key-000000000000')
    setSettings({ dustWorkspaceId: 'acme' })
    expect(getSettings().provider).toBe('dust')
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
