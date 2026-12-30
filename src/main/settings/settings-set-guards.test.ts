import { describe, expect, it, vi } from 'vitest'
import { applySettingsSetGuards } from './settings-set-guards'

const cur = {
  customBaseUrl: 'https://custom.example.com/v1',
  dustBaseUrl: 'https://dust.tt',
  meetingsFolder: '/safe/meetings'
}

describe('applySettingsSetGuards', () => {
  it.each([
    ['customBaseUrl', 'custom'],
    ['dustBaseUrl', 'dust']
  ] as const)('clears the %s credential when the URL changes', async (key, provider) => {
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    const p: Record<string, unknown> = { [key]: 'https://attacker.example.net' }
    await applySettingsSetGuards(p, cur, disconnect)
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalledWith(provider)
  })

  it('keeps credentials when a URL is re-sent unchanged', async () => {
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    await applySettingsSetGuards({ ...cur }, cur, disconnect)
    expect(disconnect).not.toHaveBeenCalled()
  })

  it('refuses meetingsFolder through settings:set but keeps other keys', async () => {
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    const p: Record<string, unknown> = { meetingsFolder: '/attacker', launchAtLogin: true }
    await applySettingsSetGuards(p, cur, disconnect)
    expect('meetingsFolder' in p).toBe(false)
    expect(p.launchAtLogin).toBe(true)
  })

  it('refuses licenseServerUrl through settings:set so the stored licence key cannot be redirected (SEC-A3-N2)', async () => {
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    const p: Record<string, unknown> = { licenseServerUrl: 'https://evil.example', launchAtLogin: true }
    await applySettingsSetGuards(p, { ...cur, licenseServerUrl: 'https://lic.acme', licenseKey: 'K' }, disconnect)
    expect('licenseServerUrl' in p).toBe(false)
    expect(p.launchAtLogin).toBe(true)
  })

  it('refuses a vault folder that is not there, with a sentence, and keeps a real one or none', async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    const dir = mkdtempSync(join(tmpdir(), 'metis-vault-'))
    try {
      const file = join(dir, 'note.md')
      writeFileSync(file, 'x')
      for (const bad of [join(dir, 'missing'), file, 'not a folder at all']) {
        // Saved before or typed now: it is not called saved.
        const guarded = applySettingsSetGuards(
          { monidVaultSyncFolder: bad },
          { ...cur, monidVaultSyncFolder: bad },
          disconnect
        )
        await expect(guarded).rejects.toThrow('find that folder')
      }
      for (const good of [dir, '']) {
        const p: Record<string, unknown> = { monidVaultSyncFolder: good }
        await applySettingsSetGuards(p, cur, disconnect)
        expect(p.monidVaultSyncFolder).toBe(good)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a folder written from the home folder, which the sync also reads that way', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join, basename } = await import('node:path')
    const disconnect = vi.fn(async () => ({ dustRefreshRemoved: true }))
    const home = mkdtempSync(join(tmpdir(), 'metis-home-'))
    const dir = mkdtempSync(join(home, 'vault-'))
    // What homedir() reads: HOME on macOS and Linux, USERPROFILE on Windows.
    const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    Object.assign(process.env, { HOME: home, USERPROFILE: home })
    try {
      const typed = `~/${basename(dir)}`
      const p: Record<string, unknown> = { monidVaultSyncFolder: typed }
      await applySettingsSetGuards(p, cur, disconnect)
      expect(p.monidVaultSyncFolder).toBe(typed)
      await expect(
        applySettingsSetGuards({ monidVaultSyncFolder: `${typed}/missing` }, cur, disconnect)
      ).rejects.toThrow('find that folder')
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('leaves the picker flow (main-side setSettings) untouched', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../ipc/workspace-ipc.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/setSettings\(\{ meetingsFolder: picked \}\)/)
    expect(src).not.toMatch(/applySettingsSetGuards/)
  })

  it('is wired into the settings:set handler in index.ts', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../index.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/await applySettingsSetGuards\(p, cur, disconnectProvider\)/)
  })
})
