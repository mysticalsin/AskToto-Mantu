import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  connected: true,
  auth: true,
  gen: 1,
  parked: [] as Array<{ provider: string }>,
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
  requireAuth: () => h.auth,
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
import { realWarmGate, warmCli } from './cli-warm-wiring'

beforeEach(() => {
  h.connected = true
  h.auth = true
  h.parked = []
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

  it('boot warm-up starts the fast-model child and watches sign-out, owner change and quit', () => {
    const prewarm = vi.spyOn(warmCli, 'prewarm').mockImplementation(() => undefined)
    const stop = vi.spyOn(warmCli, 'stop').mockImplementation(() => undefined)
    cliWarmHooks.onPrewarm?.()
    expect(prewarm).toHaveBeenCalledWith('haiku')
    h.authListener?.()
    h.partitionListener?.()
    h.quitListener?.()
    expect(stop).toHaveBeenCalledTimes(3)
    expect(h.quitListener).toEqual(expect.any(Function))
  })
})
