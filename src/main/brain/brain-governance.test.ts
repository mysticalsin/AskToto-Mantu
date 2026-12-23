import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BRAIN_POLICY_BODY, SAFEST_BRAIN_POLICY_BODY } from '@shared/brain-policy'
import type { Settings } from '@shared/ipc'

const m = vi.hoisted(() => ({
  status: { body: null as unknown, verified: true },
  listener: null as null | (() => void),
  prime: vi.fn(async () => undefined),
  sweep: vi.fn(async () => ({ more: false })),
  setAdmin: vi.fn(),
  provider: null as null | ((s: unknown) => unknown),
  sink: null as null | ((e: unknown) => unknown),
  record: vi.fn()
}))
vi.mock('../brain-policy-client', () => ({
  adminBrainPolicyStatus: () => m.status,
  primeBrainPolicy: m.prime,
  setBrainPolicyChangeListener: (l: null | (() => void)) => void (m.listener = l)
}))
vi.mock('./retention-sweep', () => ({ runRetentionSweep: m.sweep }))
vi.mock('./retention-stage', () => ({
  setAdminBrainPolicyProvider: (p: null | ((s: unknown) => unknown)) => void (m.provider = p),
  setAdminBrainRetentionPolicy: m.setAdmin
}))
vi.mock('./brain-filter-sink', () => ({
  setBrainFilterSink: (s: null | ((e: unknown) => unknown)) => void (m.sink = s)
}))
vi.mock('../operator-ingest', () => ({ recordOperatorBrainFilter: m.record }))
vi.mock('../logger', () => ({ mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))

import { RETENTION_SWEEP_FIRST_RUN_MS } from '../infra/scheduler/retention-sweep-schedule'
import { startBrainGovernance, stopBrainGovernance } from './brain-governance'
import { configureMeetingQuiet, QUIET_FLOOR_MS, resetMeetingQuietForTests } from '../infra/scheduler/meeting-quiet'

const s = { id: 'settings' } as unknown as Settings
const port = {} as never

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  m.status = { body: null, verified: true }
})
afterEach(() => {
  stopBrainGovernance()
  resetMeetingQuietForTests()
  vi.useRealTimers()
})

const start = (auth = true) => startBrainGovernance({ settings: () => s, port, requireAuth: () => auth })

describe('brain governance runtime', () => {
  it('primes the cache, installs a live provider and a filter sink, and schedules the sweep through the scheduler', async () => {
    start()
    expect(m.prime).toHaveBeenCalledWith(s)
    expect(m.provider).toBeTypeOf('function')
    expect(m.sink).toBeTypeOf('function')
    expect(m.sweep).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    expect(m.sweep).toHaveBeenCalledWith(s, port)
  })

  it('the sweep waits for a meeting on a weak PC, and at most one hour', async () => {
    configureMeetingQuiet({ listening: () => true, strong: false })
    start()
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    expect(m.sweep).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(QUIET_FLOOR_MS + 10_000)
    expect(m.sweep).toHaveBeenCalledTimes(1)
  })

  it('the provider is live and fail-closed: an unverified managed seat gets the safest body, an unmanaged one gets nothing', () => {
    start()
    m.status = { body: SAFEST_BRAIN_POLICY_BODY, verified: false }
    expect(m.provider?.(s)).toMatchObject({
      enabled: false,
      employment: 'exclude',
      opportunityPass: false,
      coaching: false
    })
    m.status = { body: null, verified: true }
    expect(m.provider?.(s)).toBeUndefined()
    m.status = { body: { ...DEFAULT_BRAIN_POLICY_BODY, coaching: false }, verified: true }
    expect(m.provider?.(s)).toMatchObject({ coaching: false })
  })

  it('a verified policy change is applied (it may retract) and the sweep runs soon', async () => {
    start()
    m.status = { body: { ...DEFAULT_BRAIN_POLICY_BODY, employment: 'exclude' }, verified: true }
    m.listener?.()
    expect(m.setAdmin).toHaveBeenCalledWith(expect.objectContaining({ employment: 'exclude' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(m.sweep).toHaveBeenCalledTimes(1)
  })

  it('an UNVERIFIED policy never reaches setAdminBrainRetentionPolicy, so fail-closed can never delete stored recruiting data', () => {
    start()
    m.status = { body: SAFEST_BRAIN_POLICY_BODY, verified: false }
    m.listener?.()
    expect(m.setAdmin).not.toHaveBeenCalled()
  })

  it('a signed-out profile is not swept', async () => {
    start(false)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    expect(m.sweep).not.toHaveBeenCalled()
  })

  it('a sweep that throws does not break the chain, and the sink forwards content-free events to the Operator path', async () => {
    m.sweep.mockRejectedValueOnce(new Error('disk'))
    start()
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    expect(m.sweep).toHaveBeenCalledTimes(1)
    m.sink?.({ kind: 'skipped', reason: 'personal' })
    expect(m.record).toHaveBeenCalledWith(s, { kind: 'skipped', reason: 'personal' })
  })

  it('stop releases everything: no timer, no provider, no sink, no listener', () => {
    start()
    stopBrainGovernance()
    expect(vi.getTimerCount()).toBe(0)
    expect(m.provider).toBeNull()
    expect(m.sink).toBeNull()
    expect(m.listener).toBeNull()
  })
})
