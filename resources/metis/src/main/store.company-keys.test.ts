import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

let userData: string

beforeEach(async () => {
  vi.resetModules()
  userData = mkdtempSync(join(tmpdir(), 'metis-company-keys-'))
  const electron = await import('electron')
  ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData : join(userData, name)
  )
  vi.mocked(electron.safeStorage.isEncryptionAvailable).mockReturnValue(true)
  delete process.env.ASKTOTO_LOCAL_KEYSTORE
  delete process.env.OPENAI_API_KEY
  delete process.env.DUST_API_KEY
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(userData, { recursive: true, force: true })
})

describe('getApiKey in the company app', () => {
  it('returns nothing for a stored personal key and reports it as absent', async () => {
    const store = await import('./store')
    store.setApiKey('openai', 'sk-personal-key')
    expect(existsSync(join(userData, 'key-openai.bin'))).toBe(true)
    expect(store.getApiKey('openai')).toBe('')
    expect(store.hasApiKey('openai')).toBe(false)
  })

  it('ignores the provider environment variable too', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-from-the-environment')
    const store = await import('./store')
    expect(store.getApiKey('openai')).toBe('')
    expect(store.hasApiKey('openai')).toBe(false)
  })

  it('keeps the direct speech token readable while the Cloudflare LLM key stays refused', async () => {
    const store = await import('./store')
    store.setApiKey('cloudflare', 'cf-speech-token')
    expect(store.getApiKey('cloudflare')).toBe('')
    expect(store.hasApiKey('cloudflare')).toBe(false)
    expect(store.getCloudSttToken()).toBe('cf-speech-token')
  })

  it('lists only allowed providers as set by an environment variable', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-from-the-environment')
    vi.stubEnv('DUST_API_KEY', 'dust-from-the-environment')
    const store = await import('./store')
    const listed = store.getEnvKeyProviders()
    expect(listed).not.toContain('openai')
    expect(listed).toContain('dust')
  })

  it('still round-trips the Dust token', async () => {
    const store = await import('./store')
    store.setApiKey('dust', 'dust-workspace-token')
    expect(store.getApiKey('dust')).toBe('dust-workspace-token')
    expect(store.hasApiKey('dust')).toBe(true)
  })
})
