/**
 * plan-confirm.ts: the only way a computer-control plan becomes confirmed (G97, S-01; CAP-24).
 *
 * The plan is shown on the same connector confirm card every connector write uses, in the dedicated confirm window
 * that script in the overlay cannot reach (S-04): the app, each step, and whether the plan may press a destructive
 * control. The card's own approval is spent through the ActionGuard write gate, and only then is a plan approval
 * minted for the exact plan digest. Nothing else in main mints one (held by a source contract test).
 */
import type { ComputerWindowGrant } from '@shared/computer-control'
import type { ConnectorConfirmBroker } from '../features/connectors/connector-confirm-broker'
import { createActionGuardWriteGate, type ConnectorWriteGate } from '../features/connectors/connector-executor'
import {
  computerPlanApprovals,
  computerPlanDigest,
  type ComputerPlanApprovalStore,
  type PlanStepDraft
} from './plan-approvals'

export interface ComputerPlanConfirmDeps {
  broker: Pick<ConnectorConfirmBroker, 'issue'>
  catalogRevision(): number
  approvals?: Pick<ComputerPlanApprovalStore, 'mint'>
  gate?: Pick<ConnectorWriteGate, 'verify'>
}

export interface ComputerPlanConfirmRequest {
  ownerWebContentsId: number
  grant: ComputerWindowGrant
  /** A plain name for the app, shown on the card. */
  appLabel: string
  steps: readonly PlanStepDraft[]
  /** The plan asks to press a destructive control; the owner sees that on the card before agreeing. */
  destructive: boolean
}

export type ComputerPlanConfirmResult = { ok: true; proposalId: string } | { ok: false; reason: 'not_confirmed' }

const MAX_CARD_STEPS = 70

const describeStep = (step: PlanStepDraft): string => {
  const target = step.target.labelEquals ?? step.target.labelContains ?? step.target.role
  const value = step.action === 'set-value' && typeof step.value === 'string' ? `: ${step.value}` : ''
  return `${step.action} ${target}${value}`.slice(0, 2000)
}

export async function confirmComputerPlan(
  deps: ComputerPlanConfirmDeps,
  request: ComputerPlanConfirmRequest
): Promise<ComputerPlanConfirmResult> {
  // Every step must be on the card: a plan longer than the card can show is never confirmed.
  if (request.steps.length === 0 || request.steps.length > MAX_CARD_STEPS) return { ok: false, reason: 'not_confirmed' }
  const planDigest = computerPlanDigest(request.grant, request.steps)
  const outcome = await deps.broker.issue({
    ownerWebContentsId: request.ownerWebContentsId,
    opId: 'computer.plan',
    revision: deps.catalogRevision(),
    argsHash: planDigest,
    effectClass: request.destructive ? 'irreversible_write' : 'reversible_write',
    summary: `Control ${request.appLabel}: ${request.steps.length} step${request.steps.length === 1 ? '' : 's'}`.slice(
      0,
      200
    ),
    connectorLabel: 'Computer control',
    details: [
      ...(request.destructive
        ? [{ label: 'Destructive', value: 'This plan may press a control that deletes, sends or signs out.' }]
        : []),
      ...request.steps.map((step, index) => ({ label: `Step ${index + 1}`, value: describeStep(step) }))
    ]
  })
  if (!outcome.confirmed) return { ok: false, reason: 'not_confirmed' }
  // Spend the card's approval exactly once, bound to this plan's digest.
  if (!(deps.gate ?? createActionGuardWriteGate()).verify(outcome.approval, planDigest)) {
    return { ok: false, reason: 'not_confirmed' }
  }
  ;(deps.approvals ?? computerPlanApprovals()).mint({
    proposalId: outcome.approval.proposalId,
    planDigest,
    destructive: request.destructive
  })
  return { ok: true, proposalId: outcome.approval.proposalId }
}
