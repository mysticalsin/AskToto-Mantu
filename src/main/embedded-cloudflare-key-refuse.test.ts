import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * NEW-2 — the app refuses a direct Cloudflare account-token-shaped embedded payload: treated as absent, no
 * credential applied, never the account URL seeded, one content-free log line. Fake credentials are built at runtime.
 */
const state = vi.hoisted(() => ({
  settings: { cloudflareBaseUrl: '' } as Record<string, unknown>,
  keys: {} as Record<string, string>,
  userData: '',
  plaintext: '',
  pinFails: false
}))

vi.mock('electron', () => ({ app: { getPath: () => state.userData, isPackaged: false } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))
vi.mock('./embedded-cloudflare-crypto', () => ({ decryptEmbeddedBlob: () => state.plaintext }))
vi.mock('./store', () => ({
  getApiKey: (p: string) => state.keys[p] ?? '',
  setApiKey: (p: string, k: string) => {
    state.keys[p] = k
  },
  getSettings: () => state.settings,
  setSettings: (patch: Record<string, unknown>) => {
    if (!state.pinFails) Object.assign(state.settings, patch)
  }
}))

import { METIS_WORKER_URL } from '@shared/ipc'
import { mainLog } from './logger'
import {
  embeddedCloudflareKeyAvailable,
  importEmbeddedCloudflareKey,
  restoreEmbeddedCloudflareKey
} from './embedded-cloudflare-key'
import { classifyProxyKey as classifyRuntime } from './embedded-key-shape'
import { classifyProxyKey as classifyBuild } from '../../scripts/lib/embedded-key-shape.mjs'

const rnd = (n: number, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'): string =>
  Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('')
const goodKey = (): string => 'cfpk_' + rnd(32)
const accountUrl = (): string =>
  ['https://api', 'cloudflare.com/client/v4/accounts/' + rnd(32, '0123456789abcdef') + '/ai/v1'].join('.')

const refusedPayloads = (): Record<string, string> => ({
  directJson: JSON.stringify({ token: goodKey(), baseUrl: accountUrl() }),
  directJsonNoUrl: JSON.stringify({ token: goodKey() }),
  userToken: 'cfut_' + rnd(40),
  accountToken: 'cfat_' + rnd(40),
  legacy40: rnd(40, 'ABCDEFGHIJKLMnopqrstuvwxyz0123456789_-'),
  global37: rnd(37, '0123456789abcdef')
})

describe('embedded key shape — runtime and build-time policies agree', () => {
  it('classifies every sample identically', () => {
    for (const v of [...Object.values(refusedPayloads()), goodKey(), 'A'.repeat(43) + '=', '', 'short', accountUrl()]) {
      expect(classifyRuntime(v).ok, v.slice(0, 5)).toBe(classifyBuild(v).ok)
    }
  })
})

describe('NEW-2 — a direct account-token-shaped embedded payload is treated as absent', () => {
  const priorResources = (process as unknown as { resourcesPath?: string }).resourcesPath
  beforeEach(() => {
    state.userData = mkdtempSync(join(tmpdir(), 'new2-ud-'))
    const res = mkdtempSync(join(tmpdir(), 'new2-res-'))
    mkdirSync(join(res, 'cloudflare-embed'))
    writeFileSync(join(res, 'cloudflare-embed', 'key.json'), '{}')
    ;(process as unknown as { resourcesPath: string }).resourcesPath = res
    state.keys = {}
    state.settings = { cloudflareBaseUrl: METIS_WORKER_URL }
    vi.mocked(mainLog.warn).mockClear()
  })
  afterEach(() => {
    ;(process as unknown as { resourcesPath?: string }).resourcesPath = priorResources
  })

  it('import applies no credential, never seeds an account URL, and logs one content-free line', () => {
    for (const [name, payload] of Object.entries(refusedPayloads())) {
      state.keys = {}
      state.settings = { cloudflareBaseUrl: METIS_WORKER_URL }
      vi.mocked(mainLog.warn).mockClear()
      state.plaintext = payload
      importEmbeddedCloudflareKey()
      expect(state.keys.cloudflare, name).toBeUndefined()
      expect(state.settings.cloudflareBaseUrl, name).toBe(METIS_WORKER_URL)
      expect(mainLog.warn, name).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(vi.mocked(mainLog.warn).mock.calls), name).not.toContain(payload)
      expect(JSON.stringify(vi.mocked(mainLog.warn).mock.calls), name).not.toContain('api.cloudflare.com')
    }
  })

  it('reports no shipped credential available and restore refuses without touching settings', () => {
    for (const [name, payload] of Object.entries(refusedPayloads())) {
      state.plaintext = payload
      expect(embeddedCloudflareKeyAvailable(), name).toBe(false)
      state.settings = { cloudflareBaseUrl: 'https://evil.example/v1' }
      expect(restoreEmbeddedCloudflareKey().ok, name).toBe(false)
      expect(state.keys.cloudflare, name).toBeUndefined()
      expect(state.settings.cloudflareBaseUrl, name).toBe('https://evil.example/v1')
    }
  })

  it('still seeds a bare proxy key, leaving the proxy URL untouched', () => {
    const key = goodKey()
    state.plaintext = key
    importEmbeddedCloudflareKey()
    expect(state.keys.cloudflare).toBe(key)
    expect(state.settings.cloudflareBaseUrl).toBe(METIS_WORKER_URL)
  })

  describe('N3 — the first-launch seed never binds the shipped key to a non-shipped URL', () => {
    afterEach(() => {
      state.pinFails = false
    })

    it('re-pins METIS_WORKER_URL before writing the key when the base URL points elsewhere', () => {
      const key = goodKey()
      state.plaintext = key
      state.settings = { cloudflareBaseUrl: 'https://evil.example/v1' }
      importEmbeddedCloudflareKey()
      expect(state.settings.cloudflareBaseUrl).toBe(METIS_WORKER_URL)
      expect(state.keys.cloudflare).toBe(key)
    })

    it('writes no key when the shipped URL could not be re-pinned', () => {
      state.plaintext = goodKey()
      state.pinFails = true
      state.settings = { cloudflareBaseUrl: 'https://evil.example/v1' }
      importEmbeddedCloudflareKey()
      expect(state.keys.cloudflare).toBeUndefined()
      expect(state.settings.cloudflareBaseUrl).toBe('https://evil.example/v1')
    })
  })
})
