import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A new profile per run, so the key file, settings and provider keys are all first writes.
const profile = vi.hoisted(() => ({ dir: '', hold: (_to: string): boolean => false }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (profile.hold(to)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      actual.renameSync(from, to)
    }
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir, isPackaged: false, on: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showMessageBox: async () => undefined, showErrorBox: () => undefined }
}))

import { flushHeldWrites, forgetHeldWrite } from './infra/storage/held-writes'
import { clearApiKey, getApiKey, getSettings, setApiKey, setSettings } from './store'

const PLATFORM = process.platform
profile.dir = mkdtempSync(join(tmpdir(), 'held-profile-'))
process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
delete process.env.ANTHROPIC_API_KEY

beforeEach(() => {
  forgetHeldWrite()
  profile.hold = () => false
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: PLATFORM, configurable: true })
  rmSync(profile.dir, { recursive: true, force: true })
})

describe('settings and keys while Windows holds the files', () => {
  it('creates the key file through a brief hold', () => {
    let refusals = 2
    profile.hold = (to) => to.endsWith('secret-key.bin') && refusals-- > 0
    expect(() => setApiKey('openai', 'synthetic-key-openai')).not.toThrow()
    expect(getApiKey('openai')).toBe('synthetic-key-openai')
  })

  it('keeps a changed setting and key that cannot be written yet, then writes them', () => {
    profile.hold = () => true
    expect(setSettings({ onboardingDone: true }).onboardingDone).toBe(true)
    setApiKey('anthropic', 'synthetic-key-anthropic')
    expect(getSettings().onboardingDone).toBe(true)
    expect(getApiKey('anthropic')).toBe('synthetic-key-anthropic')
    profile.hold = () => false
    expect(flushHeldWrites()).toEqual([])
    expect(getSettings().onboardingDone).toBe(true)
  })

  it('does not write a key the person removed while it was still waiting', () => {
    profile.hold = () => true
    setApiKey('groq', 'synthetic-key-groq')
    clearApiKey('groq')
    profile.hold = () => false
    flushHeldWrites()
    expect(getApiKey('groq')).toBe('')
  })
})
