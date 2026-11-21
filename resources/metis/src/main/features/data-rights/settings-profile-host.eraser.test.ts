import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'

vi.mock('electron')

const userData = { dir: '' }

beforeEach(() => {
  userData.dir = mkdtempSync(join(tmpdir(), 'metis-profile-erase-'))
  ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData.dir : join(userData.dir, name)
  )
})

afterEach(() => {
  rmSync(userData.dir, { recursive: true, force: true })
})

describe('the real settings host clears the whole profile', () => {
  it('clears company, resume, job description, notes, the session name, and name and role', async () => {
    const { resetSettingsCacheForTests, setSettings, getSettings } = await import('../../store')
    const { encryptSecret } = await import('../../secrets')
    const { authStatus, completeSpeechAuthProfileReset } = await import('../../auth')
    const { createProductionDataRights } = await import('../../lifecycle/data-rights-host')
    resetSettingsCacheForTests()
    setSettings({
      profile: {
        name: 'Ada Example',
        role: 'Guide',
        company: 'Mantu',
        resume: 'A long resume',
        jobDescription: 'Build the copilot',
        notes: 'Private note'
      }
    })
    writeFileSync(
      join(userData.dir, 'auth-session.bin'),
      encryptSecret(
        JSON.stringify({
          email: 'ada@example.com',
          name: 'Ada Example',
          domain: 'example.com',
          tid: 't',
          at: Date.now()
        })
      ),
      { mode: 0o600 }
    )
    completeSpeechAuthProfileReset()
    expect(authStatus().name).toBe('Ada Example')
    const host = createProductionDataRights({
      artifacts: { clear: () => undefined },
      assistants: { list: async () => ({ ok: true, assistants: [] }) },
      userMemory: { list: async () => ({ status: 'ok', items: [], tombstones: 0 }) },
      dictionary: { dictionaryList: async () => ({ status: 'ok', entries: [] }) }
    }).host
    expect(host.clearSettingsProfile?.()).toBe(true)
    const profile = getSettings().profile
    expect(profile).toEqual({ name: '', role: '', company: '', resume: '', jobDescription: '', notes: '' })
    expect(authStatus().name ?? '').toBe('')
  })

  it('returns false when the session name cannot be cleared', async () => {
    const { resetSettingsCacheForTests, setSettings } = await import('../../store')
    const { encryptSecret } = await import('../../secrets')
    const { authStatus, completeSpeechAuthProfileReset } = await import('../../auth')
    const { createProductionDataRights } = await import('../../lifecycle/data-rights-host')
    resetSettingsCacheForTests()
    setSettings({ profile: { name: 'Ada Example', role: '', company: '', resume: '', jobDescription: '', notes: '' } })
    writeFileSync(
      join(userData.dir, 'auth-session.bin'),
      encryptSecret(
        JSON.stringify({
          email: 'ada@example.com',
          name: 'Ada Example',
          domain: 'example.com',
          tid: 't',
          at: Date.now()
        })
      ),
      { mode: 0o600 }
    )
    completeSpeechAuthProfileReset()
    expect(authStatus().name).toBe('Ada Example')
    chmodSync(userData.dir, 0o555)
    const host = createProductionDataRights({
      artifacts: { clear: () => undefined },
      assistants: { list: async () => ({ ok: true, assistants: [] }) },
      userMemory: { list: async () => ({ status: 'ok', items: [], tombstones: 0 }) },
      dictionary: { dictionaryList: async () => ({ status: 'ok', entries: [] }) }
    }).host
    try {
      expect(host.clearSettingsProfile?.()).toBe(false)
      expect(authStatus().name).toBe('Ada Example')
    } finally {
      chmodSync(userData.dir, 0o700)
    }
  })
})
