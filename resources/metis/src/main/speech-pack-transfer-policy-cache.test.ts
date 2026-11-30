import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createSpeechTransferPolicyCache,
  TRANSFER_POLICY_CACHE_TTL_MS
} from './speech-pack-bootstrap'

describe('createSpeechTransferPolicyCache (per-chunk transfer authorization storm fix)', () => {
  it('coalesces repeated per-chunk policy checks within TTL at the same settings epoch into one evaluation', () => {
    let now = 1_000
    const epoch = 3
    const evaluate = vi.fn(() => ({
      allows: true,
      identity: 'policy-v1:unconfigured',
      selectedEngine: 'parakeet' as const,
      selectionIdentity: 'sel-v1',
      cloudOnlyParakeetBlocked: false
    }))
    const cache = createSpeechTransferPolicyCache({
      readEpoch: () => epoch,
      now: () => now,
      evaluate
    })

    expect(TRANSFER_POLICY_CACHE_TTL_MS).toBeGreaterThanOrEqual(100)
    expect(TRANSFER_POLICY_CACHE_TTL_MS).toBeLessThanOrEqual(500)

    // Simulate 100 download chunks arriving over 50 ms, each calling policyAllows + policyIdentity twice
    for (let i = 0; i < 100; i += 1) {
      now = 1_000 + Math.floor(i / 2)
      expect(cache.policyAllowsTransfer()).toBe(true)
      expect(cache.policyIdentity()).toBe('policy-v1:unconfigured')
      expect(cache.selectedEngine()).toBe('parakeet')
      expect(cache.selectionIdentity()).toBe('sel-v1')
      expect(cache.cloudOnlyParakeetBlocked()).toBe(false)
    }

    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it('invalidates immediately with zero delay when settings observation epoch advances', () => {
    let now = 10_000
    let epoch = 1
    let allowed = true
    const evaluate = vi.fn(() => ({
      allows: allowed,
      identity: allowed ? 'allow-v1' : 'block-v2',
      selectedEngine: 'parakeet' as const,
      selectionIdentity: 'sel-v1',
      cloudOnlyParakeetBlocked: false
    }))
    const cache = createSpeechTransferPolicyCache({
      readEpoch: () => epoch,
      now: () => now,
      evaluate
    })

    expect(cache.policyAllowsTransfer()).toBe(true)
    expect(evaluate).toHaveBeenCalledTimes(1)

    // Settings/policy epoch changes within the same millisecond: must revoke immediately
    allowed = false
    epoch = 2
    expect(cache.policyAllowsTransfer()).toBe(false)
    expect(cache.policyIdentity()).toBe('block-v2')
    expect(evaluate).toHaveBeenCalledTimes(2)
  })

  it('invalidates immediately on explicit invalidate() and re-evaluates after TTL expires', () => {
    let now = 20_000
    let version = 1
    const evaluate = vi.fn(() => ({
      allows: true,
      identity: `id-${version}`,
      selectedEngine: 'parakeet' as const,
      selectionIdentity: 'sel-v1',
      cloudOnlyParakeetBlocked: false
    }))
    const cache = createSpeechTransferPolicyCache({
      readEpoch: () => 5,
      now: () => now,
      evaluate
    })

    expect(cache.policyIdentity()).toBe('id-1')
    version = 2
    cache.invalidate()
    expect(cache.policyIdentity()).toBe('id-2')
    expect(evaluate).toHaveBeenCalledTimes(2)

    // External managed-config.json change on disk (epoch unchanged) is picked up after TTL
    version = 3
    now += TRANSFER_POLICY_CACHE_TTL_MS + 1
    expect(cache.policyIdentity()).toBe('id-3')
    expect(evaluate).toHaveBeenCalledTimes(3)
  })

  it('records the post-evaluation epoch when cold evaluation advances the epoch itself', () => {
    let epoch = 0
    const evaluate = vi.fn(() => {
      if (epoch === 0) epoch = 1
      return {
        allows: true,
        identity: 'cold-id',
        selectedEngine: 'parakeet' as const,
        selectionIdentity: 'sel-v1',
        cloudOnlyParakeetBlocked: false
      }
    })
    const cache = createSpeechTransferPolicyCache({
      readEpoch: () => epoch,
      now: () => 5_000,
      evaluate
    })

    expect(cache.policyAllowsTransfer()).toBe(true)
    expect(cache.policyIdentity()).toBe('cold-id')
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it('wires createSpeechTransferPolicyCache inside startSpeechPackDesktopFromMain', () => {
    const src = readFileSync(join(__dirname, 'speech-pack-bootstrap.ts'), 'utf8')
    const startIdx = src.indexOf('export function startSpeechPackDesktopFromMain')
    expect(startIdx).toBeGreaterThan(-1)
    const body = src.slice(startIdx, startIdx + 5_000)
    expect(body).toContain('createSpeechTransferPolicyCache(')
    expect(body).toContain('.invalidate()')
  })
})
