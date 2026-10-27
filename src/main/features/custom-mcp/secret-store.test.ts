import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createCustomMcpSecretStore,
  selectSecretBackend,
  type SecretBackend,
  type SecretStoreSafeStorage
} from './secret-store'

const ID = `cmcp-${'a'.repeat(24)}`
const CANARY = 'synthetic-cmcp-canary-secret-value'

function fakeBackend() {
  const values = new Map<string, string>()
  const calls: string[] = []
  const backend: SecretBackend = {
    set: (id, v) => {
      calls.push(`set:${id}`)
      values.set(id, v)
    },
    get: (id) => values.get(id) ?? '',
    clear: (id) => {
      calls.push(`clear:${id}`)
      return values.delete(id) || true
    }
  }
  return { backend, values, calls }
}

const safe = (available: boolean): SecretStoreSafeStorage & { encrypted: number } => {
  const s = {
    encrypted: 0,
    isEncryptionAvailable: () => available,
    encryptString: (v: string) => {
      s.encrypted += 1
      return Buffer.from(`enc:${v}`)
    }
  }
  return s
}

describe('custom MCP secret store seams (platform + safeStorage injected)', () => {
  it.each([
    ['win32', true, true, 'os-keystore'], // DPAPI through Electron safeStorage
    ['win32', true, false, 'unavailable'],
    // macOS never uses safeStorage (boot-blocking prompt on ad-hoc builds): the AES-GCM file backend, whose master key
    // lives in the login Keychain via /usr/bin/security (SEC-T-H4).
    ['darwin', true, true, 'file-aes'],
    ['darwin', true, false, 'file-aes'],
    ['win32', false, true, 'file-aes'], // dev / unpackaged
    ['darwin', false, false, 'file-aes'],
    ['linux', true, false, 'file-aes']
  ] as const)('platform %s packaged=%s encryption=%s selects %s', (platform, isPackaged, available, expected) => {
    expect(selectSecretBackend({ platform, isPackaged, safeStorage: safe(available) })).toBe(expected)
  })

  it('an explicit local-keystore override is a file backend off Windows, never silently an OS store claim', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(selectSecretBackend({ platform, isPackaged: true, safeStorage: safe(true), localKeystore: true })).toBe(
        'file-aes'
      )
    }
    expect(
      selectSecretBackend({ platform: 'win32', isPackaged: false, safeStorage: safe(true), localKeystore: true })
    ).toBe('file-aes')
  })

  // CAP-30 F10: the ASKTOTO_LOCAL_KEYSTORE override must never downgrade a packaged Windows build from DPAPI.
  it('packaged win32 with the local-keystore override is refused, never file-aes', () => {
    for (const available of [true, false]) {
      expect(
        selectSecretBackend({ platform: 'win32', isPackaged: true, safeStorage: safe(available), localKeystore: true })
      ).toBe('unavailable')
    }
    const { backend, calls } = fakeBackend()
    const store = createCustomMcpSecretStore({
      platform: 'win32',
      isPackaged: true,
      localKeystore: true,
      safeStorage: safe(true),
      backend
    })
    expect(() => store.set(ID, CANARY)).toThrow()
    expect(calls).toEqual([])
  })

  it('a throwing safeStorage probe counts as unavailable on win32/darwin packaged', () => {
    const throwing = {
      isEncryptionAvailable: () => {
        throw new Error('not ready')
      },
      encryptString: () => Buffer.alloc(0)
    }
    expect(selectSecretBackend({ platform: 'win32', isPackaged: true, safeStorage: throwing })).toBe('unavailable')
  })

  it('refuses to store when OS encryption is unavailable: nothing reaches the backend and the error has no secret', () => {
    const { backend, values, calls } = fakeBackend()
    const store = createCustomMcpSecretStore({
      platform: 'win32',
      isPackaged: true,
      safeStorage: safe(false),
      backend
    })
    let message = ''
    try {
      store.set(ID, CANARY)
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toMatch(/encryption is unavailable/i)
    expect(message).not.toContain(CANARY)
    expect(values.size).toBe(0)
    expect(calls).toEqual([])
    expect(store.has(ID)).toBe(false)
  })

  it('on win32 packaged it probes DPAPI through safeStorage and stores', () => {
    const { backend, values } = fakeBackend()
    const ss = safe(true)
    const store = createCustomMcpSecretStore({ platform: 'win32', isPackaged: true, safeStorage: ss, backend })
    store.set(ID, CANARY)
    expect(ss.encrypted).toBe(1) // encryptString round-trip probe ran on the injected safeStorage
    expect(values.get(ID)).toBe(CANARY)
    expect(store.get(ID)).toBe(CANARY)
    expect(store.has(ID)).toBe(true)
    expect(store.backend()).toBe('os-keystore')
  })

  describe('macOS production path makes zero safeStorage calls [REVIEW-D-P2-1]', () => {
    const spy = () => {
      const calls: string[] = []
      const ss: SecretStoreSafeStorage = {
        isEncryptionAvailable: () => {
          calls.push('isEncryptionAvailable')
          return true
        },
        encryptString: (v) => {
          calls.push('encryptString')
          return Buffer.from(v)
        }
      }
      return { ss, calls }
    }

    it.each([
      ['ASKTOTO_LOCAL_KEYSTORE forced (what index.ts does on darwin)', true],
      ['the flag removed later', false]
    ] as const)('packaged darwin, %s: set/get/has/clear never touch safeStorage', (_name, localKeystore) => {
      const { backend, values, calls: backendCalls } = fakeBackend()
      const { ss, calls } = spy()
      const store = createCustomMcpSecretStore({
        platform: 'darwin',
        isPackaged: true,
        localKeystore,
        safeStorage: ss,
        backend
      })
      expect(store.backend()).toBe('file-aes')
      store.set(ID, CANARY)
      expect(store.get(ID)).toBe(CANARY)
      expect(store.has(ID)).toBe(true)
      store.clear(ID)
      expect(calls).toEqual([])
      expect(backendCalls).toEqual([`set:${ID}`, `clear:${ID}`])
      expect(values.size).toBe(0)
    })
  })

  it('a safeStorage whose encryptString throws is a refusal too', () => {
    const { backend, values } = fakeBackend()
    const ss = {
      isEncryptionAvailable: () => true,
      encryptString: () => {
        throw new Error('dpapi failure')
      }
    }
    const store = createCustomMcpSecretStore({ platform: 'win32', isPackaged: true, safeStorage: ss, backend })
    expect(() => store.set(ID, CANARY)).toThrow(/encryption is unavailable/i)
    expect(values.size).toBe(0)
  })

  it('dev builds use the file backend without touching safeStorage', () => {
    const { backend } = fakeBackend()
    const ss = safe(true)
    const store = createCustomMcpSecretStore({ platform: 'darwin', isPackaged: false, safeStorage: ss, backend })
    store.set(ID, CANARY)
    expect(ss.encrypted).toBe(0)
    expect(store.backend()).toBe('file-aes')
  })

  it('accepts only custom MCP ids, so it can never address another connection or a path', () => {
    const { backend, calls } = fakeBackend()
    const store = createCustomMcpSecretStore({
      platform: 'darwin',
      isPackaged: false,
      safeStorage: safe(true),
      backend
    })
    for (const bad of ['plane', '../../secret-key', 'cmcp-short', `${ID}-refresh`, `${ID}/x`]) {
      expect(() => store.set(bad, CANARY), bad).toThrow(/custom MCP id/i)
      expect(() => store.get(bad), bad).toThrow()
      expect(() => store.clear(bad), bad).toThrow()
    }
    expect(calls).toEqual([])
  })

  it('an empty secret clears instead of storing', () => {
    const { backend, values } = fakeBackend()
    const store = createCustomMcpSecretStore({
      platform: 'darwin',
      isPackaged: false,
      safeStorage: safe(true),
      backend
    })
    store.set(ID, CANARY)
    store.set(ID, '   ')
    expect(values.size).toBe(0)
  })

  it('get does not require OS encryption (reading a missing secret never throws)', () => {
    const { backend } = fakeBackend()
    const store = createCustomMcpSecretStore({ platform: 'win32', isPackaged: true, safeStorage: safe(false), backend })
    expect(store.get(ID)).toBe('')
  })
})

describe('custom MCP uses safeStorage only: no second credential store', () => {
  it('no source file under src/main/features/custom-mcp imports keytar or a Credential Manager API', () => {
    const dir = __dirname
    const offenders = readdirSync(dir)
      .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
      .filter((f) =>
        /keytar|wincred|credential[- ]?manager|CredRead|CredWrite|node-credential/i.test(
          readFileSync(join(dir, f), 'utf8')
        )
      )
    expect(offenders).toEqual([])
  })
})
