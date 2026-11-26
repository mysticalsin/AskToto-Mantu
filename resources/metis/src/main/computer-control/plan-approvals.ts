/**
 * plan-approvals.ts: the owner's confirmation of a computer-control plan (G97, S-01; CAP-24).
 *
 * The action loop builds its own ActionGuard envelope for each act, so the port's `not_confirmed` check proves only
 * that an act matches its snapshot, never that the owner agreed to the plan. This store is the proof: a record maps a
 * confirmed proposal id to the digest of the exact plan the owner saw and to whether the owner agreed to destructive
 * controls. Only plan-confirm.ts mints, after the owner confirmed the card in the dedicated confirm window; the loop
 * gets a consume-only view and spends a record once. A plan the loop or a model built by itself has no record.
 */
import type { ComputerWindowGrant } from '@shared/computer-control'
import { actionDigest } from '../action-guard'
import type { PlanStep } from './action-selection'

/** A plan as the owner reviews it: the steps without a proposal id (the confirm card mints that id). */
export type PlanStepDraft = Omit<PlanStep, 'proposalId'>

/** The exact plan the owner confirms: the grant and every step's action, target, value and postcondition. */
export function computerPlanDigest(grant: ComputerWindowGrant, steps: readonly PlanStepDraft[]): string {
  return actionDigest({
    kind: 'computer-plan',
    grant: { bundleId: grant.bundleId, pid: grant.pid },
    steps: steps.map((step) => ({
      action: step.action,
      target: step.target,
      value: step.value ?? null,
      postcondition: step.postcondition ?? null
    }))
  })
}

export interface ComputerPlanConsent {
  /** The owner agreed that this plan may press a destructive control. Never read from the plan itself. */
  destructive: boolean
}

/** What the action loop may do: spend a confirmed plan once. It cannot create one. */
export interface ComputerPlanApprovalVerifier {
  consume(proposalId: string, planDigest: string): ComputerPlanConsent | null
}

export interface ComputerPlanApprovalStore extends ComputerPlanApprovalVerifier {
  /** plan-confirm.ts only, after the owner confirmed the card. */
  mint(record: { proposalId: string; planDigest: string; destructive: boolean }): void
  /** Stop, sign-out and quit: nothing confirmed earlier can run. */
  clear(): void
}

export const PLAN_APPROVAL_TTL_MS = 60_000
const MAX_RECORDS = 32

export function createComputerPlanApprovalStore(
  options: { now?: () => number; ttlMs?: number } = {}
): ComputerPlanApprovalStore {
  const now = options.now ?? (() => Date.now())
  const ttl = options.ttlMs ?? PLAN_APPROVAL_TTL_MS
  const live = new Map<string, { planDigest: string; destructive: boolean; expiresAt: number }>()
  return {
    mint(record) {
      live.delete(record.proposalId)
      live.set(record.proposalId, {
        planDigest: record.planDigest,
        destructive: record.destructive,
        expiresAt: now() + ttl
      })
      while (live.size > MAX_RECORDS) live.delete(live.keys().next().value as string)
    },
    consume(proposalId, planDigest) {
      const entry = live.get(proposalId)
      if (!entry) return null
      // Spent whatever happens next: a confirmed plan is tried once, and a mismatched plan burns the approval.
      live.delete(proposalId)
      if (now() >= entry.expiresAt || entry.planDigest !== planDigest) return null
      return { destructive: entry.destructive }
    },
    clear() {
      live.clear()
    }
  }
}

let shared: ComputerPlanApprovalStore | null = null
/** The one store plan-confirm.ts mints into and runComputerPlan spends from. */
export function computerPlanApprovals(): ComputerPlanApprovalStore {
  shared ??= createComputerPlanApprovalStore()
  return shared
}
