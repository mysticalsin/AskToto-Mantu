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

  it('still round-trips the Dust token', async () => {
    const store = await import('./store')
    store.setApiKey('dust', 'dust-workspace-token')
    expect(store.getApiKey('dust')).toBe('dust-workspace-token')
    expect(store.hasApiKey('dust')).toBe(true)
  })
})
