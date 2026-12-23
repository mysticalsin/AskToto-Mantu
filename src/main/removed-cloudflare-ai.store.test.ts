import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAllowedProviders, getSettings, resetAdminManagedCacheForTests, resetSettingsCacheForTests } from './store'

vi.mock('electron')

const ACCOUNT = '0123456789abcdef0123456789abcdef'
const BASE_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`

describe('a profile saved while Cloudflare AI existed', () => {
  let userData: string
  const write = (name: string, value: unknown): void => writeFileSync(join(userData, name), JSON.stringify(value))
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

  it('loads every other setting, keeps the rest of the fallback order and drops the Worker URL', () => {
    write('settings.json', {
      provider: 'cloudflare',
      providerFallbackOrder: ['cloudflare', 'openai', 'groq'],
      mode: 'interview',
      profile: { name: 'Acme', role: 'Analyst' },
      cloudflareBaseUrl: BASE_URL,
      cfAiGatewayId: 'acme-gw'
    })
    const s = getSettings() as unknown as Record<string, unknown>
    expect(s.provider).not.toBe('cloudflare')
    expect(s.providerFallbackOrder).toEqual(['openai', 'groq'])
    expect(s.mode).toBe('interview')
    expect((s.profile as { name: string }).name).toBe('Acme')
    expect(s.cloudflareBaseUrl ?? '').toBe('')
    // Cloud speech still needs the account: the id moves out of the dropped URL.
    expect(s.cloudflareAccountId).toBe(ACCOUNT)
    expect(s.cfAiGatewayId).toBe('acme-gw')
  })

  it('does the same for managed-config.json and its allowedProviders', () => {
    write('settings.json', { mode: 'interview' })
    write('managed-config.json', {
      provider: 'cloudflare',
      providerFallbackOrder: ['cloudflare', 'openai'],
      cloudflareBaseUrl: BASE_URL,
      allowedProviders: ['cloudflare', 'openai']
    })
    const s = getSettings()
    expect(s.mode).toBe('interview')
    expect(s.provider).not.toBe('cloudflare')
    expect(s.providerFallbackOrder).toEqual(['openai'])
    expect(s.cloudflareAccountId).toBe(ACCOUNT)
    expect(getAllowedProviders()).toEqual(['openai'])
  })

  it('never widens a policy that allowed only Cloudflare', () => {
    write('managed-config.json', { allowedProviders: ['cloudflare'] })
    expect(getAllowedProviders()).toEqual([])
  })

  it('allows no AI when the policy locked the provider to Cloudflare, never another vendor', () => {
    write('managed-config.json', { provider: 'cloudflare', locked: ['provider'] })
    write('settings.json', { provider: 'openai' })
    expect(getAllowedProviders()).toEqual([])
  })

  it('leaves an unlocked managed Cloudflare default open to the person', () => {
    write('managed-config.json', { provider: 'cloudflare' })
    expect(getAllowedProviders()).toBeNull()
  })

  it('does not rewrite the file just by reading it', () => {
    write('settings.json', { provider: 'cloudflare' })
    const before = readFileSync(join(userData, 'settings.json'))
    getSettings()
    expect(readFileSync(join(userData, 'settings.json')).equals(before)).toBe(true)
  })
})
