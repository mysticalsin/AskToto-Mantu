import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createPushQueue, outboundActionId } from './pushQueue'
import { auditLog } from '../logger'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcp-push-queue-'))
  vi.clearAllMocks()
})

function makeQueue(opts: { now?: () => number; maxAttempts?: number } = {}) {
  return createPushQueue({ storePath: () => join(dir, 'mcp-push-queue.json'), ...opts })
}

const baseInput = {
  kind: 'clickup',
  action: 'create_task' as const,
  toolName: 'create_task',
  payload: { title: 'Follow up with Acme' }
}

describe('enqueue', () => {
  it('the same logical action enqueued twice collapses to one entry (idempotent)', () => {
    const q = makeQueue()
    const first = q.enqueue(baseInput)
    const second = q.enqueue(baseInput)
    expect(second.id).toBe(first.id)
    expect(q.pending()).toHaveLength(1)
  })

  it('a different payload gets its own queue entry', () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    q.enqueue({ ...baseInput, payload: { title: 'Different task' } })
    expect(q.pending()).toHaveLength(2)
  })

  it('persists to storePath as durable JSON, surviving a fresh queue instance', () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    const reopened = makeQueue()
    expect(reopened.pending()).toHaveLength(1)
    const onDisk = JSON.parse(readFileSync(join(dir, 'mcp-push-queue.json'), 'utf8'))
    expect(onDisk.actions).toHaveLength(1)
  })

  it('audits mcp.push.queued on enqueue', () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    expect(auditLog).toHaveBeenCalledWith(
      'mcp.push.queued',
      expect.objectContaining({ kind: 'clickup', action: 'create_task' })
    )
  })

  it('normalizes payload.confidential onto the action\u2019s own top-level flag', () => {
    const q = makeQueue()
    const action = q.enqueue({ ...baseInput, payload: { title: 'x', confidential: true } })
    expect(action.confidential).toBe(true)
  })
})

describe('processDue — confidential skip', () => {
  it('never calls pushFn for a confidential action, no matter how many ticks pass', async () => {
    const q = makeQueue()
    q.enqueue({ ...baseInput, confidential: true })
    const pushFn = vi.fn(async () => ({ ok: true }))
    const r1 = await q.processDue(pushFn)
    expect(pushFn).not.toHaveBeenCalled()
    expect(r1).toEqual({ processed: 0, succeeded: 0, deadLettered: 0, skippedConfidential: 1 })
    // Still there, still skipped, on a second tick — confidential is not a one-time drop.
    const r2 = await q.processDue(pushFn)
    expect(pushFn).not.toHaveBeenCalled()
    expect(r2.skippedConfidential).toBe(1)
    expect(q.pending()).toHaveLength(1)
  })

  it('a payload-level confidential flag (no top-level flag) is also honored', async () => {
    const q = makeQueue()
    q.enqueue({ ...baseInput, payload: { title: 'x', confidential: true } })
    const pushFn = vi.fn(async () => ({ ok: true }))
    await q.processDue(pushFn)
    expect(pushFn).not.toHaveBeenCalled()
  })
})

describe('processDue — success and retry', () => {
  it('removes the action once pushFn succeeds', async () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    const r = await q.processDue(async () => ({ ok: true }))
    expect(r).toEqual({ processed: 1, succeeded: 1, deadLettered: 0, skippedConfidential: 0 })
    expect(q.pending()).toHaveLength(0)
  })

  it('a failure schedules the next attempt in the future instead of retrying immediately', async () => {
    let now = 1_000_000
    const q = makeQueue({ now: () => now })
    q.enqueue(baseInput)
    await q.processDue(async () => ({ ok: false, error: 'timeout' }))
    const [action] = q.pending()
    expect(action.attempts).toBe(1)
    expect(action.lastError).toBe('timeout')
    expect(action.nextAt).toBeGreaterThan(now)

    // Not due yet — a tick right now must not call pushFn again.
    const pushFn = vi.fn(async () => ({ ok: true }))
    await q.processDue(pushFn)
    expect(pushFn).not.toHaveBeenCalled()

    // Once the clock passes nextAt, the same action is retried.
    now = action.nextAt + 1
    await q.processDue(pushFn)
    expect(pushFn).toHaveBeenCalledTimes(1)
  })

  it('dead-letters after maxAttempts consecutive failures and stops retrying', async () => {
    let now = 0
    const q = makeQueue({ now: () => now, maxAttempts: 2 })
    q.enqueue(baseInput)
    const pushFn = vi.fn(async () => ({ ok: false, error: 'boom' }))

    await q.processDue(pushFn) // attempt 1
    now = q.pending()[0].nextAt + 1
    await q.processDue(pushFn) // attempt 2 → dead-letter

    expect(pushFn).toHaveBeenCalledTimes(2)
    const [action] = q.pending()
    expect(action.deadLetter).toBe(true)
    expect(auditLog).toHaveBeenCalledWith('mcp.push.dead_letter', expect.objectContaining({ attempts: 2 }))

    // A dead-lettered action never fires again, even once its nextAt (from before dead-lettering) is due.
    now += 10_000
    const r = await q.processDue(pushFn)
    expect(pushFn).toHaveBeenCalledTimes(2)
    expect(r.processed).toBe(0)
  })

  it('a pushFn rejection is treated the same as an { ok: false } result, not an uncaught throw', async () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    await expect(
      q.processDue(async () => {
        throw new Error('network down')
      })
    ).resolves.toEqual({
      processed: 1,
      succeeded: 0,
      deadLettered: 0,
      skippedConfidential: 0
    })
    expect(q.pending()[0].lastError).toBe('network down')
  })

  it('overlapping processDue calls are single-flight (second returns zeros, never double-sends)', async () => {
    const q = makeQueue()
    q.enqueue(baseInput)
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const pushFn = vi.fn(async () => {
      await gate
      return { ok: true }
    })
    const first = q.processDue(pushFn)
    const second = await q.processDue(pushFn)
    expect(second).toEqual({ processed: 0, succeeded: 0, deadLettered: 0, skippedConfidential: 0 })
    release()
    await expect(first).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      deadLettered: 0,
      skippedConfidential: 0
    })
    expect(pushFn).toHaveBeenCalledTimes(1)
  })
})

describe('operator requeue', () => {
  it('requeue of a dead letter makes the id due again; confidential stays unsent', async () => {
    let now = 0
    const q = makeQueue({ now: () => now, maxAttempts: 1 })
    const action = q.enqueue(baseInput)
    await q.processDue(async () => ({ ok: false, error: 'boom' }))
    expect(q.get(action.id)?.deadLetter).toBe(true)
    const again = q.requeue(action.id)
    expect(again?.deadLetter).toBeUndefined()
    expect(again?.attempts).toBe(0)
    const r = await q.processIds([action.id], async () => ({ ok: true, result: { id: 'cu-9' } }))
    expect(r.succeeded).toBe(1)
    expect(r.results[0]?.result).toEqual({ id: 'cu-9' })

    const secret = q.enqueue({ ...baseInput, payload: { title: 'nope' }, confidential: true })
    expect(q.requeue(secret.id)).toBeNull()
    const skipped = await q.processIds([secret.id], async () => ({ ok: true }))
    expect(skipped.skippedConfidential).toBe(1)
  })

  it('outboundActionId is stable for the same content', () => {
    expect(outboundActionId(baseInput)).toBe(outboundActionId(baseInput))
    expect(outboundActionId({ ...baseInput, payload: { title: 'other' } })).not.toBe(outboundActionId(baseInput))
  })
})

describe('load — corrupt on-disk rows', () => {
  it('coerces a non-finite attempts field so retries can still dead-letter (never NaN forever)', async () => {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      join(dir, 'mcp-push-queue.json'),
      JSON.stringify({
        version: 1,
        actions: [
          {
            id: 'bad-attempts',
            kind: 'clickup',
            action: 'create_task',
            toolName: 'create_task',
            payload: { title: 'x' },
            attempts: 'oops',
            nextAt: 0
          }
        ]
      }),
      'utf8'
    )
    const q = makeQueue({ maxAttempts: 1 })
    const [action] = q.pending()
    expect(action.attempts).toBe(0) // sanitized on load
    await q.processDue(async () => ({ ok: false, error: 'fail' }))
    expect(q.pending()[0].deadLetter).toBe(true)
    expect(q.pending()[0].attempts).toBe(1)
  })

  it('drops rows missing required fields instead of crashing processDue', async () => {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      join(dir, 'mcp-push-queue.json'),
      JSON.stringify({
        version: 1,
        actions: [{ id: 'incomplete' }, { notAnAction: true }]
      }),
      'utf8'
    )
    const q = makeQueue()
    expect(q.pending()).toHaveLength(0)
    await expect(q.processDue(async () => ({ ok: true }))).resolves.toEqual({
      processed: 0,
      succeeded: 0,
      deadLettered: 0,
      skippedConfidential: 0
    })
  })
})

describe('sending state — one send per action at a time', () => {
  const deferred = () => {
    let resolve: (r: { ok: boolean; error?: string }) => void = () => {}
    const promise = new Promise<{ ok: boolean; error?: string }>((r) => (resolve = r))
    return { promise, resolve }
  }
  const secondInput = { ...baseInput, payload: { title: 'Second task' } }
  /** A send that waits on `gate` for `heldId` and succeeds at once for every other row. */
  const holding = (heldId: string, gate: Promise<{ ok: boolean; error?: string }>) =>
    vi.fn((action: { id: string }) => (action.id === heldId ? gate : Promise.resolve({ ok: true })))

  it('processDue skips an action whose live send holds the lease, then picks it up once released', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    const release = q.beginSend(a.id)
    expect(release).not.toBeNull()
    const push = vi.fn(async () => ({ ok: true }))

    expect((await q.processDue(push)).processed).toBe(0)
    expect(push).not.toHaveBeenCalled()

    release?.()
    expect((await q.processDue(push)).processed).toBe(1)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('a live send cannot start while the background batch is already sending that action', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    const gate = deferred()
    const batch = q.processDue(() => gate.promise)
    await Promise.resolve()

    expect(q.beginSend(a.id)).toBeNull()

    gate.resolve({ ok: true })
    await batch
    expect(q.beginSend(a.id)).not.toBeNull()
  })

  it('a second live send for the same action is refused until the first releases', () => {
    const q = makeQueue()
    const first = q.beginSend('abc')
    expect(first).not.toBeNull()
    expect(q.beginSend('abc')).toBeNull()
    first?.()
    expect(q.beginSend('abc')).not.toBeNull()
  })

  it('requeue during a send is deferred to settle: the operator reset is not overwritten by the failed attempt', async () => {
    let clock = 1_000_000
    const q = makeQueue({ now: () => clock, maxAttempts: 3 })
    const a = q.enqueue(baseInput)
    await q.processDue(async () => ({ ok: false, error: 'first' }))
    expect(q.get(a.id)?.attempts).toBe(1)
    clock += 60_000

    const gate = deferred()
    const batch = q.processDue(() => gate.promise)
    await Promise.resolve()
    expect(q.requeue(a.id)).not.toBeNull()
    gate.resolve({ ok: false, error: 'second' })
    await batch

    const after = q.get(a.id)
    expect(after?.attempts).toBe(0)
    expect(after?.deadLetter).toBeUndefined()
    expect(after?.nextAt).toBeLessThanOrEqual(clock)
  })

  it('requeue during a send that then succeeds leaves no row behind', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    const gate = deferred()
    const batch = q.processDue(() => gate.promise)
    await Promise.resolve()
    q.requeue(a.id)
    gate.resolve({ ok: true })
    await batch
    expect(q.get(a.id)).toBeUndefined()
  })

  it('processIds while a batch is running reports busy instead of an empty success', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    const gate = deferred()
    const batch = q.processDue(() => gate.promise)
    await Promise.resolve()

    const retry = vi.fn(async () => ({ ok: true }))
    const r = await q.processIds([a.id], retry)
    expect(r.busy).toBe(true)
    expect(retry).not.toHaveBeenCalled()

    gate.resolve({ ok: false, error: 'x' })
    await batch
    expect((await q.processIds([a.id], async () => ({ ok: true }))).busy).toBeUndefined()
  })

  it('a throw while accounting for a failed send does not leave the row stuck in sending', async () => {
    let clock = 1_000_000
    const q = makeQueue({ now: () => clock })
    const a = q.enqueue(baseInput)
    vi.mocked(auditLog).mockImplementation((event: string) => {
      if (event === 'mcp.push.retried') throw new Error('audit down')
    })
    try {
      await q.processDue(async () => ({ ok: false, error: 'x' })).catch(() => {})
    } finally {
      vi.mocked(auditLog).mockReset()
    }
    clock += 60_000
    const push = vi.fn(async () => ({ ok: true }))
    expect((await q.processDue(push)).processed).toBe(1)
    expect(push).toHaveBeenCalledTimes(1)
    expect(q.beginSend(a.id)).not.toBeNull()
  })

  it('a requeue deferred past a send audits mcp.push.operator_requeue when it is applied, not before', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    const gate = deferred()
    const batch = q.processDue(() => gate.promise)
    await Promise.resolve()
    q.requeue(a.id)
    expect(auditLog).not.toHaveBeenCalledWith('mcp.push.operator_requeue', expect.anything())
    gate.resolve({ ok: false, error: 'x' })
    await batch
    expect(auditLog).toHaveBeenCalledWith('mcp.push.operator_requeue', expect.objectContaining({ kind: 'clickup' }))
  })

  it('a live send that succeeds removes the same action from the queue; a failed one leaves it', async () => {
    const q = makeQueue()
    const a = q.enqueue(baseInput)
    await q.withSend(a.id, async () => ({ ok: false }))
    expect(q.get(a.id)).toBeDefined()
    await q.withSend(a.id, async () => ({ ok: true }))
    expect(q.get(a.id)).toBeUndefined()
    expect(makeQueue().pending()).toHaveLength(0) // persisted
  })

  it('a row a live send delivered while the batch waited on another row is not sent again by that batch', async () => {
    const q = makeQueue()
    const first = q.enqueue(baseInput)
    const second = q.enqueue(secondInput)
    const gate = deferred()
    const push = holding(first.id, gate.promise)
    const batch = q.processDue(push)
    await Promise.resolve()
    expect(push).toHaveBeenCalledTimes(1) // the batch is waiting on the first row

    // The live attempt for the second row goes out and succeeds while the batch still waits.
    expect(await q.withSend(second.id, async () => ({ ok: true }))).toEqual({ ok: true })
    expect(q.get(second.id)).toBeUndefined()

    gate.resolve({ ok: true })
    const r = await batch
    expect(push.mock.calls.map(([action]) => action.id)).toEqual([first.id])
    expect(r).toEqual({ processed: 1, succeeded: 1, deadLettered: 0, skippedConfidential: 0 })
  })

  it('a row queued again under the same id while the batch waited is left for the next tick, not sent from the stale copy', async () => {
    const q = makeQueue()
    const first = q.enqueue(baseInput)
    const second = q.enqueue(secondInput)
    const gate = deferred()
    const push = holding(first.id, gate.promise)
    const batch = q.processDue(push)
    await Promise.resolve()

    await q.withSend(second.id, async () => ({ ok: true })) // delivered live: the row leaves the queue
    const again = q.enqueue(secondInput) // a later live attempt failed: a fresh row under the same id
    expect(again.id).toBe(second.id)
    expect(again).not.toBe(second)

    gate.resolve({ ok: true })
    await batch
    expect(push.mock.calls.map(([action]) => action.id)).toEqual([first.id])
    expect(q.get(second.id)).toBe(again) // still queued, untouched

    await q.processDue(push) // the next tick sends the fresh row once
    expect(push.mock.calls.map(([action]) => action.id)).toEqual([first.id, second.id])
    expect(q.get(second.id)).toBeUndefined()
  })

  it('processIds does not report busy for a row a live send already delivered, even while a batch is running', async () => {
    const q = makeQueue()
    const first = q.enqueue(baseInput)
    const second = q.enqueue(secondInput)
    const gate = deferred()
    const batch = q.processDue(holding(first.id, gate.promise))
    await Promise.resolve()
    await q.withSend(second.id, async () => ({ ok: true })) // delivered live: nothing is queued for this id

    const retry = vi.fn(async () => ({ ok: true }))
    const r = await q.processIds([second.id], retry)
    expect(retry).not.toHaveBeenCalled()
    expect(r.results).toEqual([])
    expect(r.busy).toBeUndefined()

    gate.resolve({ ok: true })
    await batch
  })
})
