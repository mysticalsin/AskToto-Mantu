import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { mainLog } from '../logger'
import { installSystemCaTrust, resetSystemCaTrustForTests, type TlsTrustApi } from './system-ca'

const BUNDLED = ['-----BEGIN CERTIFICATE-----\nbundled-a\n-----END CERTIFICATE-----\n']
const ENTERPRISE = '-----BEGIN CERTIFICATE-----\nenterprise-root\n-----END CERTIFICATE-----\n'

function fakeTls(system: string[], opts: { throws?: boolean } = {}) {
  const set = vi.fn()
  const api: TlsTrustApi = {
    getCACertificates: (type) => {
      if (opts.throws) throw new Error('store unreadable: CN=secret-subject')
      return type === 'system' ? system : [...BUNDLED]
    },
    setDefaultCACertificates: set
  }
  return { api, set }
}

beforeEach(() => {
  resetSystemCaTrustForTests()
  vi.clearAllMocks()
})

describe('installSystemCaTrust', () => {
  it('trusts the OS store in addition to the bundled roots, bundled first', () => {
    const { api, set } = fakeTls([BUNDLED[0], ENTERPRISE])
    const out = installSystemCaTrust(api)
    expect(out).toEqual({ status: 'installed', added: 1, system: 2 })
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith([BUNDLED[0], ENTERPRISE])
  })

  it('never removes a root Node already trusts, even when the OS store lacks it', () => {
    const { api, set } = fakeTls([ENTERPRISE])
    installSystemCaTrust(api)
    const installed = set.mock.calls[0][0] as string[]
    expect(installed).toEqual(expect.arrayContaining(BUNDLED))
    expect(installed.indexOf(BUNDLED[0])).toBeLessThan(installed.indexOf(ENTERPRISE))
  })

  it('is fail-safe when the runtime lacks the API: keeps bundled roots, logs once', () => {
    const out = installSystemCaTrust({})
    expect(out.status).toBe('unsupported')
    installSystemCaTrust({})
    expect(mainLog.warn).toHaveBeenCalledTimes(1)
  })

  it('is fail-safe when the store throws: does not set anything, does not leak the error text', () => {
    const { api, set } = fakeTls([], { throws: true })
    expect(installSystemCaTrust(api).status).toBe('failed')
    expect(set).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(mainLog.warn).mock.calls)).not.toContain('secret-subject')
  })

  it('leaves the defaults alone when the OS store is empty', () => {
    const { api, set } = fakeTls([])
    expect(installSystemCaTrust(api).status).toBe('no-system-roots')
    expect(set).not.toHaveBeenCalled()
  })

  it('is idempotent', () => {
    const { api, set } = fakeTls([ENTERPRISE])
    installSystemCaTrust(api)
    installSystemCaTrust(api)
    expect(set).toHaveBeenCalledTimes(1)
  })

  // Pinning guarantee: a pinned connection passes its own `ca` / checkServerIdentity, which the process-wide default
  // never overrides. What this module can break is therefore limited to the default set, so it must stay a strict
  // superset of what was trusted before and must call nothing but the two default-store functions.
  it('pinning: the new default is a superset of the old one, in order, with no duplicates', () => {
    const base = [BUNDLED[0], '-----BEGIN CERTIFICATE-----\nextra-ca\n-----END CERTIFICATE-----\n']
    const set = vi.fn()
    installSystemCaTrust({
      getCACertificates: (type) => (type === 'system' ? [ENTERPRISE, base[0], ENTERPRISE] : [...base]),
      setDefaultCACertificates: set
    })
    const installed = set.mock.calls[0][0] as string[]
    expect(installed.slice(0, base.length)).toEqual(base)
    expect(installed.slice(base.length).filter((c) => base.includes(c))).toEqual([])
    expect(installed).toContain(ENTERPRISE)
  })

  it('pinning: touches only the default store, never a connection, agent or verifier', () => {
    const touched: string[] = []
    const api = new Proxy(
      {},
      {
        get: (_t, prop) => {
          touched.push(String(prop))
          if (prop === 'getCACertificates') return (type?: string) => (type === 'system' ? [ENTERPRISE] : BUNDLED)
          if (prop === 'setDefaultCACertificates') return () => {}
          return undefined
        }
      }
    ) as TlsTrustApi
    installSystemCaTrust(api)
    expect([...new Set(touched)].sort()).toEqual(['getCACertificates', 'setDefaultCACertificates'])
  })

  it('runs against the real node:tls without throwing', () => {
    expect(['installed', 'no-system-roots', 'unsupported', 'failed']).toContain(installSystemCaTrust().status)
  })
})
