import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  connected: true,
  auth: true,
  gen: 1,
  parked: [] as Array<{ provider: string }>,
  boom: false,
  access: { status: 'ok', partitionId: 'p1', relRoot: '.brain', legacy: false } as Record<string, unknown>,
  partitionListener: null as null | (() => void),
  authListener: null as null | (() => void),
  quitListener: null as null | (() => void)
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
    once: (event: string, listener: () => void) => {
      if (event === 'will-quit') h.quitListener = listener
    }
  },
  shell: { openPath: vi.fn() }
}))
vi.mock('./store', () => ({ getSettings: () => ({ cliConnected: { 'claude-cli': h.connected } }) }))
vi.mock('./auth', () => ({
  requireAuth: () => {
    if (h.boom) throw new Error('auth down')
    return h.auth
  },
  authSessionGeneration: () => h.gen,
  subscribeSpeechAuthLeaseInvalidation: (l: () => void) => {
    h.authListener = l
    return () => undefined
  }
}))
vi.mock('./llm/provider-health', () => ({ unhealthyProviders: () => h.parked }))
vi.mock('./memory-partition/memory-access', () => ({
  memoryAccess: () => h.access,
  onMemoryPartitionChange: (l: () => void) => {
    h.partitionListener = l
    return () => undefined
  }
}))

import { cliWarmHooks } from './cli-lean'
import { demandWarmCli, realWarmGate, warmCli } from './cli-warm-wiring'

beforeEach(() => {
  h.connected = true
  h.auth = true
  h.parked = []
  h.boom = false
  vi.unstubAllEnvs()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('warm claude-cli gate', () => {
  it('is eligible only when connected, signed in (or pass-through) and not parked', () => {
    expect(realWarmGate.eligible()).toBe(true)
    h.connected = false
    expect(realWarmGate.eligible()).toBe(false)
    h.connected = true
    h.auth = false
    expect(realWarmGate.eligible()).toBe(false)
    h.auth = true
    h.parked = [{ provider: 'claude-cli' }]
    expect(realWarmGate.eligible()).toBe(false)
    h.parked = [{ provider: 'codex-cli' }]
    expect(realWarmGate.eligible()).toBe(true)
  })

  it('changes generation with the sign-in session and the memory partition', () => {
    const a = realWarmGate.generation()
    h.gen = 2
    const b = realWarmGate.generation()
    h.access = { status: 'ok', partitionId: 'p2', relRoot: '.brain', legacy: false }
    const c = realWarmGate.generation()
    expect(new Set([a, b, c]).size).toBe(3)
    h.access = { status: 'locked' }
    expect(realWarmGate.generation()).not.toBe(c)
  })

  it('boot warm-up does not spawn; a signed-in demand does, and sign-out still stops the child', async () => {
    const prewarm = vi.spyOn(warmCli, 'prewarm').mockImplementation(() => undefined)
    const stop = vi.spyOn(warmCli, 'stop').mockImplementation(() => undefined)
    cliWarmHooks.onPrewarm?.()
    expect(prewarm).not.toHaveBeenCalled()
    demandWarmCli()
    expect(prewarm).toHaveBeenCalledTimes(1)
    expect(prewarm).toHaveBeenCalledWith('haiku')
    demandWarmCli()
    expect(prewarm).toHaveBeenCalledTimes(2)
    // The lease also ages out on its own: the same signed-in owner keeps the answers that are running.
    h.authListener?.()
    await Promise.resolve()
    expect(stop).not.toHaveBeenCalled()
    // Auth notifies first and swaps the session right after, as sign-out does.
    h.authListener?.()
    h.gen += 1
    await Promise.resolve()
    expect(stop).toHaveBeenCalledTimes(1)
    h.partitionListener?.()
    h.quitListener?.()
    expect(stop).toHaveBeenCalledTimes(3)
    expect(h.quitListener).toEqual(expect.any(Function))
  })

  it('does not demand a child when signed out, disconnected, parked, or the auth read throws', () => {
    const prewarm = vi.spyOn(warmCli, 'prewarm').mockImplementation(() => undefined)
    const stop = vi.spyOn(warmCli, 'stop').mockImplementation(() => undefined)
    h.auth = false
    demandWarmCli()
    h.auth = true
    h.connected = false
    demandWarmCli()
    h.connected = true
    h.parked = [{ provider: 'claude-cli' }]
    demandWarmCli()
    h.parked = []
    h.boom = true
    demandWarmCli()
    expect(prewarm).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledTimes(4)
  })

  it('restores boot spawn only for the exact kill switch METIS_PERF_LAZY_WARM_OFF=1', () => {
    const prewarm = vi.spyOn(warmCli, 'prewarm').mockImplementation(() => undefined)
    vi.stubEnv('METIS_PERF_LAZY_WARM_OFF', 'true')
    cliWarmHooks.onPrewarm?.()
    expect(prewarm).not.toHaveBeenCalled()
    vi.stubEnv('METIS_PERF_LAZY_WARM_OFF', '1')
    cliWarmHooks.onPrewarm?.()
    expect(prewarm).toHaveBeenCalledWith('haiku')
  })
})
