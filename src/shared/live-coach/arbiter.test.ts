import { describe, expect, it } from 'vitest'
import { type ArbiterState, arbiterStep, cueTypeBlocked, initialArbiter } from './arbiter'
import { type CoachCue, type CueType, INTENSITY } from './types'

const T = 1_000_000
const PRIORITY: Record<CueType, number> = {
  answer: 55,
  objection: 52,
  close: 50,
  recap: 50,
  risk: 46,
  pace: 40,
  clarity: 30,
  'next-move': 25,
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
    expect(s.pausedAtMs).toBeNull()
    expect(arbiterStep(s, { type: 'feedback', verdict: 'done', nowMs: T + 2_000 }, std).feedback.done).toBe(1)
  })

  it('freezes a held cue past its ttl and past a higher-priority replacement', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = arbiterStep(s, { type: 'hold', held: true, nowMs: T + 1_000 }, std)
    expect(s.pausedAtMs).toBe(T + 1_000)
    s = offer(s, [mk('close', 'x1', T + 2_000)], T + 2_000)
    s = tick(s, T + 25_000)
    expect(s.visible?.key).toBe('p1')
    expect(s.queue.map((c) => c.key)).toEqual(['x1'])
    expect(s.feedback.timedOut).toBe(0)
    s = arbiterStep(s, { type: 'hold', held: true, nowMs: T + 26_000 }, std)
    expect(s.pausedAtMs).toBe(T + 1_000)
  })

  it('gives back the held time when the hold ends, and ignores a hold with nothing on screen', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = arbiterStep(s, { type: 'hold', held: true, nowMs: T + 5_000 }, std)
    s = arbiterStep(s, { type: 'hold', held: false, nowMs: T + 9_000 }, std)
    expect(s.pausedAtMs).toBeNull()
    expect(s.shownAtMs).toBe(T + 4_000)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 23_999)
    expect(s.visible?.key).toBe('p1')
    s = tick(s, T + 24_000)
    expect(s.visible).toBeNull()
    expect(s.feedback.timedOut).toBe(1)

    const empty = arbiterStep(initialArbiter(), { type: 'hold', held: true, nowMs: T }, std)
    expect(empty.pausedAtMs).toBeNull()
    expect(empty.visible).toBeNull()
    const backward = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    const paused = arbiterStep(backward, { type: 'hold', held: true, nowMs: T + 5_000 }, std)
    const same = arbiterStep(paused, { type: 'hold', held: false, nowMs: T + 4_000 }, std)
    expect(same.shownAtMs).toBe(T)
    expect(same.pausedAtMs).toBeNull()
  })

  it('still pulls a held cue back the moment Quiet mode starts', () => {
    let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T)
    s = arbiterStep(s, { type: 'hold', held: true, nowMs: T + 1_000 }, std)
    s = tick(s, T + 2_000, true)
    expect(s.visible).toBeNull()
    expect(s.pausedAtMs).toBeNull()
    expect(s.queue.map((c) => c.key)).toEqual(['p1'])
    s = tick(s, T + 3_000, true)
    expect(s.visible).toBeNull()
  })

  const insight = (type: CueType, key: string, at: number): CoachCue => ({
    ...mk('pace', key, at),
    type,
    say: `${key} ${key}a ${key}b ${key}c ${key}d ${key}e`,
    why: `${key}f ${key}g ${key}h ${key}i ${key}j`,
    priority: 10
  })

  it('enforces per-type cooldowns on the strict gap', () => {
    const hard = INTENSITY.hard
    const second = (type: CueType, wait: number): ArbiterState => {
      let s = offer(initialArbiter(), [insight(type, 'a', T)], T, false, hard)
      s = tick(s, T + 20_000, false, hard)
      return offer(s, [insight(type, 'b', T + wait)], T + wait, false, hard)
    }
    expect(second('objection', 44_999).visible?.key).not.toBe('b')
    expect(second('objection', 45_000).visible?.key).toBe('b')
    expect(second('risk', 119_999).visible?.key).not.toBe('b')
    expect(second('risk', 120_000).visible?.key).toBe('b')
    expect(second('next-move', 59_999).visible?.key).not.toBe('b')
    expect(second('next-move', 60_000).visible?.key).toBe('b')
    expect(second('answer', 9_999).visible?.key).not.toBe('b')
    expect(second('answer', 10_000).visible?.key).toBe('b')
    expect(second('recap', 60 * 60_000).visible?.key).not.toBe('b')
    expect(second('recap', 60 * 60_000).queue.map((c) => c.key)).not.toContain('b')
  })

  it('ranks grounded cues ahead of the older checklist cues', async () => {
    const { CUE_PRIORITY } = await import('./engine')
    const order = [
      'answer',
      'objection',
      'recap',
      'close',
      'risk',
      'pace',
      'commitment',
      'clarity',
      'next-move',
      'discovery',
      'next'
    ] as const
    for (let i = 0; i < order.length - 1; i++) {
      const higher = order[i]
      const lower = order[i + 1]
      expect(CUE_PRIORITY[higher], `${higher} vs ${lower}`).toBeGreaterThanOrEqual(CUE_PRIORITY[lower])
    }
    expect(CUE_PRIORITY).toMatchObject({
      answer: 55,
      objection: 52,
      close: 50,
      recap: 50,
      risk: 46,
      pace: 40,
      commitment: 35,
      clarity: 30,
      'next-move': 25,
      action: 22,
      reference: 15,
      context: 12,
      discovery: 10,
      next: 1
    })
    const cues = order.map((type) => ({ ...insight(type, type, T), priority: CUE_PRIORITY[type] }))
    const shown = offer(initialArbiter(), cues, T)
    expect(shown.visible?.type).toBe('answer')
    expect(shown.queue[0]?.type).toBe('objection')
  })

  it('gentle shows answer, objection and recap, and blocks risk and next-move', () => {
    const calm = INTENSITY.calm
    for (const type of ['answer', 'objection', 'recap'] as const) {
      const s = offer(initialArbiter(), [insight(type, type, T)], T, false, calm)
      expect(s.visible?.type, type).toBe(type)
    }
    for (const type of ['risk', 'next-move'] as const) {
      const s = offer(initialArbiter(), [insight(type, type, T)], T, false, calm)
      expect(s.visible, type).toBeNull()
      expect(s.queue, type).toEqual([])
    }
    expect(INTENSITY.calm.shownTypes).not.toContain('risk')
    expect(INTENSITY.calm.shownTypes).not.toContain('next-move')
  })

  it('forgets cue wording older than the last ten shown cards', () => {
    const hard = INTENSITY.hard
    let s = initialArbiter()
    for (let i = 0; i < 11; i++) {
      const at = T + i * 20_000
      s = offer(s, [insight('pace', `p${i}`, at)], at, false, hard)
      s = tick(s, at + 20_000, false, hard)
    }
    expect(s.recentTokens).toHaveLength(10)
    expect(s.recentTokens.some((set) => set.includes('p0'))).toBe(false)
    expect(s.recentTokens.some((set) => set.includes('p10'))).toBe(true)
  })

  describe('urgent grounded preemption', () => {
    it('lets an urgent answer or objection preempt a low-priority cue after 5s on standard and calm', () => {
      for (const lowType of ['next', 'discovery', 'context', 'next-move'] as const) {
        let s = offer(initialArbiter(), [mk(lowType, `low-${lowType}`, T)], T, false, INTENSITY.standard)
        expect(s.visible?.key).toBe(`low-${lowType}`)
        s = offer(s, [mk('answer', 'ans-1', T + 4_999)], T + 4_999, false, INTENSITY.standard)
        expect(s.visible?.key).toBe(`low-${lowType}`)
        s = tick(s, T + 5_000, false, INTENSITY.standard)
        expect(s.visible?.key).toBe('ans-1')
        expect(s.feedback.timedOut).toBe(1)
      }

      let calm = offer(initialArbiter(), [mk('next', 'low-next', T)], T, false, INTENSITY.calm)
      expect(calm.visible?.key).toBe('low-next')
      calm = offer(calm, [mk('answer', 'ans-urgent', T + 4_999)], T + 4_999, false, INTENSITY.calm)
      expect(calm.visible?.key).toBe('low-next')
      calm = tick(calm, T + 5_000, false, INTENSITY.calm)
      expect(calm.visible?.key).toBe('ans-urgent')
      expect(calm.feedback.timedOut).toBe(1)

      let obj = offer(initialArbiter(), [mk('next', 'low-next', T)], T, false, INTENSITY.calm)
      obj = offer(obj, [mk('objection', 'obj-1', T + 5_000)], T + 5_000, false, INTENSITY.calm)
      expect(obj.visible?.key).toBe('obj-1')
    })

    it('lets an urgent grounded cue appear after 5s when no cue is visible', () => {
      let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, INTENSITY.calm)
      s = arbiterStep(s, { type: 'feedback', verdict: 'done', nowMs: T + 1_000 }, INTENSITY.calm)
      expect(s.visible).toBeNull()
      s = offer(s, [mk('answer', 'ans-1', T + 4_999)], T + 4_999, false, INTENSITY.calm)
      expect(s.visible).toBeNull()
      s = tick(s, T + 5_000, false, INTENSITY.calm)
      expect(s.visible?.key).toBe('ans-1')
    })

    it('keeps normal gap when visible cue is medium/high priority (>= 30) or incoming cue is not urgent (< 50)', () => {
      let s = offer(initialArbiter(), [mk('pace', 'p1', T)], T, false, INTENSITY.standard)
      s = offer(s, [mk('answer', 'ans-1', T + 5_000)], T + 5_000, false, INTENSITY.standard)
      expect(s.visible?.key).toBe('p1')
      s = tick(s, T + 9_999, false, INTENSITY.standard)
      expect(s.visible?.key).toBe('p1')
      s = tick(s, T + 10_000, false, INTENSITY.standard)
      expect(s.visible?.key).toBe('ans-1')

      let lowIncoming = offer(initialArbiter(), [mk('next', 'n1', T)], T, false, INTENSITY.standard)
      lowIncoming = offer(lowIncoming, [mk('risk', 'r1', T + 5_000)], T + 5_000, false, INTENSITY.standard)
      expect(lowIncoming.visible?.key).toBe('n1')
      lowIncoming = tick(lowIncoming, T + 10_000, false, INTENSITY.standard)
      expect(lowIncoming.visible?.key).toBe('r1')
    })

    it('preserves hover-hold (pausedAtMs) even when an urgent grounded cue is waiting', () => {
      let s = offer(initialArbiter(), [mk('next', 'n1', T)], T, false, INTENSITY.standard)
      s = arbiterStep(s, { type: 'hold', held: true, nowMs: T + 1_000 }, INTENSITY.standard)
      s = offer(s, [mk('answer', 'ans-1', T + 5_000)], T + 5_000, false, INTENSITY.standard)
      s = tick(s, T + 12_000, false, INTENSITY.standard)
      expect(s.visible?.key).toBe('n1')
      expect(s.queue.map((c) => c.key)).toEqual(['ans-1'])
      s = arbiterStep(s, { type: 'hold', held: false, nowMs: T + 13_000 }, INTENSITY.standard)
      s = tick(s, T + 13_000, false, INTENSITY.standard)
      expect(s.visible?.key).toBe('ans-1')
    })
  })
})
