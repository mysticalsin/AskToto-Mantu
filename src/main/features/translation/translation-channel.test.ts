import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import type { LiveTranslationTarget } from '@shared/live-translation'
import {
  TRANSLATION_CONCURRENCY,
  TRANSLATION_MAX_PENDING,
  createTranslationChannels,
  type TranslateOutcome,
  type TranslateRequest,
  type TranslationLogCode,
  type TranslationUtterance
} from './translation-channel'

const FRAME = { processId: 4, routingId: 2 }
const STARTED = 1_700_000_000_000
const SCOPE = { tenantId: 't1', userId: 'u1', sessionId: 's1' }

interface Call {
  request: TranslateRequest
  signal: AbortSignal
  resolve(outcome: TranslateOutcome): void
  settled?: boolean
}

function setup(initial: LiveTranslationTarget = 'en') {
  const target = { current: initial }
  const calls: Call[] = []
  const pushes: Array<{ kind: string; payload: Record<string, unknown> }> = []
  const logs: TranslationLogCode[] = []
  const channels = createTranslationChannels({
    readTarget: () => target.current,
    translate: (request, signal) =>
      new Promise<TranslateOutcome>((resolve) => {
        calls.push({ request, signal, resolve })
      }),
    push: {
      segment: (_f, payload) => pushes.push({ kind: 'segment', payload: { ...payload } }),
      retract: (_f, payload) => pushes.push({ kind: 'retract', payload: { ...payload } }),
      reset: (_f, payload) => pushes.push({ kind: 'reset', payload: { ...payload } }),
      status: (_f, payload) => pushes.push({ kind: 'status', payload: { ...payload } })
    },
    log: (code) => logs.push(code)
  })
  const say = (u: Partial<TranslationUtterance> & { utteranceId: string }, scope = SCOPE): void =>
    channels.onUtterance(FRAME, STARTED, {
      scope,
      revision: 1,
      state: 'final',
      text: `source ${u.utteranceId}`,
      ...u
    })
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  }
  const ok = (text = 'translated'): TranslateOutcome => ({ kind: 'ok', text, lowConfidence: false })
  return { target, calls, pushes, logs, channels, say, flush, ok }
}

describe('translation channel (G73)', () => {
  it('translates a final once, bound to utteranceId and revision', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 3, lang: 'fr' })
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].request).toMatchObject({ utteranceId: 'u1', revision: 3, lang: 'fr', target: 'en' })
    t.calls[0].resolve({ kind: 'ok', text: 'Hello', lowConfidence: true })
    await t.flush()
    expect(t.pushes).toEqual([
      {
        kind: 'segment',
        payload: {
          meetingStartedAt: STARTED,
          utteranceId: 'u1',
          revision: 3,
          target: 'en',
          text: 'Hello',
          lowConfidence: true
        }
      }
    ])
  })

  it('drops a result whose utterance was corrected while in flight', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 1 })
    t.say({ utteranceId: 'u1', revision: 2, text: 'corrected' })
    t.calls[0].resolve(t.ok('old translation'))
    await t.flush()
    expect(t.pushes.filter((p) => p.kind === 'segment')).toHaveLength(0)
    expect(t.logs).toContain('translation.stale_dropped')
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].request).toMatchObject({ revision: 2, text: 'corrected' })
    t.calls[1].resolve(t.ok('new translation'))
    await t.flush()
    expect(t.pushes).toHaveLength(1)
    expect(t.pushes[0].payload).toMatchObject({ revision: 2, text: 'new translation' })
  })

  it('correction after delivery retracts and retranslates the new revision', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 1 })
    t.calls[0].resolve(t.ok('first'))
    await t.flush()
    t.say({ utteranceId: 'u1', revision: 2 })
    expect(t.pushes.map((p) => p.kind)).toEqual(['segment', 'retract'])
    expect(t.pushes[1].payload).toMatchObject({ utteranceIds: ['u1'] })
    t.calls[1].resolve(t.ok('second'))
    await t.flush()
    expect(t.pushes.map((p) => p.kind)).toEqual(['segment', 'retract', 'segment'])
    expect(t.pushes[2].payload).toMatchObject({ revision: 2, text: 'second' })
  })

  it('retraction withdraws and does not retranslate', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 1 })
    t.calls[0].resolve(t.ok())
    await t.flush()
    t.say({ utteranceId: 'u1', revision: 2, state: 'retracted', text: '' })
    expect(t.pushes.map((p) => p.kind)).toEqual(['segment', 'retract'])
    expect(t.calls).toHaveLength(1)
  })

  it('a retraction while in flight drops the pending result', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 1 })
    t.say({ utteranceId: 'u1', revision: 2, state: 'retracted', text: '' })
    t.calls[0].resolve(t.ok())
    await t.flush()
    expect(t.pushes).toHaveLength(0)
  })

  it('duplicate or older revision makes one call', () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 2 })
    t.say({ utteranceId: 'u1', revision: 2 })
    t.say({ utteranceId: 'u1', revision: 1 })
    expect(t.calls).toHaveLength(1)
  })

  it('target change aborts in flight, resets, keeps earlier lines and translates later finals only', async () => {
    const t = setup('en')
    t.say({ utteranceId: 'u1' })
    const first = t.calls[0]
    t.target.current = 'fr'
    t.say({ utteranceId: 'u2' })
    expect(first.signal.aborted).toBe(true)
    expect(t.pushes).toEqual([{ kind: 'reset', payload: { meetingStartedAt: STARTED, target: 'fr' } }])
    first.resolve(t.ok('late english'))
    await t.flush()
    expect(t.pushes.filter((p) => p.kind === 'segment')).toHaveLength(0)
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].request).toMatchObject({ utteranceId: 'u2', target: 'fr' })
  })

  it('off makes no call', () => {
    const t = setup('off')
    t.say({ utteranceId: 'u1' })
    expect(t.calls).toHaveLength(0)
    expect(t.pushes).toHaveLength(0)
  })

  it('switching to off aborts, resets and stops calls', () => {
    const t = setup('en')
    t.say({ utteranceId: 'u1' })
    t.target.current = 'off'
    t.say({ utteranceId: 'u2' })
    expect(t.calls[0].signal.aborted).toBe(true)
    expect(t.calls).toHaveLength(1)
    expect(t.pushes).toEqual([{ kind: 'reset', payload: { meetingStartedAt: STARTED, target: 'off' } }])
  })

  it('ignores utterances from another tenant, user or session', () => {
    const t = setup()
    t.say({ utteranceId: 'u1' })
    t.say({ utteranceId: 'u2' }, { ...SCOPE, tenantId: 'other' })
    t.say({ utteranceId: 'u3' }, { ...SCOPE, userId: 'other' })
    t.say({ utteranceId: 'u4' }, { ...SCOPE, sessionId: 'other' })
    expect(t.calls.map((c) => c.request.utteranceId)).toEqual(['u1'])
  })

  it('meeting end and owner revocation push nothing after', async () => {
    const ended = setup()
    ended.say({ utteranceId: 'u1' })
    ended.channels.closeMeeting(STARTED)
    expect(ended.calls[0].signal.aborted).toBe(true)
    ended.calls[0].resolve(ended.ok())
    await ended.flush()
    expect(ended.pushes).toHaveLength(0)

    const revoked = setup()
    revoked.say({ utteranceId: 'u1' })
    revoked.channels.closeFrame(`${FRAME.processId}:${FRAME.routingId}`)
    revoked.calls[0].resolve(revoked.ok())
    await revoked.flush()
    revoked.say({ utteranceId: 'u2' })
    expect(revoked.pushes.filter((p) => p.kind === 'segment')).toHaveLength(0)
  })

  it('router unavailable pushes status copy once per epoch and keeps going', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1' })
    t.calls[0].resolve({ kind: 'unavailable', message: 'Your organization has not approved a model.' })
    await t.flush()
    t.say({ utteranceId: 'u2' })
    t.calls[1].resolve({ kind: 'unavailable', message: 'Your organization has not approved a model.' })
    await t.flush()
    expect(t.pushes).toEqual([
      {
        kind: 'status',
        payload: {
          meetingStartedAt: STARTED,
          state: 'unavailable',
          message: 'Your organization has not approved a model.'
        }
      }
    ])
    expect(t.logs.filter((c) => c === 'translation.unavailable')).toHaveLength(2)
  })

  it('a failed translation pushes nothing and the next line still translates', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1' })
    t.calls[0].resolve({ kind: 'failed' })
    await t.flush()
    t.say({ utteranceId: 'u2' })
    expect(t.pushes).toHaveLength(0)
    expect(t.logs).toEqual(['translation.failed'])
    expect(t.calls).toHaveLength(2)
  })

  it('queue: two in flight, latest wins per line, oldest dropped past the cap', async () => {
    const t = setup()
    t.say({ utteranceId: 'first' })
    expect(t.calls).toHaveLength(1)
    for (let i = 0; i < TRANSLATION_MAX_PENDING + 3; i += 1) t.say({ utteranceId: `p${i}` })
    t.say({ utteranceId: 'p5', revision: 2, text: 'p5 corrected' })
    expect(t.calls).toHaveLength(TRANSLATION_CONCURRENCY)
    const seen: string[] = []
    for (let n = 0; n < 80; n += 1) {
      const call = t.calls.find((row) => !row.settled)
      if (!call) break
      expect(t.calls.filter((row) => !row.settled).length).toBeLessThanOrEqual(TRANSLATION_CONCURRENCY)
      const rows = pendingLines(call.request)
      const noted = rows.length > 0 ? rows : [call.request]
      for (const row of noted) seen.push(`${row.utteranceId}@${row.revision}`)
      call.settled = true
      call.resolve(rows.length > 0 ? linesOutcome(rows.map(() => 't')) : t.ok())
      await t.flush()
    }
    expect(seen).toContain('first@1')
    expect(seen).toContain('p0@1')
    expect(seen).toContain('p3@1')
    expect(seen).toContain('p34@1')
    // p0 is already in flight. p1 and p2 are the oldest waiting lines past the cap of 32.
    expect(seen).not.toContain('p1@1')
    expect(seen).not.toContain('p2@1')
    expect(seen).not.toContain('p5@1')
    expect(seen.filter((row) => row.startsWith('p5@'))).toEqual(['p5@2'])
    const counts = new Map<string, number>()
    for (const row of seen) counts.set(row, (counts.get(row) ?? 0) + 1)
    for (const [row, count] of counts) expect(count, row).toBe(1)
    expect(seen).toHaveLength(34)
  })

  it('logs never contain source or translated text', async () => {
    const t = setup()
    const spy = vi.fn()
    t.say({ utteranceId: 'u1', text: 'SECRET-SOURCE' })
    t.calls[0].resolve({ kind: 'failed' })
    await t.flush()
    t.say({ utteranceId: 'u1', revision: 2, text: 'SECRET-SOURCE-2' })
    t.calls[1].resolve(t.ok('SECRET-TARGET'))
    await t.flush()
    spy(JSON.stringify(t.logs))
    expect(spy.mock.calls[0][0]).not.toMatch(/SECRET/)
    for (const code of t.logs) expect(code).toMatch(/^translation\.[a-z_]+$/)
  })

  it('a throwing push sink never breaks the channel', async () => {
    const calls: Array<(o: TranslateOutcome) => void> = []
    const channels = createTranslationChannels({
      readTarget: () => 'en',
      translate: () => new Promise<TranslateOutcome>((r) => calls.push(r)),
      push: {
        segment: () => {
          throw new Error('window gone')
        },
        retract: () => undefined,
        reset: () => undefined,
        status: () => undefined
      },
      log: () => undefined
    })
    channels.onUtterance(FRAME, STARTED, { scope: SCOPE, utteranceId: 'a', revision: 1, state: 'final', text: 'x' })
    calls[0]({ kind: 'ok', text: 'y', lowConfidence: false })
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    channels.onUtterance(FRAME, STARTED, { scope: SCOPE, utteranceId: 'b', revision: 1, state: 'final', text: 'x' })
    expect(calls).toHaveLength(2)
  })
})

interface PendingLine {
  utteranceId: string
  revision: number
  text: string
}

function pendingLines(request: TranslateRequest): PendingLine[] {
  return (request as TranslateRequest & { lines?: PendingLine[] }).lines ?? []
}

function linesOutcome(parts: readonly string[]): TranslateOutcome {
  return {
    kind: 'lines',
    lines: parts.map((text) => ({ text, lowConfidence: false }))
  }
}

function retryOutcome(): TranslateOutcome {
  return { kind: 'retry-lines' }
}

async function ticks(n = 40): Promise<void> {
  for (let i = 0; i < n; i += 1) await Promise.resolve()
}

describe('speed-4 live translation', () => {
  it('six finals 200 ms apart finish within 2 s of the last arrival', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const pushes: string[] = []
      const arrived = new Map<string, number>()
      const waits: number[] = []
      let inFlight = 0
      let maxInFlight = 0
      const channels = createTranslationChannels({
        readTarget: () => 'en',
        translate: (request, signal) =>
          new Promise<TranslateOutcome>((resolve) => {
            inFlight += 1
            maxInFlight = Math.max(maxInFlight, inFlight)
            const lines = pendingLines(request)
            const ids = lines.length > 0 ? lines.map((line) => line.utteranceId) : [request.utteranceId]
            for (const id of ids) waits.push(Date.now() - (arrived.get(id) ?? Date.now()))
            let settled = false
            let timer: ReturnType<typeof setTimeout> | undefined
            const finish = (outcome: TranslateOutcome): void => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              inFlight -= 1
              resolve(outcome)
            }
            timer = setTimeout(() => {
              finish(
                lines.length >= 2
                  ? linesOutcome(lines.map(() => 'ok'))
                  : { kind: 'ok', text: 'ok', lowConfidence: false }
              )
            }, 800)
            signal.addEventListener('abort', () => finish({ kind: 'failed' }))
          }),
        push: {
          segment: (_f, payload) => pushes.push(payload.utteranceId),
          retract: () => undefined,
          reset: () => undefined,
          status: () => undefined
        },
        log: () => undefined
      })
      let last = 0
      for (let i = 0; i < 6; i += 1) {
        if (i > 0) await vi.advanceTimersByTimeAsync(200)
        last = Date.now()
        arrived.set(`n${i}`, last)
        channels.onUtterance(FRAME, STARTED, {
          scope: SCOPE,
          utteranceId: `n${i}`,
          revision: 1,
          state: 'final',
          text: `caption ${i}`
        })
      }
      let guard = 0
      while (pushes.length < 6 && guard < 80) {
        await vi.advanceTimersByTimeAsync(200)
        guard += 1
      }
      const lateBy = Date.now() - last
      const sortedWaits = [...waits].sort((a, b) => a - b)
      const p95 = sortedWaits[Math.ceil(sortedWaits.length * 0.95) - 1] ?? 0
      expect(lateBy, `count=${pushes.length} maxInFlight=${maxInFlight}`).toBeLessThanOrEqual(2_000)
      expect(lateBy).toBe(1_400)
      expect(p95).toBeLessThan(800)
      expect(p95).toBe(600)
      expect(maxInFlight).toBe(2)
      expect(pushes.slice().sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('three pending finals are one request and a short reply falls back per line', async () => {
    const calls: TranslateRequest[] = []
    const pushes: string[] = []
    const logs: TranslationLogCode[] = []
    const holds = new Map<string, (outcome: TranslateOutcome) => void>()
    const channels = createTranslationChannels({
      readTarget: () => 'en',
      translate: (request) => {
        calls.push(request)
        if (request.utteranceId.startsWith('hold')) {
          return new Promise<TranslateOutcome>((resolve) => {
            holds.set(request.utteranceId, resolve)
          })
        }
        const lines = pendingLines(request)
        if (lines.length >= 2) return Promise.resolve(linesOutcome(['only-a', 'only-b']))
        return Promise.resolve({ kind: 'ok', text: `tr-${request.utteranceId}`, lowConfidence: false })
      },
      push: {
        segment: (_f, payload) => pushes.push(`${payload.utteranceId}:${payload.text}`),
        retract: () => undefined,
        reset: () => undefined,
        status: () => undefined
      },
      log: (code) => logs.push(code)
    })
    const say = (utteranceId: string, text: string): void =>
      channels.onUtterance(FRAME, STARTED, {
        scope: SCOPE,
        utteranceId,
        revision: 1,
        state: 'final',
        text
      })
    say('hold-a', 'hold')
    say('hold-b', 'hold')
    say('c1', 'alpha-one')
    say('c2', 'beta-two')
    say('c3', 'gamma-three')
    expect(calls).toHaveLength(2)
    holds.get('hold-a')?.({ kind: 'ok', text: 'held', lowConfidence: false })
    await ticks()
    const batches = calls.filter((call) => pendingLines(call).length >= 2)
    expect(batches).toHaveLength(1)
    expect(pendingLines(batches[0]).map((line) => line.utteranceId)).toEqual(['c1', 'c2', 'c3'])
    expect(pendingLines(batches[0]).map((line) => line.text)).toEqual(['alpha-one', 'beta-two', 'gamma-three'])
    const singles = calls.filter((call) => pendingLines(call).length === 0 && call.utteranceId.startsWith('c'))
    expect(singles.map((call) => call.utteranceId).sort()).toEqual(['c1', 'c2', 'c3'])
    expect(pushes.filter((row) => row.startsWith('c')).sort()).toEqual(['c1:tr-c1', 'c2:tr-c2', 'c3:tr-c3'])
    expect(pushes.some((row) => row.includes('only-a') || row.includes('only-b'))).toBe(false)
    expect(JSON.stringify(logs)).not.toMatch(/alpha-one|beta-two|gamma-three|only-a|only-b/)
  })

  it('a newer revision that finishes first is shown and the late older reply is dropped', async () => {
    const t = setup()
    t.say({ utteranceId: 'u1', revision: 1, text: 'older-final' })
    t.say({ utteranceId: 'u1', revision: 2, text: 'newer-final' })
    expect(t.calls.map((call) => call.request.revision)).toEqual([1, 2])
    t.calls[1].resolve(t.ok('shown-revision'))
    await t.flush()
    expect(t.pushes.filter((row) => row.kind === 'segment').map((row) => row.payload)).toEqual([
      expect.objectContaining({ revision: 2, text: 'shown-revision' })
    ])
    t.calls[0].resolve(t.ok('stale-revision'))
    await t.flush()
    expect(t.pushes.filter((row) => row.kind === 'segment')).toHaveLength(1)
    expect(JSON.stringify(t.pushes)).not.toContain('stale-revision')
    expect(JSON.stringify(t.logs)).not.toMatch(/older-final|newer-final|shown-revision|stale-revision/)
    expect(t.logs).toContain('translation.stale_dropped')
  })

  it('each meeting keeps its own two in-flight requests', () => {
    const t = setup()
    const other = STARTED + 5
    const sayOther = (utteranceId: string): void =>
      t.channels.onUtterance(FRAME, other, {
        scope: SCOPE,
        utteranceId,
        revision: 1,
        state: 'final',
        text: 'other'
      })
    t.say({ utteranceId: 'a1' })
    t.say({ utteranceId: 'a2' })
    sayOther('b1')
    sayOther('b2')
    expect(t.calls).toHaveLength(4)
    expect(t.calls.map((call) => call.request.utteranceId).sort()).toEqual(['a1', 'a2', 'b1', 'b2'])
  })

  it('closing the meeting aborts every in-flight request', async () => {
    const t = setup()
    t.say({ utteranceId: 'a' })
    t.say({ utteranceId: 'b' })
    expect(t.calls).toHaveLength(2)
    t.channels.closeMeeting(STARTED)
    expect(t.calls[0].signal.aborted).toBe(true)
    expect(t.calls[1].signal.aborted).toBe(true)
    t.calls[0].resolve(t.ok('late-a'))
    t.calls[1].resolve(t.ok('late-b'))
    await t.flush()
    expect(t.pushes).toHaveLength(0)
  })

  it('a target change aborts every in-flight request', async () => {
    const t = setup('en')
    t.say({ utteranceId: 'a' })
    t.say({ utteranceId: 'b' })
    expect(t.calls).toHaveLength(2)
    t.target.current = 'fr'
    t.say({ utteranceId: 'c' })
    expect(t.calls[0].signal.aborted).toBe(true)
    expect(t.calls[1].signal.aborted).toBe(true)
    expect(t.calls[2].request).toMatchObject({ utteranceId: 'c', target: 'fr' })
    t.calls[0].resolve(t.ok('late-a'))
    t.calls[1].resolve(t.ok('late-b'))
    await t.flush()
    expect(t.pushes.filter((row) => row.kind === 'segment')).toHaveLength(0)
  })

  it('a free slot takes at most four of the oldest pending lines', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    expect(t.calls).toHaveLength(2)
    for (let i = 0; i < 5; i += 1) t.say({ utteranceId: `p${i}`, text: `short-${i}` })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    expect(pendingLines(t.calls[2].request).map((line) => line.utteranceId)).toEqual(['p0', 'p1', 'p2', 'p3'])
    t.calls[2].resolve(linesOutcome(['a', 'b', 'c', 'd']))
    await t.flush()
    const fifth = t.calls.find((call) => call.request.utteranceId === 'p4' && pendingLines(call.request).length === 0)
    expect(fifth?.request.text).toBe('short-4')
  })

  it('two lines that exceed the source cap stay separate requests', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    expect(t.calls).toHaveLength(2)
    const long = 'n'.repeat(1_100)
    t.say({ utteranceId: 'long-a', text: long })
    t.say({ utteranceId: 'long-b', text: long })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    expect(pendingLines(t.calls[2].request)).toEqual([])
    expect(t.calls[2].request).toMatchObject({ utteranceId: 'long-a', text: long })
  })

  it('a correction during a batch drops the old line and translates the new revision', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1', text: 'one' })
    t.say({ utteranceId: 'c2', text: 'two' })
    t.say({ utteranceId: 'c3', text: 'three' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    t.say({ utteranceId: 'c2', revision: 2, text: 'two-fixed' })
    t.calls[2].resolve(linesOutcome(['ta', 'tb', 'tc']))
    await t.flush()
    const segments = t.pushes.filter((row) => row.kind === 'segment')
    expect(segments.map((row) => row.payload.utteranceId).sort()).toEqual(['c1', 'c3', 'hold-a'])
    expect(JSON.stringify(segments)).not.toContain('tb')
    expect(JSON.stringify(segments)).not.toContain('two-fixed')
    const next = t.calls.find((call) => call.request.utteranceId === 'c2' && call.request.revision === 2)
    if (!next) throw new Error('missing correction')
    expect(next.request.text).toBe('two-fixed')
    expect(pendingLines(next.request)).toEqual([])
    expect(t.logs).toContain('translation.stale_dropped')
  })

  it('a rejected batch is retried once per line and a rejected line stops', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1' })
    t.say({ utteranceId: 'c2' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    expect(pendingLines(t.calls[2].request)).toHaveLength(2)
    t.calls[2].resolve({ kind: 'failed' })
    const seen: string[] = []
    for (let step = 0; step < 6 && seen.length < 2; step += 1) {
      await t.flush()
      const next = t.calls.find(
        (call) =>
          call.settled !== true &&
          pendingLines(call.request).length === 0 &&
          call.request.utteranceId.startsWith('c')
      )
      if (!next) break
      seen.push(next.request.utteranceId)
      next.settled = true
      next.resolve({ kind: 'failed' })
    }
    expect(seen.sort()).toEqual(['c1', 'c2'])
    await t.flush()
    expect(t.calls.filter((call) => call.request.utteranceId.startsWith('c'))).toHaveLength(3)
    expect(t.logs.filter((code) => code === 'translation.failed')).toHaveLength(2)
    expect(t.pushes.filter((row) => row.kind === 'segment').map((row) => row.payload.utteranceId)).toEqual([
      'hold-a'
    ])
  })

  it('retracting one line of a batch drops only that line', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1', text: 'one' })
    t.say({ utteranceId: 'c2', text: 'two' })
    t.say({ utteranceId: 'c3', text: 'three' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    expect(pendingLines(t.calls[2].request).map((line) => line.utteranceId)).toEqual(['c1', 'c2', 'c3'])
    t.say({ utteranceId: 'c2', revision: 2, state: 'retracted', text: '' })
    t.calls[2].resolve(linesOutcome(['ta', 'tb', 'tc']))
    await t.flush()
    const segments = t.pushes.filter((row) => row.kind === 'segment')
    expect(segments.map((row) => row.payload.utteranceId).sort()).toEqual(['c1', 'c3', 'hold-a'])
    expect(JSON.stringify(t.logs)).not.toMatch(/\b(one|two|three|ta|tb|tc)\b/)
    expect(t.logs).toContain('translation.stale_dropped')
  })

  it('sends one pending final immediately and does not rewrite the utterance', () => {
    const t = setup()
    const utterance: TranslationUtterance = {
      scope: SCOPE,
      utteranceId: 'only',
      revision: 1,
      state: 'final',
      text: 'kept-source'
    }
    const snapshot = JSON.stringify(utterance)
    t.channels.onUtterance(FRAME, STARTED, utterance)
    expect(JSON.stringify(utterance)).toBe(snapshot)
    expect(t.calls).toHaveLength(1)
    expect(pendingLines(t.calls[0].request)).toEqual([])
    expect(t.calls[0].request.text).toBe('kept-source')
  })

  it('a retry-lines batch becomes one request per line and not another batch', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1', text: 'one' })
    t.say({ utteranceId: 'c2', text: 'two' })
    t.say({ utteranceId: 'c3', text: 'three' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    expect(pendingLines(t.calls[2].request)).toHaveLength(3)
    t.calls[2].resolve(retryOutcome())
    const seen = new Set<string>()
    for (let step = 0; step < 6 && seen.size < 3; step += 1) {
      await t.flush()
      const next = t.calls.find(
        (call) =>
          call.settled !== true &&
          pendingLines(call.request).length === 0 &&
          call.request.utteranceId.startsWith('c')
      )
      if (!next) break
      seen.add(next.request.utteranceId)
      next.settled = true
      next.resolve(t.ok())
    }
    expect([...seen].sort()).toEqual(['c1', 'c2', 'c3'])
    expect(t.calls.filter((call) => pendingLines(call.request).length >= 2)).toHaveLength(1)
  })

  it('closing during a batch drops the reply and does not fall back', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1' })
    t.say({ utteranceId: 'c2' })
    t.say({ utteranceId: 'c3' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    const before = t.calls.length
    t.channels.closeMeeting(STARTED)
    expect(t.calls[2].signal.aborted).toBe(true)
    t.calls[2].resolve(linesOutcome(['a', 'b', 'c']))
    await ticks()
    expect(t.calls).toHaveLength(before)
    const applied = t.pushes.filter((row) => row.kind === 'segment').map((row) => row.payload.utteranceId)
    expect(applied).toEqual(['hold-a'])
  })

  it('an unavailable batch reports status once and does not fan out', async () => {
    const t = setup()
    t.say({ utteranceId: 'hold-a' })
    t.say({ utteranceId: 'hold-b' })
    t.say({ utteranceId: 'c1' })
    t.say({ utteranceId: 'c2' })
    t.calls[0].resolve(t.ok('held'))
    await t.flush()
    t.calls[2].resolve({ kind: 'unavailable', message: 'No model is approved for this test.' })
    await ticks()
    expect(t.calls.filter((call) => call.request.utteranceId.startsWith('c'))).toHaveLength(1)
    expect(t.pushes.filter((row) => row.kind === 'status')).toHaveLength(1)
    expect(t.logs.filter((code) => code === 'translation.unavailable')).toHaveLength(1)
    expect(JSON.stringify(t.logs)).not.toMatch(/approved/)
  })

  it('lines already sent in a batch are not dropped when the queue is full', async () => {
    const calls: TranslateRequest[] = []
    const held = new Map<string, (outcome: TranslateOutcome) => void>()
    const batchGate: { resolve: ((outcome: TranslateOutcome) => void) | null } = { resolve: null }
    const channels = createTranslationChannels({
      readTarget: () => 'en',
      translate: (request) => {
        calls.push(request)
        if (request.utteranceId.startsWith('hold')) {
          return new Promise<TranslateOutcome>((resolve) => {
            held.set(request.utteranceId, resolve)
          })
        }
        if (pendingLines(request).length >= 2) {
          return new Promise<TranslateOutcome>((resolve) => {
            batchGate.resolve = resolve
          })
        }
        return Promise.resolve({ kind: 'ok', text: 'ok', lowConfidence: false })
      },
      push: {
        segment: () => undefined,
        retract: () => undefined,
        reset: () => undefined,
        status: () => undefined
      },
      log: () => undefined
    })
    const say = (utteranceId: string): void =>
      channels.onUtterance(FRAME, STARTED, {
        scope: SCOPE,
        utteranceId,
        revision: 1,
        state: 'final',
        text: 'q'
      })
    say('hold-a')
    say('hold-b')
    for (let i = 0; i < TRANSLATION_MAX_PENDING; i += 1) say(`p${i}`)
    held.get('hold-a')?.({ kind: 'ok', text: 'ok', lowConfidence: false })
    await ticks()
    expect(pendingLines(calls[2]).map((line) => line.utteranceId)).toEqual(['p0', 'p1', 'p2', 'p3'])
    for (let i = 0; i < 4; i += 1) say(`extra-${i}`)
    batchGate.resolve?.(retryOutcome())
    await ticks(160)
    const singles = calls.filter(
      (call) => pendingLines(call).length === 0 && /^p\d+$/.test(call.utteranceId)
    )
    expect(singles.map((call) => call.utteranceId)).toEqual(expect.arrayContaining(['p0', 'p1', 'p2', 'p3']))
    const requested = calls.flatMap((call) => {
      const lines = pendingLines(call)
      return lines.length > 0 ? lines.map((line) => line.utteranceId) : [call.utteranceId]
    })
    for (const id of ['extra-0', 'extra-1', 'extra-2', 'extra-3']) expect(requested).not.toContain(id)
  })

  it('scheduling source does not branch on the host platform or open a network client', () => {
    const channel = readModuleSource(__dirname, './translation-channel').text
    const call = readModuleSource(__dirname, './translation-call').text
    expect(channel).not.toMatch(/process\.platform|fetch\(|https?:\/\//)
    expect(call).not.toMatch(/process\.platform|fetch\(|https?:\/\//)
    expect(call).toMatch(/runTranscriptCompletion\(/)
    expect(call).not.toMatch(/runCliStream\(/)
    const cli = readModuleSource(__dirname, '../../llm/cli').text
    expect(cli).toMatch(/warmCli\.tryAsk\(ask\) \?\? runCliStream\(ask\)/)
  })
})
