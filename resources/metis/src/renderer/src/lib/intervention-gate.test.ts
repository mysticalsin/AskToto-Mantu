import { describe, expect, it, vi } from 'vitest'
import { InterventionGate, diffTranscriptLines, type InterventionShadowRecord } from './intervention-gate'

const rules = (shouldGenerate: boolean) => ({
  shouldGenerate,
  reason: shouldGenerate ? 'question-detected' : 'cooldown'
})

function gate(report?: (record: InterventionShadowRecord) => void): InterventionGate {
  return new InterventionGate({ meetingStartMs: 1_000, report })
}

describe('InterventionGate proactive controls (G77)', () => {
  it('recordHeld pushes a held/hold record with a sanitized reason and no text', () => {
    const seen: InterventionShadowRecord[] = []
    const g = gate((r) => seen.push(r))
    g.recordHeld('question', 'mode-manual')
    g.recordHeld('question', 'what is the price? secret')
    expect(seen[0]).toEqual({
      path: 'question',
      status: 'held',
      shouldGenerate: false,
      reason: 'mode-manual',
      outcome: 'hold',
      generation: g.generation,
      contextRevision: g.contextRevision
    })
    expect(seen[1].reason).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/)
    expect(g.records()).toHaveLength(2)
  })

  it('exposes the session id of the current meeting', () => {
    const g = gate()
    expect(g.sessionId).toBe('meeting-1000')
    g.startMeeting(2_000)
    expect(g.sessionId).toBe('meeting-2000')
  })

  it('playbook-change bumps generation and makes prior snapshots stale', async () => {
    const g = gate()
    const { snapshot } = await g.decide('question', rules(true), 't1')
    const before = g.generation
    g.observe({ kind: 'scope', change: 'playbook-change' })
    expect(g.generation).toBe(before + 1)
    expect(g.isCurrent(snapshot)).toBe(false)
    expect(g.isHardInvalidated(snapshot)).toBe(true)
  })
})

describe('InterventionGate', () => {
  it('disabled policy returns the existing-rules decision unchanged', async () => {
    const g = gate()
    for (const shouldGenerate of [true, false]) {
      const { decision } = await g.decide('question', rules(shouldGenerate))
      expect(decision.status).toBe('existing-rules')
      expect(decision.shouldGenerate).toBe(shouldGenerate)
      expect(decision.reason).toBe(rules(shouldGenerate).reason)
    }
  })

  it('a new final makes an earlier snapshot stale', async () => {
    const g = gate()
    const { snapshot } = await g.decide('shadow', rules(true))
    expect(g.isCurrent(snapshot)).toBe(true)
    g.observe({ kind: 'final', lineId: 't1' })
    expect(g.isCurrent(snapshot)).toBe(false)
  })

  it('correction of the trigger line hard-invalidates its snapshot; an unrelated final does not', async () => {
    const g = gate()
    const { snapshot } = await g.decide('question', rules(true), 't5')
    g.observe({ kind: 'final', lineId: 't6' })
    expect(g.isHardInvalidated(snapshot)).toBe(false)
    g.observe({ kind: 'correction', lineId: 't5' })
    expect(g.isHardInvalidated(snapshot)).toBe(true)
  })

  it('retraction of the trigger line hard-invalidates its snapshot', async () => {
    const g = gate()
    const { snapshot } = await g.decide('question', rules(true), 't9')
    g.observe({ kind: 'retraction', lineId: 't9' })
    expect(g.isHardInvalidated(snapshot)).toBe(true)
  })

  it('stop, resume, meeting switch, sign-out and permission revoke bump generation', async () => {
    for (const change of ['stop', 'resume', 'meeting-switch', 'sign-out', 'permission-revoked'] as const) {
      const g = gate()
      const { snapshot } = await g.decide('question', rules(true), 't1')
      const before = g.generation
      g.observe({ kind: 'scope', change })
      expect(g.generation, change).toBe(before + 1)
      expect(g.isCurrent(snapshot), change).toBe(false)
      expect(g.isHardInvalidated(snapshot), change).toBe(true)
    }
  })

  it('rejects a snapshot it did not issue', async () => {
    const g = gate()
    const { snapshot } = await g.decide('shadow', rules(true))
    expect(g.isCurrent({ ...snapshot })).toBe(false)
    expect(g.isHardInvalidated({ ...snapshot })).toBe(true)
    expect(g.isCurrent(gate().issue())).toBe(false)
  })

  it('shadow records carry no text and the ring is capped at 64', async () => {
    const report = vi.fn()
    const g = gate(report)
    const { decision } = await g.decide('question', rules(true))
    for (let i = 0; i < 70; i += 1) g.record({ path: 'question', decision, outcome: 'hold' })
    expect(g.records()).toHaveLength(64)
    expect(report).toHaveBeenCalledTimes(70)
    const keys = new Set(g.records().flatMap((r) => Object.keys(r)))
    expect([...keys].sort()).toEqual(
      ['contextRevision', 'generation', 'outcome', 'path', 'reason', 'shouldGenerate', 'status'].sort()
    )
  })

  it('malformed rules resolve and a non-boolean flag does not generate', async () => {
    const g = gate()
    const missing = await g.decide('question', { shouldGenerate: true } as never)
    expect(missing.decision.status).toBe('existing-rules')
    expect(missing.decision.shouldGenerate).toBe(true)
    expect(missing.decision.reason).toBe('unknown')

    const junkFlag = await g.decide('question', { shouldGenerate: 'yes', reason: 'question-detected' } as never)
    expect(junkFlag.decision.shouldGenerate).toBe(false)
    expect(junkFlag.decision.status).toBe('existing-rules')

    const empty = await g.decide('question', {} as never)
    expect(empty.decision.shouldGenerate).toBe(false)
    expect(empty.decision.reason).toBe('unknown')

    const extra = await g.decide(
      'question',
      { shouldGenerate: true, reason: 'question-detected', extra: 1 } as never
    )
    expect(extra.decision.shouldGenerate).toBe(true)
    expect(extra.decision.reason).toBe('question-detected')

    const long = await g.decide('question', { shouldGenerate: false, reason: 'a'.repeat(10_000) } as never)
    expect(long.decision.shouldGenerate).toBe(false)
    expect(long.decision.reason).toBe('a'.repeat(64))

    const absent = await g.decide('question', null as never)
    expect(absent.decision.shouldGenerate).toBe(false)
    expect(absent.decision.reason).toBe('unknown')

    const kept = await g.decide('question', { shouldGenerate: true, reason: 'not a code' })
    expect(kept.decision.shouldGenerate).toBe(true)
    expect(kept.decision.reason).toBe('not a code')
  })

  it('a throwing report sink never breaks a decision', async () => {
    const g = gate(() => {
      throw new Error('synthetic sink failure')
    })
    const { decision } = await g.decide('question', rules(true))
    expect(() => g.record({ path: 'question', decision, outcome: 'generate' })).not.toThrow()
  })
})

describe('diffTranscriptLines', () => {
  it('detects final, correction and retraction', () => {
    const prev = [
      { t: 1, text: 'one' },
      { t: 2, text: 'two' }
    ]
    const next = [
      { t: 2, text: 'two changed' },
      { t: 3, text: 'three' }
    ]
    expect(diffTranscriptLines(prev, next)).toEqual([
      { kind: 'correction', lineId: 't2' },
      { kind: 'final', lineId: 't3' },
      { kind: 'retraction', lineId: 't1' }
    ])
  })

  it('ignores provisional lines and unchanged lines', () => {
    const prev = [{ t: 1, text: 'one' }]
    const next = [
      { t: 1, text: 'one' },
      { t: 2, text: 'draft', provisional: true }
    ]
    expect(diffTranscriptLines(prev, next)).toEqual([])
  })
})
