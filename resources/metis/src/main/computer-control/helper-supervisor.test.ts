import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type {
  ComputerActResult,
  ComputerElement,
  ComputerSnapshot,
  ComputerSnapshotResult
} from '@shared/computer-control'
import { computerActEnvelope, type ComputerActRequest, type ComputerControlPort } from './computer-control'
import { superviseComputerControl, type SupervisorPolicy } from './helper-supervisor'
import { createComputerReceiptLog, type ComputerReceiptIo } from './receipt-log'

const GRANT = { bundleId: 'com.example.notes', pid: 4242 }
const PID = 'c'.repeat(24)
const PROPOSAL = 'a'.repeat(32)
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const POLICY: SupervisorPolicy = { maxRestarts: 2, windowMs: 60_000, backoffMs: [100, 500] }

const element = (token: string, over: Partial<ComputerElement> = {}): ComputerElement => ({
  token,
  parent: 0,
  role: 'AXTextField',
  subrole: null,
  label: 'Subject',
  value: 'old',
  enabled: true,
  focused: false,
  secure: false,
  frame: [0, 0, 10, 10],
  actions: ['focus', 'set-value', 'press'],
  ...over
})

const windowNode = (): ComputerElement =>
  element('w'.repeat(32), { parent: null, role: 'AXWindow', label: 'Draft', value: null, actions: [] })

function snapshotOf(revision: number, nodes: ComputerElement[]): ComputerSnapshot {
  return {
    pid: GRANT.pid,
    bundleId: GRANT.bundleId,
    windowId: 'w0123456789abcdef',
    revision,
    truncated: false,
    secureInput: false,
    elements: [windowNode(), ...nodes]
  }
}

const result = (over: Partial<ComputerActResult>): ComputerActResult => ({
  outcome: 'verified',
  reason: null,
  attempted: true,
  evidence: 'value_match',
  readback: null,
  receipt: null,
  ...over
})

function memoryIo(): ComputerReceiptIo & { files: Map<string, string>; fail: boolean } {
  const files = new Map<string, string>()
  const io = {
    files,
    fail: false,
    async read(pid: string) {
      return files.get(pid) ?? null
    },
    async write(pid: string, text: string) {
      if (io.fail) throw new Error('ENOSPC')
      files.set(pid, text)
    }
  }
  return io
}

interface World {
  /** The element tree the next snapshot shows. */
  tree: () => ComputerElement[]
  /** What the next act does. */
  onAct: (request: ComputerActRequest) => ComputerActResult
  helperDown: boolean
}

function setup(policy: SupervisorPolicy = POLICY) {
  let clock = 1_000_000
  let revision = 0
  const world: World = {
    tree: () => [element('f'.repeat(32))],
    onAct: () => result({}),
    helperDown: false
  }
  const acts: ComputerActRequest[] = []
  const inner: ComputerControlPort = {
    status: vi.fn(async () =>
      world.helperDown
        ? ({ available: false, reason: 'helper_unavailable' } as const)
        : ({ available: true, accessibility: 'granted', secureInput: false } as const)
    ),
    snapshot: vi.fn(async (): Promise<ComputerSnapshotResult> => {
      if (world.helperDown) return { status: 'refused', reason: 'helper_unavailable' }
      revision += 1
      return { status: 'ok', snapshot: snapshotOf(revision, world.tree()) }
    }),
    act: vi.fn(async (request) => {
      acts.push(request)
      return world.onAct(request)
    }),
    release: vi.fn()
  }
  const io = memoryIo()
  const receipts = createComputerReceiptLog({ io, scope: () => PID, now: () => clock })
  const audit = vi.fn()
  const control = superviseComputerControl({ inner, receipts, now: () => clock, audit, policy })
  const look = async () => {
    const r = await control.snapshot(GRANT)
    if (r.status !== 'ok') throw new Error(`refused ${r.reason}`)
    return r.snapshot
  }
  const actOn = async (
    snapshot: ComputerSnapshot,
    token: string,
    action: ComputerActRequest['action'],
    value?: string,
    proposal = PROPOSAL
  ) => {
    const request = { token, action, ...(value === undefined ? {} : { value }) }
    const envelope = computerActEnvelope(proposal, snapshot, request)
    return { request: { ...request, envelope }, outcome: await control.act({ ...request, envelope }) }
  }
  return {
    control,
    inner,
    world,
    io,
    receipts,
    audit,
    acts,
    look,
    actOn,
    advance: (ms: number) => (clock += ms),
    now: () => clock
  }
}

const FIELD = 'f'.repeat(32)

describe('helper supervisor: bounded restarts with backoff (G39)', () => {
  it('passes calls straight through while the helper is healthy', async () => {
    const t = setup()
    expect(await t.control.status()).toMatchObject({ available: true })
    const snap = await t.look()
    expect(snap.elements).toHaveLength(2)
    expect(t.control.health()).toEqual({ state: 'healthy', restartsInWindow: 0, retryAt: null })
  })

  it('holds calls during the backoff after a helper loss, then lets one restart through', async () => {
    const t = setup()
    t.world.helperDown = true
    expect(await t.control.snapshot(GRANT)).toEqual({ status: 'refused', reason: 'helper_unavailable' })
    expect(t.inner.snapshot).toHaveBeenCalledTimes(1)
    // Inside the backoff the helper is not even asked.
    expect(await t.control.snapshot(GRANT)).toEqual({ status: 'refused', reason: 'helper_unavailable' })
    expect(await t.control.status()).toEqual({ available: false, reason: 'helper_unavailable' })
    expect(t.inner.snapshot).toHaveBeenCalledTimes(1)
    expect(t.control.health().state).toBe('backoff')
    t.advance(100)
    t.world.helperDown = false
    expect((await t.control.snapshot(GRANT)).status).toBe('ok')
    expect(t.control.health().state).toBe('healthy')
  })

  it('backoff grows with consecutive losses and never past its last step', async () => {
    const t = setup({ maxRestarts: 9, windowMs: 60_000, backoffMs: [100, 500] })
    t.world.helperDown = true
    const start = t.now()
    await t.control.snapshot(GRANT)
    expect(t.control.health().retryAt).toBe(start + 100)
    t.advance(100)
    await t.control.snapshot(GRANT)
    expect(t.control.health().retryAt).toBe(start + 100 + 500)
    t.advance(500)
    await t.control.snapshot(GRANT)
    expect(t.control.health().retryAt).toBe(start + 600 + 500)
  })

  it('exhausts the budget with a typed helper_unavailable that does not touch the helper, and recovers when the window passes', async () => {
    const t = setup()
    t.world.helperDown = true
    for (let i = 0; i < 3; i += 1) {
      await t.control.snapshot(GRANT)
      t.advance(600)
    }
    expect(t.control.health().state).toBe('exhausted')
    const calls = vi.mocked(t.inner.snapshot).mock.calls.length
    t.world.helperDown = false
    t.advance(1_000)
    expect(await t.control.snapshot(GRANT)).toEqual({ status: 'refused', reason: 'helper_unavailable' })
    const act = await t.control.act({
      token: FIELD,
      action: 'focus',
      envelope: computerActEnvelope(PROPOSAL, { windowId: 'w', revision: 1 }, { token: FIELD, action: 'focus' })
    })
    expect(act).toMatchObject({ outcome: 'refused', reason: 'helper_unavailable', attempted: false })
    expect(vi.mocked(t.inner.snapshot).mock.calls.length).toBe(calls)
    t.advance(60_000)
    expect((await t.control.snapshot(GRANT)).status).toBe('ok')
  })

  it('a deliberate release (Escape, Stop, sign-out) is not a failure and spends no restart', async () => {
    const t = setup()
    await t.look()
    t.control.release('escape')
    expect(t.inner.release).toHaveBeenCalledWith('escape')
    expect(t.control.health()).toEqual({ state: 'healthy', restartsInWindow: 0, retryAt: null })
  })

  it('audits holds with closed words only', async () => {
    const t = setup()
    t.world.helperDown = true
    await t.control.snapshot(GRANT)
    await t.control.snapshot(GRANT)
    for (const [event, metadata] of t.audit.mock.calls) {
      expect(event).toBe('computer.supervisor')
      for (const value of Object.values(metadata as Record<string, string>)) expect(value).toMatch(/^[a-z_0-9]+$/)
    }
  })
})

describe('helper supervisor: durable receipt before every dispatch (G39)', () => {
  it('writes the intent before the helper is asked and settles it with the outcome', async () => {
    const t = setup()
    const snap = await t.look()
    let seenDuringAct: string | undefined
    t.world.onAct = () => {
      seenDuringAct = [...t.io.files.values()][0]
      return result({})
    }
    const { request, outcome } = await t.actOn(snap, FIELD, 'set-value', 'new')
    expect(outcome.outcome).toBe('verified')
    expect(seenDuringAct).toContain(request.envelope.idempotencyKey)
    expect(seenDuringAct).toContain('dispatching')
    const [entry] = await t.receipts.entries()
    expect(entry).toMatchObject({ key: request.envelope.idempotencyKey, action: 'set-value', state: 'verified' })
  })

  it('never writes a label, a value or a token to the log', async () => {
    const t = setup()
    const snap = await t.look()
    await t.actOn(snap, FIELD, 'set-value', 'my-secret-text-value')
    const text = JSON.stringify([...t.io.files.values()])
    for (const forbidden of ['my-secret-text-value', 'Subject', 'Draft', FIELD]) expect(text).not.toContain(forbidden)
  })

  it('sends nothing when the receipt cannot be written first', async () => {
    const t = setup()
    const snap = await t.look()
    t.io.fail = true
    const { outcome } = await t.actOn(snap, FIELD, 'set-value', 'new')
    expect(outcome).toMatchObject({ outcome: 'refused', reason: 'receipt_unavailable', attempted: false })
    expect(t.inner.act).not.toHaveBeenCalled()
  })

  it('drops the record of an act the port refused before sending anything', async () => {
    const t = setup()
    const snap = await t.look()
    t.world.onAct = () => result({ outcome: 'refused', reason: 'not_enabled', attempted: false, evidence: 'none' })
    await t.actOn(snap, FIELD, 'focus')
    expect(await t.receipts.entries()).toEqual([])
  })

  it('refuses a key that is already on record, across a restart of Métis too', async () => {
    const t = setup()
    const snap = await t.look()
    const first = await t.actOn(snap, FIELD, 'press')
    expect(first.outcome.outcome).toBe('verified')
    const again = await t.control.act(first.request)
    expect(again).toMatchObject({ outcome: 'refused', reason: 'replay_blocked', attempted: false })
    expect(t.inner.act).toHaveBeenCalledTimes(1)
  })
})

describe('helper supervisor: reconcile before any replay (G39)', () => {
  const uncertain = (): ComputerActResult =>
    result({ outcome: 'uncertain', attempted: true, evidence: 'none', readback: null })

  async function crashed(action: 'set-value' | 'focus' | 'press' | 'select', value?: string) {
    const t = setup()
    const snap = await t.look()
    t.world.onAct = uncertain
    const done = await t.actOn(snap, FIELD, action, value)
    expect(done.outcome.outcome).toBe('uncertain')
    t.advance(1_000)
    return { t, ...done }
  }

  it('marks an uncertain act on record, counts the lost helper, and keeps it unresolved', async () => {
    const { t, request } = await crashed('set-value', 'new')
    expect((await t.receipts.entries())[0]).toMatchObject({ key: request.envelope.idempotencyKey, state: 'uncertain' })
    expect(t.control.health().restartsInWindow).toBe(1)
  })

  it('reports applied, without replaying, when the effect is visible after the restart', async () => {
    const { t, request } = await crashed('set-value', 'new')
    t.world.tree = () => [element(FIELD, { value: 'new' })]
    const report = await t.control.reconcile(request.envelope.idempotencyKey)
    expect(report).toEqual({ verdict: 'applied', basis: 'effect_present' })
    const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL, value: 'new' })
    expect(replay).toMatchObject({ replayed: false, verdict: 'applied' })
    expect(t.inner.act).toHaveBeenCalledTimes(1)
    expect((await t.receipts.entries())[0]?.reconciled).toBe('applied')
  })

  it('replays once, with a fresh token and envelope, only when the element is provably unchanged', async () => {
    const { t, request } = await crashed('set-value', 'new')
    t.world.tree = () => [element(FIELD, { token: 'e'.repeat(32), value: 'old' })]
    t.world.onAct = () => result({})
    const key = request.envelope.idempotencyKey
    const replay = await t.control.replay(key, { proposalId: PROPOSAL, value: 'new' })
    expect(replay.replayed).toBe(true)
    const sent = vi.mocked(t.inner.act).mock.calls.at(-1)?.[0] as ComputerActRequest
    expect(sent.token).toBe('e'.repeat(32))
    expect(sent.value).toBe('new')
    expect(sent.envelope.idempotencyKey).not.toBe(key)
    const entries = await t.receipts.entries()
    expect(entries.find((e) => e.key === key)).toMatchObject({ reconciled: 'not_applied' })
    expect(entries.find((e) => e.key === key)?.replayedBy).toBe(sent.envelope.idempotencyKey)
    expect(entries.find((e) => e.key === sent.envelope.idempotencyKey)?.replayOf).toBe(key)
    // At most one replay of one act.
    expect(await t.control.replay(key, { proposalId: PROPOSAL, value: 'new' })).toMatchObject({
      replayed: false,
      basis: 'already_replayed'
    })
  })

  it('does not replay when the element changed to something else (unproven)', async () => {
    const { t, request } = await crashed('set-value', 'new')
    t.world.tree = () => [element(FIELD, { value: 'something the owner typed' })]
    const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL, value: 'new' })
    expect(replay).toMatchObject({ replayed: false, verdict: 'unknown', basis: 'unproven' })
    expect(t.inner.act).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['none', [] as ComputerElement[], 'target_missing'],
    ['two', [element('1'.repeat(32), { value: 'old' }), element('2'.repeat(32), { value: 'old' })], 'ambiguous_target']
  ])('does not replay when the target matches %s elements', async (_name, tree, basis) => {
    const { t, request } = await crashed('set-value', 'new')
    t.world.tree = () => tree
    const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL, value: 'new' })
    expect(replay).toMatchObject({ replayed: false, verdict: 'unknown', basis })
    expect(t.inner.act).toHaveBeenCalledTimes(1)
  })

  it('never replays a press or a select: their effect cannot be proven absent', async () => {
    for (const action of ['press', 'select'] as const) {
      const { t, request } = await crashed(action)
      const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL })
      expect(replay).toMatchObject({ replayed: false, verdict: 'unknown', basis: 'unproven' })
      expect(t.inner.act).toHaveBeenCalledTimes(1)
    }
  })

  it('replays a focus only when the field is unfocused now and was before', async () => {
    const { t, request } = await crashed('focus')
    t.world.tree = () => [element(FIELD, { focused: false })]
    const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL })
    expect(replay.replayed).toBe(true)
  })

  it('reports a focus that landed as applied', async () => {
    const { t, request } = await crashed('focus')
    t.world.tree = () => [element(FIELD, { focused: true })]
    expect(await t.control.reconcile(request.envelope.idempotencyKey)).toEqual({
      verdict: 'applied',
      basis: 'effect_present'
    })
  })

  it('refuses to replay a different value than the one that was sent', async () => {
    const { t, request } = await crashed('set-value', 'new')
    const replay = await t.control.replay(request.envelope.idempotencyKey, { proposalId: PROPOSAL, value: 'other' })
    expect(replay).toMatchObject({ replayed: false, basis: 'value_mismatch' })
    expect(sha('new')).not.toBe(sha('other'))
  })

  it('knows nothing of an act it did not see: after a restart of Métis the log alone never authorises a replay', async () => {
    const { t, request } = await crashed('set-value', 'new')
    const reborn = superviseComputerControl({
      inner: t.inner,
      receipts: createComputerReceiptLog({ io: t.io, scope: () => PID, now: () => 5 }),
      now: () => 5,
      policy: POLICY
    })
    const key = request.envelope.idempotencyKey
    expect(await reborn.replay(key, { proposalId: PROPOSAL, value: 'new' })).toMatchObject({
      replayed: false,
      basis: 'unknown_act'
    })
    expect(await reborn.reconcile(key)).toMatchObject({ verdict: 'unknown', basis: 'unknown_act' })
  })

  it('holds the replay while the helper is unavailable, and a release forgets every pending act', async () => {
    const { t, request } = await crashed('set-value', 'new')
    t.world.helperDown = true
    expect(await t.control.reconcile(request.envelope.idempotencyKey)).toMatchObject({
      verdict: 'unknown',
      basis: 'unavailable'
    })
    t.world.helperDown = false
    t.advance(60_000)
    t.control.release('stop')
    expect(await t.control.reconcile(request.envelope.idempotencyKey)).toMatchObject({ basis: 'unknown_act' })
  })

  it('an unverified act is reconciled the same way: the effect may or may not have happened', async () => {
    const t = setup()
    const snap = await t.look()
    t.world.onAct = () => result({ outcome: 'unverified', evidence: 'none' })
    const { request } = await t.actOn(snap, FIELD, 'set-value', 'new')
    t.world.tree = () => [element(FIELD, { value: 'new' })]
    expect(await t.control.reconcile(request.envelope.idempotencyKey)).toMatchObject({ verdict: 'applied' })
  })
})

describe('helper supervisor: a release is final for calls that were already in flight', () => {
  const uncertain = () => result({ outcome: 'uncertain', evidence: 'none', attempted: true })

  it('an act still awaiting the port when release() runs leaves no pending record behind', async () => {
    const t = setup()
    const snap = await t.look()
    let finish: (r: ComputerActResult) => void = () => {}
    vi.mocked(t.inner.act).mockImplementationOnce(() => new Promise<ComputerActResult>((resolve) => (finish = resolve)))
    const request = { token: FIELD, action: 'set-value' as const, value: 'new' }
    const envelope = computerActEnvelope(PROPOSAL, snap, request)
    const inFlight = t.control.act({ ...request, envelope })
    await vi.waitFor(() => expect(t.inner.act).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    finish(uncertain())
    await inFlight
    t.advance(1_000)

    const key = envelope.idempotencyKey
    expect(await t.control.reconcile(key)).toMatchObject({ verdict: 'unknown', basis: 'unknown_act' })
    expect(await t.control.replay(key, { proposalId: PROPOSAL, value: 'new' })).toMatchObject({
      replayed: false,
      basis: 'unknown_act'
    })
  })

  it('a snapshot still awaiting the port when release() runs does not re-arm the element cache', async () => {
    const t = setup()
    let finish: (r: ComputerSnapshotResult) => void = () => {}
    vi.mocked(t.inner.snapshot).mockImplementationOnce(
      () => new Promise<ComputerSnapshotResult>((resolve) => (finish = resolve))
    )
    const pendingSnap = t.control.snapshot(GRANT)
    await vi.waitFor(() => expect(t.inner.snapshot).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    const stale = snapshotOf(1, [element(FIELD)])
    finish({ status: 'ok', snapshot: stale })
    await pendingSnap

    // With the cache re-armed, this uncertain act would record a pending entry on the released grant.
    t.world.onAct = uncertain
    const request = { token: FIELD, action: 'set-value' as const, value: 'new' }
    const envelope = computerActEnvelope(PROPOSAL, stale, request)
    await t.control.act({ ...request, envelope })
    t.advance(1_000)

    expect(await t.control.reconcile(envelope.idempotencyKey)).toMatchObject({
      verdict: 'unknown',
      basis: 'unknown_act'
    })
  })

  it('an act held at receipts.begin when release() runs never reaches the port, and its receipt is dropped', async () => {
    const t = setup()
    const snap = await t.look()
    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    vi.spyOn(t.receipts, 'begin').mockImplementationOnce(async () => {
      await gate
      return 'ok'
    })
    const drop = vi.spyOn(t.receipts, 'drop')
    const request = { token: FIELD, action: 'focus' as const }
    const envelope = computerActEnvelope(PROPOSAL, snap, request)
    const inFlight = t.control.act({ ...request, envelope })
    await vi.waitFor(() => expect(t.receipts.begin).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    open()
    const out = await inFlight

    expect(t.inner.act).not.toHaveBeenCalled()
    expect(out.attempted).toBe(false)
    expect(drop).toHaveBeenCalledWith(envelope.idempotencyKey)
  })

  it('an older act resolving uncertain after release spends no restart, sets no backoff and keeps a newer snapshot', async () => {
    const t = setup()
    const snap = await t.look()
    let finish: (r: ComputerActResult) => void = () => {}
    vi.mocked(t.inner.act).mockImplementationOnce(() => new Promise<ComputerActResult>((resolve) => (finish = resolve)))
    const request = { token: FIELD, action: 'set-value' as const, value: 'new' }
    const envelope = computerActEnvelope(PROPOSAL, snap, request)
    const inFlight = t.control.act({ ...request, envelope })
    await vi.waitFor(() => expect(t.inner.act).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    const newer = await t.look() // a new owner's snapshot, taken after the release
    finish(uncertain())
    await inFlight

    expect(t.control.health()).toEqual({ state: 'healthy', restartsInWindow: 0, retryAt: null })
    // The newer snapshot's cache survived: an uncertain act on it is still reconcilable.
    t.world.onAct = uncertain
    const second = { token: FIELD, action: 'set-value' as const, value: 'newer' }
    const env2 = computerActEnvelope('b'.repeat(32), newer, second)
    await t.control.act({ ...second, envelope: env2 })
    t.advance(1_000)
    expect(await t.control.reconcile(env2.idempotencyKey)).not.toMatchObject({ basis: 'unknown_act' })
  })

  it('a snapshot resolving ok after release does not clear a newer backoff', async () => {
    const t = setup()
    let finish: (r: ComputerSnapshotResult) => void = () => {}
    vi.mocked(t.inner.snapshot).mockImplementationOnce(
      () => new Promise<ComputerSnapshotResult>((resolve) => (finish = resolve))
    )
    const older = t.control.snapshot(GRANT)
    await vi.waitFor(() => expect(t.inner.snapshot).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    t.world.helperDown = true
    await t.control.snapshot(GRANT) // the new owner's call loses the helper: backoff
    expect(t.control.health().state).toBe('backoff')
    finish({ status: 'ok', snapshot: snapshotOf(1, [element(FIELD)]) })
    await older

    expect(t.control.health().state).toBe('backoff')
  })

  it('a status answer arriving after release spends no restart', async () => {
    const t = setup()
    let finish: (r: Awaited<ReturnType<ComputerControlPort['status']>>) => void = () => {}
    vi.mocked(t.inner.status).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const pendingStatus = t.control.status()
    await vi.waitFor(() => expect(t.inner.status).toHaveBeenCalledTimes(1))

    t.control.release('stop')
    finish({ available: false, reason: 'helper_unavailable' })
    await pendingStatus

    expect(t.control.health()).toEqual({ state: 'healthy', restartsInWindow: 0, retryAt: null })
  })
})
