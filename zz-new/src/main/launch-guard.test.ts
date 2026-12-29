import { describe, expect, it, vi } from 'vitest'
import { AdminManagedCache } from './admin-managed-cache'

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp/fixture' } }))

// Loaded by name so this file also type checks before the module exists.
const MODULE = './launch-guard'
const load = async () =>
  (await import(MODULE)).guardLaunch as (
    host: unknown,
    env: unknown,
    inspector: unknown,
    allowed: () => boolean
  ) => void

const launch = async (switches: string[], opts: { packaged?: boolean; inspector?: string; allowed?: boolean } = {}) => {
  const exit = vi.fn()
  const env: Record<string, string> = {
    SSLKEYLOGFILE: '/tmp/keys',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    PATH: '/usr/bin'
  }
  const host = {
    isPackaged: opts.packaged ?? true,
    commandLine: { hasSwitch: (name: string) => switches.includes(name) },
    exit
  }
  ;(await load())(host, env, opts.inspector, () => opts.allowed ?? false)
  return { exit, env }
}

it('asks about the company policy as soon as it is loaded', async () => {
  const asked = Promise.resolve()
  vi.doMock('./win-security', () => ({ askAboutMachinePolicyEarly: () => asked }))
  vi.doMock('./auth-enforcement', () => ({ adminFlag: () => false }))
  vi.resetModules()
  try {
    expect((await import(MODULE)).machinePolicyAsked).toBe(asked)
  } finally {
    vi.doUnmock('./win-security')
    vi.doUnmock('./auth-enforcement')
    vi.resetModules()
  }
})

describe('debugging switches on an installed app', () => {
  it.each([
    'remote-debugging-port',
    'remote-debugging-pipe',
    'inspect',
    'inspect-brk',
    'js-flags',
    'renderer-cmd-prefix',
    'no-sandbox',
    'ignore-certificate-errors'
  ])('does not start with --%s', async (name) => {
    expect((await launch([name])).exit).toHaveBeenCalledWith(1)
  })

  it('drops environment variables that weaken TLS and keeps the rest', async () => {
    const { exit, env } = await launch([])
    expect(exit).not.toHaveBeenCalled()
    expect(env).toEqual({ PATH: '/usr/bin' })
  })

  it.each([
    ['a development run', { packaged: false }],
    ['a copy with the inspector switched on', { inspector: 'ws://127.0.0.1:9229/x' }],
    ['an administrator who allows it on this machine', { allowed: true }]
  ])('leaves %s alone', async (_name, opts) => {
    expect((await launch(['remote-debugging-port'], opts)).exit).not.toHaveBeenCalled()
  })
})

describe('machine policy cache', () => {
  it('reads again when only the change time differs', () => {
    let changed = 1
    let content = 'first'
    const identity = () => {
      const value = { path: '/p', mtime: 5, ctime: changed, dev: 1, ino: 1 }
      return value
    }
    const cache = new AdminManagedCache({ readIdentity: identity, readTrusted: () => content, now: () => 1_000 })
    expect(cache.read()).toBe('first')

    changed = 2
    content = 'second'
    expect(cache.read()).toBe('second')
  })
})
