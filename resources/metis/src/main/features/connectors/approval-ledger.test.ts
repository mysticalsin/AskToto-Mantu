import { describe, expect, it } from 'vitest'
import { createApprovalLedger } from './approval-ledger'

const A = { proposalId: 'a'.repeat(32), argsHash: '1'.repeat(64) }
const B = { proposalId: 'b'.repeat(32), argsHash: '2'.repeat(64) }

describe('approval ledger (G97, S-08)', () => {
  it('accepts only what was minted, exactly once', () => {
    const ledger = createApprovalLedger()
    expect(ledger.consume(A)).toBe(false)
    ledger.mint(A)
    expect(ledger.consume(A)).toBe(true)
    expect(ledger.consume(A)).toBe(false)
  })

  it('a different hash under a minted id is refused and does not spend the real approval', () => {
    const ledger = createApprovalLedger()
    ledger.mint(A)
    expect(ledger.consume({ ...A, argsHash: '3'.repeat(64) })).toBe(false)
    expect(ledger.consume(A)).toBe(true)
  })

  it('expires after the TTL, holds a bounded number and clears on sign-out', () => {
    let clock = 0
    const ledger = createApprovalLedger({ now: () => clock, ttlMs: 1000, max: 1 })
    ledger.mint(A)
    clock = 1000
    expect(ledger.consume(A)).toBe(false)
    ledger.mint(A)
    ledger.mint(B)
    expect(ledger.consume(A)).toBe(false)
    expect(ledger.consume(B)).toBe(true)
    ledger.mint(A)
    ledger.clear()
    expect(ledger.consume(A)).toBe(false)
  })
})
