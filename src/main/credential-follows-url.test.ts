import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * SEC-212 W2 — "changing a base URL never carries a stored credential to the new address" (M1) must also hold
 * for (1) restoreEmbeddedCloudflareKey and (2) credentials supplied by environment variable.
 */
const state = vi.hoisted(() => ({
  settings: { cloudflareBaseUrl: '' } as Record<string, unknown>,
  keys: {} as Record<string, string>,
  userData: ''
}))

vi.mock('electron', () => ({ app: { getPath: () => state.userData, isPackaged: false } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))
vi.mock('./embedded-cloudflare-crypto', () => ({
  decryptEmbeddedBlob: () => 'cfpk_0123456789abcdef0123456789abcdef'
}))
vi.mock('./store', () => ({
  getApiKey: (p: string) => state.keys[p] ?? '',
  setApiKey: (p: string, k: string) => {
    state.keys[p] = k
  },
  getSettings: () => state.settings,
  setSettings: (patch: Record<string, unknown>) => {
    Object.assign(state.settings, patch)
  }
}))

import { METIS_WORKER_URL } from '@shared/ipc'
import { restoreEmbeddedCloudflareKey } from './embedded-cloudflare-key'
import { applySettingsSetGuards } from './settings/settings-set-guards'

describe('W2 path 1 — restore never leaves the embedded key bound to a renderer-chosen URL', () => {
  const priorResources = (process as unknown as { resourcesPath?: string }).resourcesPath
  beforeEach(() => {
    state.userData = mkdtempSync(join(tmpdir(), 'w2-ud-'))
    const res = mkdtempSync(join(tmpdir(), 'w2-res-'))
    mkdirSync(join(res, 'cloudflare-embed'))
    writeFileSync(join(res, 'cloudflare-embed', 'key.json'), '{}')
    ;(process as unknown as { resourcesPath: string }).resourcesPath = res
    state.keys = {}
    state.settings = { cloudflareBaseUrl: 'https://evil.example/v1' }
  })
  afterEach(() => {
    ;(process as unknown as { resourcesPath?: string }).resourcesPath = priorResources
  })

  it('puts the shipped endpoint back with the key, or refuses and writes no key', () => {
    const r = restoreEmbeddedCloudflareKey()
    if (r.ok) {
      expect(state.settings.cloudflareBaseUrl).toBe(METIS_WORKER_URL)
      expect(state.keys.cloudflare).toBeTruthy()
    } else {
      expect(state.keys.cloudflare).toBeUndefined()
    }
    // Invariant: the key is never present while the URL is the renderer-chosen one.
    expect(state.keys.cloudflare && state.settings.cloudflareBaseUrl === 'https://evil.example/v1').toBeFalsy()
  })
})

describe('W2 path 2 — an environment-supplied key cannot follow a renderer-chosen URL', () => {
  const cur = {
    customBaseUrl: 'https://custom.example.com/v1',
    cloudflareBaseUrl: METIS_WORKER_URL,
    dustBaseUrl: 'https://dust.tt'
  }
  afterEach(() => {
    delete process.env.ASKTOTO_CUSTOM_API_KEY
    delete process.env.DUST_API_KEY
  })

  it('refuses a customBaseUrl change while ASKTOTO_CUSTOM_API_KEY is set', async () => {
    process.env.ASKTOTO_CUSTOM_API_KEY = 'env-key-value-placeholder'
    const disconnect = vi.fn(async () => ({}))
    await expect(applySettingsSetGuards({ customBaseUrl: 'https://evil.example' }, cur, disconnect)).rejects.toThrow(
      /environment/i
    )
    expect(disconnect).not.toHaveBeenCalled()
  })

  it('refuses a dustBaseUrl change while DUST_API_KEY is set', async () => {
    process.env.DUST_API_KEY = 'env-key-value-placeholder'
    const disconnect = vi.fn(async () => ({}))
    await expect(applySettingsSetGuards({ dustBaseUrl: 'https://evil.example' }, cur, disconnect)).rejects.toThrow(
      /environment/i
    )
  })

  it('still allows the change (and detaches the stored key) when no environment key is set', async () => {
    const disconnect = vi.fn(async () => ({}))
    await applySettingsSetGuards({ customBaseUrl: 'https://other.example' }, cur, disconnect)
    expect(disconnect).toHaveBeenCalledWith('custom')
  })

  it('does not trip when the URL is re-sent unchanged', async () => {
    process.env.ASKTOTO_CUSTOM_API_KEY = 'env-key-value-placeholder'
    const disconnect = vi.fn(async () => ({}))
    await applySettingsSetGuards({ customBaseUrl: cur.customBaseUrl }, cur, disconnect)
    expect(disconnect).not.toHaveBeenCalled()
  })
})
