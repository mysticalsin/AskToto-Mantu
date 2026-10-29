import { describe, expect, it } from 'vitest'
import { SessionAbortedError, SessionBackoffError, createSessionGate, isTlsInspectionError } from './session'

const deferred = <T = void>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('session gate concurrency', () => {
  it('runs at most 2 per server and 4 globally; the rest queue in order', async () => {
    const gate = createSessionGate()
    const gates = Array.from({ length: 6 }, () => deferred())
    const started: number[] = []
    const runs = gates.map((g, i) =>
      gate.run(i < 3 ? 'a' : `s${i}`, async () => {
        started.push(i)
        await g.promise
      })
    )
    await tick()
    // a:0,1 run (2 per server), a:2 queued; s3,s4 run -> global 4 reached; s5 queued.
    expect(started).toEqual([0, 1, 3, 4])
    gates[0]!.resolve()
    await tick()
    expect(started).toEqual([0, 1, 3, 4, 2])
    gates[3]!.resolve()
    await tick()
    expect(started).toEqual([0, 1, 3, 4, 2, 5])
    for (const g of gates) g.resolve()
    await Promise.all(runs)
  })

  it('a queued call honours abort without ever starting, and frees nothing it never held', async () => {
    const gate = createSessionGate({ perServer: 1 })
    const hold = deferred()
    let started = 0
    const first = gate.run('a', async () => {
      started++
      await hold.promise
    })
    const ac = new AbortController()
    const queued = gate.run(
      'a',
      async () => {
        started++
      },
      ac.signal
    )
    const outcome = queued.catch((e: unknown) => e)
    await tick()
    ac.abort()
    expect(await outcome).toBeInstanceOf(SessionAbortedError)
    hold.resolve()
    await first
    await tick()
    expect(started).toBe(1)
    // the slot is usable again
    await expect(gate.run('a', async () => 'ok')).resolves.toBe('ok')
  })

  it('an already-aborted signal is refused before queueing', async () => {
    const gate = createSessionGate()
    const ac = new AbortController()
    ac.abort()
    await expect(gate.run('a', async () => 1, ac.signal)).rejects.toBeInstanceOf(SessionAbortedError)
  })

  it('passes the signal to the task', async () => {
    const gate = createSessionGate()
    const ac = new AbortController()
    let seen: AbortSignal | undefined
    await gate.run(
      'a',
      async (s) => {
        seen = s
      },
      ac.signal
    )
    expect(seen).toBe(ac.signal)
  })
})

describe('session gate backoff', () => {
  const boom = () => Promise.reject(new Error('down'))
  const fail = async (gate: ReturnType<typeof createSessionGate>, key = 'a') => {
    await gate.run(key, boom).catch(() => undefined)
  }

  it('3 consecutive failures open a 1s window; calls fail fast until it passes, then the window doubles', async () => {
    let now = 0
    const gate = createSessionGate({ now: () => now })
    for (let i = 0; i < 3; i++) await fail(gate)
    let ran = false
    await expect(
      gate.run('a', async () => {
        ran = true
      })
    ).rejects.toBeInstanceOf(SessionBackoffError)
    expect(ran).toBe(false)
    now = 999
    await expect(gate.run('a', async () => 1)).rejects.toBeInstanceOf(SessionBackoffError)
    now = 1000
    await fail(gate) // 4th failure -> 2s
    now = 2999
    await expect(gate.run('a', async () => 1)).rejects.toBeInstanceOf(SessionBackoffError)
    now = 3000
    await fail(gate) // 5th -> 4s
    now = 6999
    await expect(gate.run('a', async () => 1)).rejects.toBeInstanceOf(SessionBackoffError)
    now = 7000
    await expect(gate.run('a', async () => 'ok')).resolves.toBe('ok')
    // success resets the count: two more failures do not trip it
    await fail(gate)
    await fail(gate)
    await expect(gate.run('a', async () => 'ok')).resolves.toBe('ok')
  })

  it('the window is capped at 5 minutes', async () => {
    let now = 0
    const gate = createSessionGate({ now: () => now })
    for (let i = 0; i < 30; i++) {
      await fail(gate)
      now += 10 * 60_000
    }
    await fail(gate)
    now += 299_999
    await expect(gate.run('a', async () => 1)).rejects.toBeInstanceOf(SessionBackoffError)
    now += 1
    await expect(gate.run('a', async () => 1)).resolves.toBe(1)
  })

  it('is per server, and caller aborts do not count as failures', async () => {
    const gate = createSessionGate({ now: () => 0 })
    for (let i = 0; i < 3; i++) await fail(gate, 'a')
    await expect(gate.run('b', async () => 'ok')).resolves.toBe('ok')
    for (let i = 0; i < 5; i++) {
      const ac = new AbortController()
      await gate
        .run(
          'c',
          async () => {
            ac.abort()
            throw new Error('x')
          },
          ac.signal
        )
        .catch(() => undefined)
    }
    await expect(gate.run('c', async () => 'ok')).resolves.toBe('ok')
  })
})

describe('TLS inspection classification', () => {
  const withCode = (code: string) => {
    const inner = Object.assign(new Error('internal text with host corp.example'), { code })
    return new TypeError('fetch failed', { cause: inner })
  }
  it.each([
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'CERT_UNTRUSTED'
  ])('%s', (code) => {
    expect(isTlsInspectionError(withCode(code))).toBe(true)
  })
  it('does not match other failures', () => {
    expect(isTlsInspectionError(withCode('ECONNREFUSED'))).toBe(false)
    expect(isTlsInspectionError(new Error('SELF_SIGNED_CERT_IN_CHAIN'))).toBe(false)
    expect(isTlsInspectionError('x')).toBe(false)
  })
})
