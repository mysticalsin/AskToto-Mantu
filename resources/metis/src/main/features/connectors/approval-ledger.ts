import { timingSafeEqual } from 'node:crypto'

/** What the owner approved (the same shape as the executor's ConnectorApproval, declared here so there is no cycle). */
export interface MintedApproval {
  proposalId: string
  argsHash: string
}

/**
 * The minted, unconsumed approvals (G97, S-08). Only the confirm broker mints, and only when the owner confirmed a
 * card; the ActionGuard write gate consumes. An approval that main never minted, that was already spent, or that is
 * older than the TTL is not an approval, whatever its shape.
 */
export interface ApprovalLedger {
  /** The confirm broker's half: record what the owner just confirmed. */
  mint(approval: MintedApproval): void
  /** The write gate's half: true and spent when this exact approval is live, otherwise false and untouched. */
  consume(approval: MintedApproval): boolean
  /** Sign-out and auth change: nothing confirmed under the old session can run. */
  clear(): void
}

export const APPROVAL_LEDGER_TTL_MS = 60_000
export const APPROVAL_LEDGER_MAX = 256

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function createApprovalLedger(
  options: { now?: () => number; ttlMs?: number; max?: number } = {}
): ApprovalLedger {
  const now = options.now ?? (() => Date.now())
  const ttl = options.ttlMs ?? APPROVAL_LEDGER_TTL_MS
  const max = options.max ?? APPROVAL_LEDGER_MAX
  const live = new Map<string, { argsHash: string; expiresAt: number }>()
  return {
    mint(approval) {
      live.delete(approval.proposalId)
      live.set(approval.proposalId, { argsHash: approval.argsHash, expiresAt: now() + ttl })
      while (live.size > max) live.delete(live.keys().next().value as string)
    },
    consume(approval) {
      const entry = live.get(approval.proposalId)
      if (!entry) return false
      if (now() >= entry.expiresAt) {
        live.delete(approval.proposalId)
        return false
      }
      if (!sameText(entry.argsHash, approval.argsHash)) return false
      live.delete(approval.proposalId)
      return true
    },
    clear() {
      live.clear()
    }
  }
}

let shared: ApprovalLedger | null = null
/** The one ledger the confirm broker mints into and every write gate consumes from. */
export function connectorApprovalLedger(): ApprovalLedger {
  shared ??= createApprovalLedger()
  return shared
}
