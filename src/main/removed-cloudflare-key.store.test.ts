import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { retireCloudflareAiKey } from './removed-cloudflare-key'
import {
  getApiKey,
  getSettings,
  resetAdminManagedCacheForTests,
  resetSettingsCacheForTests,
  setApiKey,
  setSettings
} from './store'

vi.mock('electron')

const TOKEN = 'acme-cloud-token-000000000000000000'

describe('the stored Cloudflare AI key', () => {
  let userData: string
  const keyFile = (): string => join(userData, 'key-cloudflare.bin')
  const reset = (): void => {
    resetSettingsCacheForTests()
    resetAdminManagedCacheForTests()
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

  it('is erased once', async () => {
    setApiKey('cloudflare', TOKEN)
    await retireCloudflareAiKey()
    expect(existsSync(keyFile())).toBe(false)
    expect(getApiKey('cloudflare')).toBe('')
  })

  it('runs once: a token saved afterwards is left alone', async () => {
    await retireCloudflareAiKey()
    setApiKey('cloudflare', TOKEN)
    await retireCloudflareAiKey()
    expect(getApiKey('cloudflare')).toBe(TOKEN)
  })

  const notice = (): unknown => (getSettings() as unknown as Record<string, unknown>).companyAiRemovedNotice

  it('tells a person who answered with it, and nobody who had chosen another provider', async () => {
    setApiKey('cloudflare', TOKEN)
    await retireCloudflareAiKey()
    expect(notice()).toBe(true)
    rmSync(userData, { recursive: true, force: true })
    mkdirSync(userData, { recursive: true })
    reset()
    setApiKey('cloudflare', TOKEN)
    setSettings({ provider: 'openai' })
    await retireCloudflareAiKey()
    expect(notice()).toBeFalsy()
  })

  it('tells a person whose key came from the environment', async () => {
    vi.stubEnv('METIS_PROXY_KEY', TOKEN)
    setApiKey('openai', 'sk-acme-000000000000000000000000')
    await retireCloudflareAiKey()
    vi.unstubAllEnvs()
    expect(notice()).toBe(true)
  })

  it('tells a person whose only connected CLI the organization does not allow', async () => {
    setApiKey('cloudflare', TOKEN)
    setSettings({ cliConnected: { 'claude-cli': true } })
    writeFileSync(join(userData, 'managed-config.json'), JSON.stringify({ allowedProviders: ['openai'] }))
    reset()
    await retireCloudflareAiKey()
    expect(notice()).toBe(true)
  })

  it('is kept where cloud speech reads it', async () => {
    setApiKey('cloudflare', TOKEN)
    setSettings({ cloudSttProvider: 'cloudflare-nova3' })
    await retireCloudflareAiKey()
    expect(getApiKey('cloudflare')).toBe(TOKEN)
  })

  it('is kept for a managed cloud-only profile, which defaults to that speech route', async () => {
    setApiKey('cloudflare', TOKEN)
    writeFileSync(
      join(userData, 'managed-config.json'),
      JSON.stringify({ enterpriseLive: { managed: true, inferenceMode: 'CLOUD_ONLY' } })
    )
    reset()
    await retireCloudflareAiKey()
    expect(getApiKey('cloudflare')).toBe(TOKEN)
  })

  it('waits for the next launch when settings cannot be read', async () => {
    setApiKey('cloudflare', TOKEN)
    mkdirSync(join(userData, 'settings.json'))
    reset()
    await retireCloudflareAiKey()
    expect(existsSync(keyFile())).toBe(true)
  })
})
