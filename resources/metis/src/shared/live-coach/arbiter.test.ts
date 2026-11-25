import { describe, expect, it } from 'vitest'
import { type ArbiterState, arbiterStep, cueTypeBlocked, initialArbiter } from './arbiter'
import { type CoachCue, type CueType, INTENSITY } from './types'

const T = 1_000_000
const PRIORITY: Record<CueType, number> = {
  close: 50,
  pace: 40,
  clarity: 30,
  action: 22,
  commitment: 20,
  reference: 15,
  context: 12,
  discovery: 10,
  next: 1
}
const mk = (type: CueType, key: string, createdAtMs: number): CoachCue => ({
  id: key,
  type,
  key,
  chip: 'Chip',
  say: `say ${key}`,
  why: `why ${key}`,
  createdAtMs,
  evidenceT: null,
  priority: PRIORITY[type]
})
const std = INTENSITY.standard

const offer = (s: ArbiterState, cues: CoachCue[], nowMs: number, quiet = false, cfg = std): ArbiterState =>
  arbiterStep(s, { type: 'offer', cues, nowMs, quiet }, cfg)
const tick = (s: ArbiterState, nowMs: number, quiet = false, cfg = std): ArbiterState =>
  arbiterStep(s, { type: 'tick', nowMs, quiet }, cfg)

describe('arbiter', () => {
  it('(a) shows the first offer at once', () => {
    const s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    expect(s.visible?.key).toBe('p1')
    expect(s.seenKeys).toEqual(['p1'])
  })

  it('(b) queues a second offer inside the gap and keeps the first visible', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = offer(s, [mk('clarity', 'c1', T + 5_000)], T + 5_000)
    expect(s.visible?.key).toBe('p1')
    expect(s.queue.map((c) => c.key)).toEqual(['c1'])
  })

  it('(c) clears a cue after 20 s and counts it as timed out', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = tick(s, T + 19_999)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 20_000)
    expect(s.visible).toBeNull()
    expect(s.feedback.timedOut).toBe(1)
  })

  it('(d) shows a queued cue only after the 10 s standard gap and only while it is fresh', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = offer(s, [mk('clarity', 'c1', T + 5_000)], T + 5_000)
    s = tick(s, T + 9_999)
    expect(s.visible?.key).toBe('p1')
    expect(s.queue.map((c) => c.key)).toEqual(['c1'])
    s = tick(s, T + 10_000)
    expect(s.visible?.key).toBe('c1')

    let stale = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    stale = offer(stale, [mk('clarity', 'c1', T + 5_000)], T + 5_000)
    stale = tick(stale, T + 51_000)
    expect(stale.visible).toBeNull()
    expect(stale.queue).toEqual([])
  })

  it('(d) drops a stale commitment cue after 30 s', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = offer(s, [mk('commitment', 'k1', T + 10_000)], T + 10_000)
    s = tick(s, T + 41_000)
    expect(s.queue).toEqual([])
  })

  it('(e) gentle waits 15 s between tips, shows a next-line tip but never a discovery cue', () => {
    const calm = INTENSITY.calm
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, calm)
    s = offer(s, [mk('close', 'x1', T + 10_000)], T + 10_000, false, calm)
    s = tick(s, T + 14_999, false, calm)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 15_000, false, calm)
    expect(s.visible?.key).toBe('x1')
    const next = offer(initialArbiter(), [mk('next', 'next:impact', T)], T, false, calm)
    expect(next.visible?.key).toBe('next:impact')
    const only = offer(initialArbiter(), [mk('discovery', 'discovery:impact', T)], T, false, calm)
    expect(only.visible).toBeNull()
    expect(only.queue).toEqual([])
  })

  it('(f) never lets a forged config go under a 5 s gap or over a 60 s gap', () => {
    const fast = { ...std, minGapMs: 1_000 }
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, fast)
    s = offer(s, [mk('clarity', 'c1', T + 2_000)], T + 2_000, false, fast)
    s = tick(s, T + 4_999, false, fast)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 5_000, false, fast)
    expect(s.visible?.key).toBe('c1')

    const slow = { ...std, minGapMs: 300_000 }
    let t = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, slow)
    t = offer(t, [mk('clarity', 'c1', T + 30_000)], T + 30_000, false, slow)
    t = tick(t, T + 59_999, false, slow)
    expect(t.visible).toBeNull()
    t = tick(t, T + 60_000, false, slow)
    expect(t.visible?.key).toBe('c1')
  })

  it('gives each level its fastest gap, slowest silence and check interval inside 5 s to 60 s', () => {
    const level = (c: keyof typeof INTENSITY): number[] => [
      INTENSITY[c].minGapMs,
      INTENSITY[c].maxSilenceMs,
      INTENSITY[c].checkEveryMs
    ]
    expect(level('calm')).toEqual([15_000, 60_000, 15_000])
    expect(level('standard')).toEqual([10_000, 30_000, 10_000])
    expect(level('hard')).toEqual([5_000, 10_000, 5_000])
  })

  it('lets the next cue replace a visible one as soon as it is due (strict level)', () => {
    const hard = INTENSITY.hard
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, hard)
    s = offer(s, [mk('clarity', 'c1', T + 2_000)], T + 2_000, false, hard)
    s = tick(s, T + 4_999, false, hard)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 5_000, false, hard)
    expect(s.visible?.key).toBe('c1')
    expect(s.queue).toEqual([])
    expect(s.feedback.timedOut).toBe(1)
  })

  it('(g) shows the higher priority of two simultaneous offers', () => {
    const s = offer(initialArbiter(), [mk('discovery', 'd1', T), mk('close', 'x1', T)], T)
    expect(s.visible?.key).toBe('x1')
    expect(s.queue.map((c) => c.key)).toEqual(['d1'])
  })

  it('(h) never shows a key twice', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = tick(s, T + 20_000)
    s = offer(s, [mk('pace', 'p1', T + 100_000)], T + 100_000)
    expect(s.visible).toBeNull()
    expect(s.queue).toEqual([])
  })

  it('(i) mutes a type after two Not useful and still shows other types', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = arbiterStep(s, { type: 'feedback', verdict: 'not-useful', nowMs: T + 1_000 }, std)
    s = offer(s, [mk('pace', 'p2', T + 100_000)], T + 100_000)
    s = arbiterStep(s, { type: 'feedback', verdict: 'not-useful', nowMs: T + 101_000 }, std)
    expect(s.notUsefulByType.pace).toBe(2)
    expect(s.feedback.notUseful).toBe(2)
    s = offer(s, [mk('pace', 'p3', T + 200_000)], T + 200_000)
    expect(s.visible).toBeNull()
    expect(s.queue).toEqual([])
    s = offer(s, [mk('close', 'x1', T + 200_000)], T + 200_000)
    expect(s.visible?.key).toBe('x1')
  })

  it('(j) takes a visible cue back while quiet and shows it again when quiet ends and it is fresh', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = tick(s, T + 5_000, true)
    expect(s.visible).toBeNull()
    expect(s.queue.map((c) => c.key)).toEqual(['p1'])
    s = offer(s, [mk('close', 'x1', T + 6_000)], T + 6_000, true)
    expect(s.visible).toBeNull()
    s = tick(s, T + 10_000, false)
    expect(s.visible?.key).toBe('x1')

    let late = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    late = tick(late, T + 5_000, true)
    late = tick(late, T + 60_000, false)
    expect(late.visible).toBeNull()
    expect(late.queue).toEqual([])
  })

  it('(k) never queues more than three cues', () => {
    const cues = ['a', 'b', 'c', 'd', 'e', 'f'].map((k, i) => mk('discovery', `d-${k}`, T + i))
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = offer(s, cues, T + 1_000)
    expect(s.queue.length).toBeLessThanOrEqual(3)
    s = offer(s, [mk('clarity', 'c9', T + 2_000), mk('close', 'x9', T + 2_000)], T + 2_000)
    expect(s.queue.length).toBe(3)
    expect(s.queue[0].key).toBe('x9')
  })

  it('knows a cue type is blocked when the level never shows it, or two Skips muted it', () => {
    const fresh = initialArbiter()
    expect(cueTypeBlocked(fresh, 'discovery', INTENSITY.calm)).toBe(true)
    expect(cueTypeBlocked(fresh, 'next', INTENSITY.calm)).toBe(false)
    expect(cueTypeBlocked(fresh, 'pace', INTENSITY.calm)).toBe(false)
    expect(cueTypeBlocked(fresh, 'discovery', std)).toBe(false)
    const skipped = (n: number): ArbiterState => ({ ...fresh, notUsefulByType: { discovery: n } })
    expect(cueTypeBlocked(skipped(1), 'discovery', std)).toBe(false)
    expect(cueTypeBlocked(skipped(2), 'discovery', std)).toBe(true)
    expect(cueTypeBlocked(skipped(2), 'pace', std)).toBe(false)
  })

  it('counts Done and clears the visible cue', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = arbiterStep(s, { type: 'feedback', verdict: 'done', nowMs: T + 1_000 }, std)
    expect(s.visible).toBeNull()
    expect(s.feedback.done).toBe(1)
    expect(arbiterStep(s, { type: 'feedback', verdict: 'done', nowMs: T + 2_000 }, std).feedback.done).toBe(1)
  })
})
