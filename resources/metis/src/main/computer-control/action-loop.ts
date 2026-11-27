/**
 * action-loop.ts: the bounded action-selection loop (G42, CAP-24). No model call: a plan is a list of typed steps, the
 * chooser (action-selection.ts) is a pure function, and this file only sequences the port.
 *
 * One step is: observe (snapshot) -> exclude forbidden elements -> choose the single matching element -> act ONCE through
 * the port with the ActionGuard envelope for exactly that act on exactly that snapshot -> observe again -> success only
 * when the port verified the effect AND the step's deterministic postcondition holds in the new snapshot.
 *
 * Bounds and stops, each with a typed reason and a test:
 *  - A step cap (the plan may not exceed it, and observations are budgeted from it) and a wall-clock cap, the lesser of
 *    the loop's own and the G06 step lease's. Time is read from an injected clock between calls: no timer runs here, so
 *    one port call (itself bounded by its own timeout) is the most a cap can be overshot by.
 *  - Ambiguity of any kind (no match, several matches, a forbidden or unusable target) stops. Nothing is guessed.
 *  - Stop, sign-out and Escape (G40) end the lease (`signal`). The loop races every port call against it and returns at
 *    once; if an act was in flight the result says so (`actInFlight`) and the caller reconciles through the supervisor
 *    (G39) before anything is repeated. The loop itself never replays: an `uncertain` or `unverified` act stops it.
 *  - A meeting starting stops the loop before its next call (the port refuses too).
 *  - G97 (S-01): nothing is looked at or acted on until the owner's confirmation of this exact plan is spent from the
 *    plan approval store (`not_confirmed` otherwise). The loop cannot mint one, and destructive consent comes only from
 *    that confirmation, never from the plan.
 *
 * Application text never leaves this module: results carry closed words, counts and the idempotency key only.
 */
import type {
  ComputerActResult,
  ComputerRefusalReason,
  ComputerSnapshot,
  ComputerSnapshotResult,
  ComputerWindowGrant
} from '@shared/computer-control'
import { computerActEnvelope, isDeniedComputerApp, type ComputerActRequest } from './computer-control'
import {
  chooseElement,
  evaluatePostcondition,
  validatePlanStep,
  type PlanStep,
  type Postcondition,
  type SelectionRefusal
} from './action-selection'
import { computerPlanDigest, type ComputerPlanApprovalVerifier, type ComputerPlanConsent } from './plan-approvals'

export interface ActionLoopPort {
  snapshot(grant: ComputerWindowGrant): Promise<ComputerSnapshotResult>
  act(request: ComputerActRequest): Promise<ComputerActResult>
}

export interface ActionLoopLimits {
  /** Steps in a plan: 12 (owner-confirmed 2026-11-12), matching the walkthrough budget's order of magnitude. */
  maxSteps: number
  /** Wall clock for the whole plan: one minute (owner-confirmed 2026-11-12). */
  deadlineMs: number
}

export const DEFAULT_ACTION_LOOP_LIMITS: ActionLoopLimits = { maxSteps: 12, deadlineMs: 60_000 }

/** Looks per step: the first, one after a stale refusal, and the one that checks the postcondition. */
const LOOKS_PER_STEP = 3

export interface ActionLoopDeps {
  port: ActionLoopPort
  /** The owner's confirmed plans (plan-approvals.ts), consume-only: the loop spends one and can never create one. */
  approvals: ComputerPlanApprovalVerifier
  /** Milliseconds, the same clock as the lease's `expiresAt`. */
  now(): number
  isRecordingMeeting?(): boolean
  limits?: ActionLoopLimits
  /** Closed words only. */
  audit?(event: 'computer.loop', metadata: Record<string, string>): void
}

export interface ActionLoopRequest {
  grant: ComputerWindowGrant
  steps: readonly PlanStep[]
  /** The G06 step lease: Stop, sign-out and Escape abort it. Optional only for a caller with no lease. */
  lease?: { readonly signal: AbortSignal; readonly expiresAt: number }
}

export type LoopStopReason =
  | 'invalid_plan'
  | 'not_confirmed'
  | 'step_cap'
  | 'time_cap'
  | 'aborted'
  | 'meeting_active'
  | 'denied_app'
  | SelectionRefusal
  | 'port_refused'
  | 'act_failed'
  | 'effect_uncertain'
  | 'postcondition_failed'
  | 'postcondition_unproven'

export interface LoopStepRecord {
  index: number
  action: PlanStep['action']
  looks: number
  evidence: ComputerActResult['evidence']
}

export type ActionLoopResult =
  | { status: 'succeeded'; steps: readonly LoopStepRecord[] }
  | {
      status: 'stopped'
      reason: LoopStopReason
      /** The port's refusal reason when the stop came from a refusal. */
      detail: ComputerRefusalReason | null
      stepIndex: number
      /** The act that may have taken effect, for reconciliation. */
      idempotencyKey: string | null
      /** An act was in flight when the loop returned: treat it as uncertain. */
      actInFlight: boolean
      steps: readonly LoopStepRecord[]
    }

/** Fixed copy for a card. Never application text. */
export const LOOP_STOP_COPY: Readonly<Record<LoopStopReason, string>> = {
  invalid_plan: 'That plan was not complete, so nothing was done.',
  not_confirmed: 'You have not confirmed this plan, so nothing was done.',
  step_cap: 'That plan had too many steps, so Métis stopped.',
  time_cap: 'That took too long, so Métis stopped.',
  aborted: 'Stopped. Control was given back.',
  meeting_active: 'Computer control is paused while a meeting is recording.',
  denied_app: 'Métis does not control that app.',
  no_candidate: 'Métis could not find the control for this step, so it stopped.',
  ambiguous_target: 'More than one control fit this step, so Métis stopped instead of guessing.',
  forbidden_target: 'That control is one Métis does not use without your say-so, so it stopped.',
  not_actionable: 'That control is off or cannot do this step, so Métis stopped.',
  port_refused: 'The app would not allow this step, so Métis stopped.',
  act_failed: 'The app refused this step, so Métis stopped.',
  effect_uncertain: 'Métis cannot tell whether that step worked. It checks before trying again.',
  postcondition_failed: 'The step ran but the screen did not show the expected result, so Métis stopped.',
  postcondition_unproven: 'Métis could not look at the screen after that step, so it stopped.'
}

const ABORTED = Symbol('aborted')
const STALE: ReadonlySet<ComputerRefusalReason> = new Set(['stale_token', 'target_changed', 'window_changed'])

export async function runActionLoop(deps: ActionLoopDeps, request: ActionLoopRequest): Promise<ActionLoopResult> {
  const limits = deps.limits ?? DEFAULT_ACTION_LOOP_LIMITS
  const records: LoopStepRecord[] = []
  const started = deps.now()
  const deadline = Math.min(started + limits.deadlineMs, request.lease?.expiresAt ?? Number.POSITIVE_INFINITY)
  const signal = request.lease?.signal
  let looksUsed = 0
  const lookBudget = Math.max(1, limits.maxSteps) * LOOKS_PER_STEP

  const audit = (metadata: Record<string, string>): void => {
    try {
      deps.audit?.('computer.loop', metadata)
    } catch {
      // Audit is best effort.
    }
  }
  const stop = (
    reason: LoopStopReason,
    stepIndex: number,
    extra: { detail?: ComputerRefusalReason | null; idempotencyKey?: string | null; actInFlight?: boolean } = {}
  ): ActionLoopResult => {
    audit({ status: 'stopped', reason, steps: String(records.length) })
    return {
      status: 'stopped',
      reason,
      detail: extra.detail ?? null,
      stepIndex,
      idempotencyKey: extra.idempotencyKey ?? null,
      actInFlight: extra.actInFlight ?? false,
      steps: records
    }
  }

  // Resolves with ABORTED the moment the lease ends. Listener removed when the run finishes.
  let onAbort: (() => void) | null = null
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    if (!signal) return
    if (signal.aborted) return resolve(ABORTED)
    onAbort = () => resolve(ABORTED)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const raced = async <T>(call: Promise<T>): Promise<T | typeof ABORTED> => {
    call.catch(() => undefined)
    return Promise.race([call, aborted])
  }
  /** The gate before every port call; null means go. */
  const gate = (stepIndex: number): ActionLoopResult | null => {
    if (signal?.aborted) return stop('aborted', stepIndex)
    if (deps.isRecordingMeeting?.()) return stop('meeting_active', stepIndex)
    if (deps.now() >= deadline) return stop('time_cap', stepIndex)
    return null
  }

  try {
    if (request.steps.length === 0) return stop('invalid_plan', 0)
    if (request.steps.length > limits.maxSteps) return stop('step_cap', 0)
    const settled: Postcondition[] = []
    for (const [index, step] of request.steps.entries()) {
      const valid = validatePlanStep(step)
      if (!valid.ok) return stop('invalid_plan', index)
      settled.push(valid.postcondition)
    }
    if (isDeniedComputerApp(request.grant.bundleId)) return stop('denied_app', 0)
    // One confirmation covers the whole plan: every step carries its id, and it is spent here, once.
    const proposalId = (request.steps[0] as PlanStep).proposalId
    if (request.steps.some((step) => step.proposalId !== proposalId)) return stop('invalid_plan', 0)
    let consent: ComputerPlanConsent | null = null
    try {
      consent = deps.approvals.consume(proposalId, computerPlanDigest(request.grant, request.steps))
    } catch {
      consent = null
    }
    if (!consent) return stop('not_confirmed', 0)

    /** A snapshot taken after the previous step, still current because nothing has acted since. */
    let carried: ComputerSnapshot | null = null
    for (const [index, step] of request.steps.entries()) {
      const postcondition = settled[index] as Postcondition
      let looks = 0
      let key: string | null = null
      let evidence: ComputerActResult['evidence'] = 'none'
      let acted = false
      for (let attempt = 0; attempt < 2 && !acted; attempt += 1) {
        let snapshot: ComputerSnapshot
        if (carried) {
          snapshot = carried
          carried = null
        } else {
          const blocked = gate(index)
          if (blocked) return blocked
          if (looksUsed >= lookBudget) return stop('step_cap', index)
          looksUsed += 1
          looks += 1
          const seen = await raced(deps.port.snapshot(request.grant))
          if (seen === ABORTED) return stop('aborted', index)
          if (seen.status === 'refused') return stopForRefusal(seen.reason, index, null, stop)
          snapshot = seen.snapshot
        }
        const choice = chooseElement(snapshot, step, consent)
        if (choice.kind === 'none') return stop(choice.reason, index)

        const wire = {
          token: choice.element.token,
          action: step.action,
          ...(step.action === 'set-value' ? { value: step.value as string } : {})
        }
        const envelope = computerActEnvelope(step.proposalId, snapshot, wire)
        const blocked = gate(index)
        if (blocked) return blocked
        const outcome = await raced(deps.port.act({ ...wire, envelope, signal }))
        if (outcome === ABORTED) {
          return stop('aborted', index, { idempotencyKey: envelope.idempotencyKey, actInFlight: true })
        }
        key = envelope.idempotencyKey
        if (outcome.outcome === 'refused') {
          // Nothing was sent. A stale refusal earns one fresh look; everything else stops.
          if (outcome.reason && STALE.has(outcome.reason) && attempt === 0) {
            key = null
            continue
          }
          return stopForRefusal(outcome.reason ?? 'invalid_request', index, null, stop)
        }
        if (outcome.outcome === 'uncertain' || outcome.outcome === 'unverified') {
          return stop('effect_uncertain', index, { idempotencyKey: key })
        }
        if (outcome.outcome === 'failed') return stop('act_failed', index, { idempotencyKey: key })
        evidence = outcome.evidence
        acted = true
      }
      if (!acted) return stop('port_refused', index, { detail: 'stale_token' })

      // Observe again: the effect is only a success when the screen shows it.
      const blocked = gate(index)
      if (blocked) return { ...blocked, idempotencyKey: key } as ActionLoopResult
      if (looksUsed >= lookBudget) return stop('step_cap', index, { idempotencyKey: key })
      looksUsed += 1
      looks += 1
      const after = await raced(deps.port.snapshot(request.grant))
      if (after === ABORTED) return stop('aborted', index, { idempotencyKey: key })
      if (after.status === 'refused')
        return stop('postcondition_unproven', index, { detail: after.reason, idempotencyKey: key })
      if (!evaluatePostcondition(after.snapshot, postcondition)) {
        return stop('postcondition_failed', index, { idempotencyKey: key })
      }
      records.push({ index, action: step.action, looks, evidence })
      carried = after.snapshot
    }
    audit({ status: 'succeeded', steps: String(records.length) })
    return { status: 'succeeded', steps: records }
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}

function stopForRefusal(
  reason: ComputerRefusalReason,
  stepIndex: number,
  key: string | null,
  stop: (
    reason: LoopStopReason,
    stepIndex: number,
    extra?: { detail?: ComputerRefusalReason | null; idempotencyKey?: string | null }
  ) => ActionLoopResult
): ActionLoopResult {
  if (reason === 'meeting_active') return stop('meeting_active', stepIndex, { idempotencyKey: key })
  if (reason === 'cancelled' || reason === 'released') return stop('aborted', stepIndex, { idempotencyKey: key })
  if (reason === 'denied_app') return stop('denied_app', stepIndex, { idempotencyKey: key })
  return stop('port_refused', stepIndex, { detail: reason, idempotencyKey: key })
}
