import { EventEmitter } from 'node:events'
import * as nodeTls from 'node:tls'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { mainLog } from '../logger'
import {
  installSystemCaTrust,
  installSystemCaTrustOffThread,
  isSystemCaTrustSettled,
  resetSystemCaTrustForTests,
  SYSTEM_ROOTS_WAIT_MS,
  type SystemRootsThread,
  type TlsTrustApi
} from './system-ca'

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

describe('installSystemCaTrustOffThread', () => {
  /** A store that records which lists were read on this thread. */
  function mainStore(system: string[]) {
    const { api, set } = fakeTls(system)
    const get = vi.fn(api.getCACertificates!)
    return { api: { ...api, getCACertificates: get }, set, get }
  }

  /** The events of a real Worker, fired by hand. */
  function fakeThread() {
    const events = Object.assign(new EventEmitter(), { unref: vi.fn() })
    return { events, start: vi.fn(() => events as unknown as SystemRootsThread) }
  }

  it('leaves the store read to the thread and only sets the default here', async () => {
    const { api, set, get } = mainStore([])
    const { events, start } = fakeThread()
    const done = installSystemCaTrustOffThread(api, start)
    expect(set).not.toHaveBeenCalled()
    events.emit('message', [BUNDLED[0], ENTERPRISE])
    await expect(done).resolves.toEqual({ status: 'installed', added: 1, system: 2 })
    expect(set).toHaveBeenCalledWith([BUNDLED[0], ENTERPRISE])
    expect(get.mock.calls).toEqual([['default']])
  })

  it('an on-demand install that comes first decides; the late answer changes nothing', async () => {
    const { api, set } = mainStore([ENTERPRISE])
    const { events, start } = fakeThread()
    const done = installSystemCaTrustOffThread(api, start)
    const onDemand = installSystemCaTrust(api)
    events.emit('message', [ENTERPRISE, '-----BEGIN CERTIFICATE-----\nother\n-----END CERTIFICATE-----\n'])
    await expect(done).resolves.toBe(onDemand)
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith([...BUNDLED, ENTERPRISE])
  })

  it.each<[string, (events: EventEmitter) => void]>([
    ['throws', (events) => events.emit('error', new Error('boom'))],
    ['dies', (events) => events.emit('exit', 1)],
    ['answers nonsense', (events) => events.emit('message', [ENTERPRISE, 7])]
  ])('a thread that %s leaves the read to happen here', async (_name, fail) => {
    const { api, set } = mainStore([ENTERPRISE])
    const { events, start } = fakeThread()
    const done = installSystemCaTrustOffThread(api, start)
    fail(events)
    await expect(done).resolves.toEqual({ status: 'installed', added: 1, system: 1 })
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('a thread that cannot start leaves the read to happen here, at once', () => {
    const { api, set } = mainStore([ENTERPRISE])
    void installSystemCaTrustOffThread(api, () => {
      throw new Error('no threads')
    })
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('gives everyone who asks meanwhile the same thread', async () => {
    const { api, set } = mainStore([])
    const { events, start } = fakeThread()
    const first = installSystemCaTrustOffThread(api, start)
    const second = installSystemCaTrustOffThread(api, start)
    events.emit('message', [ENTERPRISE])
    expect(await second).toBe(await first)
    expect(start).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('does not wait for a silent thread, nor read the same store here; a late answer still installs the roots', async () => {
    vi.useFakeTimers()
    try {
      const { api, set, get } = mainStore([ENTERPRISE])
      const { events, start } = fakeThread()
      const done = installSystemCaTrustOffThread(api, start)
      await vi.advanceTimersByTimeAsync(SYSTEM_ROOTS_WAIT_MS)
      await expect(done).resolves.toMatchObject({ status: 'failed' })
      expect(isSystemCaTrustSettled()).toBe(false)
      expect(get).not.toHaveBeenCalled()

      events.emit('message', [ENTERPRISE])
      expect(set).toHaveBeenCalledWith([...BUNDLED, ENTERPRISE])
      expect(isSystemCaTrustSettled()).toBe(true)
      expect(get.mock.calls).toEqual([['default']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the defaults alone when the thread finds the store empty', async () => {
    const { api, set } = mainStore([ENTERPRISE])
    const { events, start } = fakeThread()
    const done = installSystemCaTrustOffThread(api, start)
    events.emit('message', [])
    await expect(done).resolves.toMatchObject({ status: 'no-system-roots' })
    expect(set).not.toHaveBeenCalled()
  })

  it('starts no thread on a runtime without the API', async () => {
    const start = vi.fn()
    await expect(installSystemCaTrustOffThread({}, start)).resolves.toMatchObject({ status: 'unsupported' })
    expect(start).not.toHaveBeenCalled()
  })

  it('the real thread reads the real store: this one never has to', async () => {
    const api: TlsTrustApi = {
      getCACertificates: (type) => {
        if (type === 'system') throw new Error('read on the main thread')
        return nodeTls.rootCertificates.slice()
      },
      setDefaultCACertificates: () => {}
    }
    expect(['installed', 'no-system-roots']).toContain((await installSystemCaTrustOffThread(api)).status)
  })
})
