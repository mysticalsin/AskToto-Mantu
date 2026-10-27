import { describe, expect, it, vi } from 'vitest'
import { applySettingsSetGuards } from './settings-set-guards'

const cur = {
  customBaseUrl: 'https://custom.example.com/v1',
  cloudflareBaseUrl: 'https://cf.example.com/v1',
  dustBaseUrl: 'https://dust.tt',
  meetingsFolder: '/safe/meetings'
}

describe('applySettingsSetGuards', () => {
  it.each([
    ['customBaseUrl', 'custom'],
    ['cloudflareBaseUrl', 'cloudflare'],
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
