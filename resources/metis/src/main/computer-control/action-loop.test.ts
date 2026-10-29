import { describe, expect, it, vi } from 'vitest'
import type {
  ComputerActResult,
  ComputerElement,
  ComputerRefusalReason,
  ComputerSnapshot,
  ComputerSnapshotResult
} from '@shared/computer-control'
import { createEscapeRelease } from '../tasks/escape-release'
import { computerActEnvelope, type ComputerActRequest } from './computer-control'
import { runActionLoop, type ActionLoopDeps, type ActionLoopPort, type ActionLoopRequest } from './action-loop'
import { computerPlanDigest, createComputerPlanApprovalStore, type ComputerPlanApprovalStore } from './plan-approvals'
import type { PlanStep } from './action-selection'

const GRANT = { bundleId: 'com.example.mail', pid: 77 }
const PROPOSAL = 'b'.repeat(32)
const tok = (n: number): string => n.toString(16).padStart(32, '0')

function el(n: number, over: Partial<ComputerElement> = {}): ComputerElement {
  return {
    token: tok(n),
    parent: 0,
    role: 'AXTextField',
    subrole: null,
    label: null,
    value: null,
    enabled: true,
    focused: false,
    secure: false,
    frame: [0, 0, 1, 1],
    actions: ['focus', 'set-value', 'press'],
    ...over
  }
}

const SUBJECT = (value: string | null, focused = false) => el(1, { label: 'Subject', value, focused })

function snapshotOf(
  revision: number,
  elements: ComputerElement[],
  over: Partial<ComputerSnapshot> = {}
): ComputerSnapshot {
  return {
    pid: GRANT.pid,
    bundleId: GRANT.bundleId,
    windowId: 'w0123456789abcdef',
    revision,
    truncated: false,
    secureInput: false,
    elements: [el(0, { parent: null, role: 'AXWindow', label: 'Compose', actions: [] }), ...elements],
    ...over
  }
}

const verified = (): ComputerActResult => ({
  outcome: 'verified',
  reason: null,
  attempted: true,
  evidence: 'value_match',
  readback: null,
  receipt: null
})
const refused = (reason: ComputerRefusalReason): ComputerActResult => ({
  outcome: 'refused',
  reason,
  attempted: false,
  evidence: 'none',
  readback: null,
  receipt: null
})
const outcomeOnly = (outcome: ComputerActResult['outcome']): ComputerActResult => ({
  outcome,
  reason: null,
  attempted: true,
  evidence: 'none',
  readback: null,
  receipt: null
})

interface Script {
  /** The tree for each snapshot call, in order; the last repeats. */
  trees: Array<ComputerElement[] | ComputerSnapshotResult>
  acts: Array<ComputerActResult | (() => Promise<ComputerActResult>)>
}

function harness(script: Script, over: Partial<ActionLoopDeps> = {}) {
  let looks = 0
  let revision = 0
  let acted = 0
  const actCalls: ComputerActRequest[] = []
  const port: ActionLoopPort = {
    snapshot: vi.fn(async (): Promise<ComputerSnapshotResult> => {
      const entry = script.trees[Math.min(looks, script.trees.length - 1)] as ComputerElement[] | ComputerSnapshotResult
      looks += 1
      revision += 1
      if (!Array.isArray(entry)) return entry
      return { status: 'ok', snapshot: snapshotOf(revision, entry) }
    }),
    act: vi.fn(async (request) => {
      actCalls.push(request)
      const next = script.acts[Math.min(acted, script.acts.length - 1)]
      acted += 1
      if (!next) throw new Error('no scripted act')
      return typeof next === 'function' ? next() : next
    })
  }
  let clock = 0
  const audit = vi.fn()
  const deps: ActionLoopDeps = { port, approvals: createComputerPlanApprovalStore(), now: () => clock, audit, ...over }
  return { deps, port, actCalls, audit, advance: (ms: number) => (clock += ms), looks: () => looks }
}

/** What plan-confirm.ts does after the owner confirms the card: mint an approval for exactly this plan, then run it. */
function confirmedRun(deps: ActionLoopDeps, request: ActionLoopRequest, destructive = false) {
  ;(deps.approvals as ComputerPlanApprovalStore).mint({
    proposalId: request.steps[0]?.proposalId ?? PROPOSAL,
    planDigest: computerPlanDigest(request.grant, request.steps),
    destructive
  })
  return runActionLoop(deps, request)
}

const setSubject = (value: string, over: Partial<PlanStep> = {}): PlanStep => ({
  action: 'set-value',
  value,
  target: { role: 'AXTextField', labelEquals: 'Subject' },
  proposalId: PROPOSAL,
  ...over
})

describe('bounded action-selection loop (G42): observe, exclude, choose, act once, re-observe', () => {
  it('succeeds only when the port verified and the postcondition holds in the next snapshot', async () => {
    const h = harness({ trees: [[SUBJECT('old')], [SUBJECT('Hello')]], acts: [verified()] })
    const result = await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })
    expect(result).toMatchObject({ status: 'succeeded' })
    expect(h.actCalls).toHaveLength(1)
    const sent = h.actCalls[0] as ComputerActRequest
    expect(sent).toMatchObject({ token: tok(1), action: 'set-value', value: 'Hello' })
    // The envelope binds exactly this act on exactly the observed snapshot.
    expect(sent.envelope).toEqual(
      computerActEnvelope(
        PROPOSAL,
        { windowId: 'w0123456789abcdef', revision: 1 },
        { token: tok(1), action: 'set-value', value: 'Hello' }
      )
    )
  })

  it('does not call a verified act a success when the postcondition does not hold', async () => {
    const h = harness({ trees: [[SUBJECT('old')], [SUBJECT('something else')]], acts: [verified()] })
    const result = await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })
    expect(result).toMatchObject({ status: 'stopped', reason: 'postcondition_failed', stepIndex: 0 })
    expect(result.status === 'stopped' && result.idempotencyKey).toMatch(/^[0-9a-f]{64}$/)
  })

  it('stops with effect_uncertain, carrying the key for reconciliation, and never acts again', async () => {
    for (const outcome of ['uncertain', 'unverified'] as const) {
      const h = harness({ trees: [[SUBJECT('old')]], acts: [outcomeOnly(outcome)] })
      const result = await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello'), setSubject('Again')] })
      expect(result).toMatchObject({ status: 'stopped', reason: 'effect_uncertain', stepIndex: 0 })
      expect(h.actCalls).toHaveLength(1)
    }
    const failed = harness({ trees: [[SUBJECT('old')]], acts: [outcomeOnly('failed')] })
    expect(await confirmedRun(failed.deps, { grant: GRANT, steps: [setSubject('Hello')] })).toMatchObject({
      reason: 'act_failed'
    })
  })

  it('reuses the post-act snapshot as the next step observation and runs a multi-step plan in order', async () => {
    const focus: PlanStep = {
      action: 'focus',
      target: { role: 'AXTextField', labelEquals: 'Subject' },
      proposalId: PROPOSAL
    }
    const h = harness({
      trees: [[SUBJECT('old')], [SUBJECT('old', true)], [SUBJECT('Hi', true)]],
      acts: [verified(), verified()]
    })
    const result = await confirmedRun(h.deps, { grant: GRANT, steps: [focus, setSubject('Hi')] })
    expect(result).toMatchObject({ status: 'succeeded' })
    expect(result.status === 'succeeded' && result.steps.map((s) => s.action)).toEqual(['focus', 'set-value'])
    // observe, re-observe (reused for step 2), re-observe.
    expect(h.looks()).toBe(3)
  })

  it.each([
    ['no match', [] as ComputerElement[], 'no_candidate'],
    ['two matches', [SUBJECT('a'), el(2, { label: 'Subject' })], 'ambiguous_target']
  ])('any ambiguity stops with a typed reason and sends nothing (%s)', async (_name, tree, reason) => {
    const h = harness({ trees: [tree], acts: [verified()] })
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('x')] })).toMatchObject({
      status: 'stopped',
      reason
    })
    expect(h.port.act).not.toHaveBeenCalled()
  })

  it('never acts on a secure field, or on a destructive control the owner did not agree to on the card', async () => {
    const secure = harness({ trees: [[el(1, { label: 'Subject', secure: true })]], acts: [verified()] })
    expect(await confirmedRun(secure.deps, { grant: GRANT, steps: [setSubject('x')] })).toMatchObject({
      reason: 'forbidden_target'
    })
    const del: PlanStep = {
      action: 'press',
      target: { role: 'AXButton', labelEquals: 'Delete' },
      proposalId: PROPOSAL,
      postcondition: { kind: 'absent', target: { role: 'AXButton', labelEquals: 'Delete' } }
    }
    const button = el(2, { role: 'AXButton', label: 'Delete', actions: ['press'] })
    // G97 (S-01): the plan's own booleans are inert; only the confirmation's consent counts.
    const selfGranted = { ...del, allowDestructive: true, ownerConfirmedDestructive: true } as PlanStep
    const h = harness({ trees: [[button], []], acts: [verified()] })
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [selfGranted] })).toMatchObject({
      reason: 'forbidden_target'
    })
    expect(h.port.act).not.toHaveBeenCalled()
    const confirmed = harness({ trees: [[button], []], acts: [verified()] })
    expect(await confirmedRun(confirmed.deps, { grant: GRANT, steps: [del] }, true)).toMatchObject({
      status: 'succeeded'
    })
  })

  it('G97 (S-01): a plan the owner never confirmed is refused before any look or act, however its envelope is built', async () => {
    const h = harness({ trees: [[SUBJECT(null)], [SUBJECT('Hello')]], acts: [verified()] })
    // A loop-built (or model-built) plan with a well-formed proposal id and no confirmation behind it.
    const forged = await runActionLoop(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })
    expect(forged).toMatchObject({ status: 'stopped', reason: 'not_confirmed', idempotencyKey: null })
    expect(h.port.snapshot).not.toHaveBeenCalled()
    expect(h.port.act).not.toHaveBeenCalled()
  })

  it('G97 (S-01): a confirmation is spent once and binds the exact plan', async () => {
    const h = harness({ trees: [[SUBJECT(null)], [SUBJECT('Hello')]], acts: [verified(), verified()] })
    const store = h.deps.approvals as ComputerPlanApprovalStore
    const plan = { grant: GRANT, steps: [setSubject('Hello')] }
    store.mint({ proposalId: PROPOSAL, planDigest: computerPlanDigest(GRANT, plan.steps), destructive: false })
    // A different plan under the same confirmed id is refused, and burns the confirmation.
    expect(await runActionLoop(h.deps, { grant: GRANT, steps: [setSubject('Other')] })).toMatchObject({
      reason: 'not_confirmed'
    })
    expect(await runActionLoop(h.deps, plan)).toMatchObject({ reason: 'not_confirmed' })
    store.mint({ proposalId: PROPOSAL, planDigest: computerPlanDigest(GRANT, plan.steps), destructive: false })
    expect(await runActionLoop(h.deps, plan)).toMatchObject({ status: 'succeeded' })
    expect(await runActionLoop(h.deps, plan)).toMatchObject({ reason: 'not_confirmed' })
    expect(h.port.act).toHaveBeenCalledTimes(1)
  })

  it('G97 (S-01): every step of a plan carries the one confirmed proposal id', async () => {
    const h = harness({ trees: [[SUBJECT(null)]], acts: [verified()] })
    const mixed = [setSubject('a'), { ...setSubject('b'), proposalId: 'c'.repeat(32) }]
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: mixed })).toMatchObject({ reason: 'invalid_plan' })
    expect(h.port.snapshot).not.toHaveBeenCalled()
  })

  it('refuses a denied app before looking at it', async () => {
    const h = harness({ trees: [[SUBJECT('x')]], acts: [verified()] })
    const result = await confirmedRun(h.deps, {
      grant: { bundleId: 'com.apple.keychainaccess', pid: 5 },
      steps: [setSubject('x')]
    })
    expect(result).toMatchObject({ status: 'stopped', reason: 'denied_app' })
    expect(h.port.snapshot).not.toHaveBeenCalled()
  })

  it('refuses an invalid plan, an empty plan and a plan over the step cap before any look', async () => {
    const h = harness({ trees: [[SUBJECT('x')]], acts: [verified()] })
    const press: PlanStep = { action: 'press', target: { role: 'AXButton' }, proposalId: PROPOSAL }
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [press] })).toMatchObject({ reason: 'invalid_plan' })
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [] })).toMatchObject({ reason: 'invalid_plan' })
    const long = Array.from({ length: 4 }, () => setSubject('x'))
    expect(
      await confirmedRun({ ...h.deps, limits: { maxSteps: 3, deadlineMs: 60_000 } }, { grant: GRANT, steps: long })
    ).toMatchObject({ reason: 'step_cap' })
    expect(h.port.snapshot).not.toHaveBeenCalled()
  })

  it('re-observes once after a stale refusal (nothing was sent) and stops on a second one', async () => {
    const once = harness({
      trees: [[SUBJECT('old')], [SUBJECT('old')], [SUBJECT('Hello')]],
      acts: [refused('stale_token'), verified()]
    })
    expect(await confirmedRun(once.deps, { grant: GRANT, steps: [setSubject('Hello')] })).toMatchObject({
      status: 'succeeded'
    })
    expect(once.actCalls).toHaveLength(2)
    // Fresh envelope for the fresh snapshot.
    expect(once.actCalls[1]?.envelope.idempotencyKey).not.toBe(once.actCalls[0]?.envelope.idempotencyKey)

    const twice = harness({ trees: [[SUBJECT('old')]], acts: [refused('stale_token'), refused('target_changed')] })
    expect(await confirmedRun(twice.deps, { grant: GRANT, steps: [setSubject('Hello')] })).toMatchObject({
      reason: 'port_refused',
      detail: 'target_changed'
    })
    expect(twice.actCalls).toHaveLength(2)
  })

  it('maps the port refusals that mean "stop now"', async () => {
    const meeting = harness({ trees: [{ status: 'refused', reason: 'meeting_active' }], acts: [] })
    expect(await confirmedRun(meeting.deps, { grant: GRANT, steps: [setSubject('x')] })).toMatchObject({
      reason: 'meeting_active'
    })
    const permission = harness({ trees: [{ status: 'refused', reason: 'permission' }], acts: [] })
    expect(await confirmedRun(permission.deps, { grant: GRANT, steps: [setSubject('x')] })).toMatchObject({
      reason: 'port_refused',
      detail: 'permission'
    })
    const cancelled = harness({ trees: [[SUBJECT('old')]], acts: [refused('cancelled')] })
    expect(await confirmedRun(cancelled.deps, { grant: GRANT, steps: [setSubject('x')] })).toMatchObject({
      reason: 'aborted'
    })
  })

  it('stops with postcondition_unproven when the act verified but the re-observation was refused', async () => {
    const h = harness({
      trees: [[SUBJECT('old')], { status: 'refused', reason: 'helper_unavailable' }],
      acts: [verified()]
    })
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })).toMatchObject({
      reason: 'postcondition_unproven'
    })
  })
})

describe('bounded action-selection loop: caps and immediate aborts (G42, G06 lease, G40 Escape)', () => {
  it('stops at the wall-clock cap between calls, and at the lease deadline when that is sooner', async () => {
    const h = harness({ trees: [[SUBJECT('old')], [SUBJECT('Hello')]], acts: [verified()] })
    h.deps.port.snapshot = vi.fn(async () => {
      h.advance(40_000)
      return { status: 'ok', snapshot: snapshotOf(1, [SUBJECT('old')]) } as ComputerSnapshotResult
    })
    expect(
      await confirmedRun(
        { ...h.deps, limits: { maxSteps: 5, deadlineMs: 30_000 } },
        { grant: GRANT, steps: [setSubject('Hello')] }
      )
    ).toMatchObject({ status: 'stopped', reason: 'time_cap' })
    expect(h.port.act).not.toHaveBeenCalled()

    const leased = harness({ trees: [[SUBJECT('old')]], acts: [verified()] })
    expect(
      await confirmedRun(leased.deps, {
        grant: GRANT,
        steps: [setSubject('Hello')],
        lease: { signal: new AbortController().signal, expiresAt: -1 }
      })
    ).toMatchObject({ reason: 'time_cap' })
    expect(leased.port.snapshot).not.toHaveBeenCalled()
  })

  it('an already-aborted lease sends nothing, not even a look', async () => {
    const controller = new AbortController()
    controller.abort('revoked')
    const h = harness({ trees: [[SUBJECT('old')]], acts: [verified()] })
    expect(
      await confirmedRun(h.deps, {
        grant: GRANT,
        steps: [setSubject('x')],
        lease: { signal: controller.signal, expiresAt: 1e12 }
      })
    ).toMatchObject({
      status: 'stopped',
      reason: 'aborted',
      actInFlight: false
    })
    expect(h.port.snapshot).not.toHaveBeenCalled()
  })

  it('returns the moment Stop or sign-out aborts the lease, even while a look is still pending, and does not act', async () => {
    const controller = new AbortController()
    let finishLook: (value: ComputerSnapshotResult) => void = () => undefined
    const h = harness({ trees: [[SUBJECT('old')]], acts: [verified()] })
    h.deps.port.snapshot = vi.fn(() => new Promise<ComputerSnapshotResult>((resolve) => (finishLook = resolve)))
    const running = confirmedRun(h.deps, {
      grant: GRANT,
      steps: [setSubject('x')],
      lease: { signal: controller.signal, expiresAt: 1e12 }
    })
    controller.abort('revoked')
    expect(await running).toMatchObject({ status: 'stopped', reason: 'aborted', actInFlight: false })
    finishLook({ status: 'ok', snapshot: snapshotOf(1, [SUBJECT('old')]) })
    await Promise.resolve()
    expect(h.port.act).not.toHaveBeenCalled()
  })

  it('an abort during an act returns at once marked actInFlight, so the caller reconciles', async () => {
    const controller = new AbortController()
    const h = harness({ trees: [[SUBJECT('old')]], acts: [() => new Promise<ComputerActResult>(() => undefined)] })
    const running = confirmedRun(h.deps, {
      grant: GRANT,
      steps: [setSubject('x')],
      lease: { signal: controller.signal, expiresAt: 1e12 }
    })
    await vi.waitFor(() => expect(h.port.act).toHaveBeenCalled())
    controller.abort('revoked')
    expect(await running).toMatchObject({ status: 'stopped', reason: 'aborted', actInFlight: true })
  })

  it('stops when a meeting starts, before the next call', async () => {
    let recording = false
    const h = harness(
      { trees: [[SUBJECT('old')], [SUBJECT('Hello')]], acts: [verified()] },
      { isRecordingMeeting: () => recording }
    )
    h.deps.port.act = vi.fn(async () => {
      recording = true
      return verified()
    })
    expect(await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })).toMatchObject({
      status: 'stopped',
      reason: 'meeting_active'
    })
  })

  it('Escape, through the real hold, aborts the lease and the loop stops without a further call', async () => {
    const controller = new AbortController()
    let press: () => void = () => undefined
    const escape = createEscapeRelease({
      source: { arm: (onEscape) => ((press = onEscape), () => undefined) },
      now: () => 0,
      timers: { set: () => 0, clear: () => undefined },
      audit: () => undefined
    })
    const hold = escape.hold({
      actionId: 'act1',
      stop: () => controller.abort('revoked'),
      restoreFocus: async () => undefined
    })
    expect(hold).not.toBeNull()
    const h = harness({ trees: [[SUBJECT('old')]], acts: [verified()] })
    const original = h.deps.port.snapshot
    h.deps.port.snapshot = vi.fn(async (grant) => {
      press()
      return original(grant)
    })
    const result = await confirmedRun(h.deps, {
      grant: GRANT,
      steps: [setSubject('x')],
      lease: { signal: controller.signal, expiresAt: 1e12 }
    })
    expect(result).toMatchObject({ status: 'stopped', reason: 'aborted' })
    expect(h.port.act).not.toHaveBeenCalled()
  })

  it('audits one closed-word line per run and never any application text', async () => {
    const h = harness({ trees: [[SUBJECT('old')], [SUBJECT('Hello')]], acts: [verified()] })
    await confirmedRun(h.deps, { grant: GRANT, steps: [setSubject('Hello')] })
    expect(h.audit).toHaveBeenCalledTimes(1)
    const [event, metadata] = h.audit.mock.calls[0] as [string, Record<string, string>]
    expect(event).toBe('computer.loop')
    expect(metadata).toEqual({ status: 'succeeded', steps: '1' })
  })
})
