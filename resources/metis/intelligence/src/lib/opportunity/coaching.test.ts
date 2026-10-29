import { describe, expect, it } from 'vitest'
import { buildCoaching, COACHING_THRESHOLDS } from './coaching'
import { call, metrics, moment } from './testkit'

const days = (n: number) => `2026-02-${String(n).padStart(2, '0')}`

describe('buildCoaching', () => {
  it('is low-data with fewer than the minimum calls and fabricates no focus areas from metrics', () => {
    const m = buildCoaching([call('a.md', days(1), { metrics: metrics({ talk_ratio_you: 0.9 }) }), call('b.md', days(2), { metrics: metrics({ talk_ratio_you: 0.9 }) })])
    expect(m.lowData).toBe(true)
    expect(m.focus).toEqual([])
    expect(m.talkRatio).toHaveLength(2)
  })

  it('returns an empty model for no calls', () => {
    expect(buildCoaching([])).toMatchObject({ callsWithMetrics: 0, lowData: true, focus: [], themes: [], totalCalls: 0 })
  })

  it('builds trend series, oldest first, and a recent-versus-previous window', () => {
    const calls = Array.from({ length: 8 }, (_, i) => call(`c${i}.md`, days(i + 1), { metrics: metrics({ talk_ratio_you: i < 4 ? 0.7 : 0.5, questions_you: i + 1 }) }))
    const m = buildCoaching(calls)
    expect(m.talkRatio.map((p) => p.file)).toEqual(calls.map((c) => c.file))
    expect(m.windows.talkRatio.recent).toBeCloseTo((0.7 + 0.5 * 4) / 5)
    expect(m.windows.talkRatio.previous).toBeCloseTo(0.7 * 3 / 3)
    expect(m.windows.questions.recent).toBe(6)
  })

  it('has no previous window until there are two earlier calls', () => {
    const m = buildCoaching([call('a.md', days(1)), call('b.md', days(2)), call('c.md', days(3)), call('d.md', days(4)), call('e.md', days(5)), call('f.md', days(6))])
    expect(m.windows.talkRatio.previous).toBeNull()
  })

  it('groups the do-differently moments by theme with the quote of each', () => {
    const m = buildCoaching([
      call('a.md', days(1), { moments: [moment('discovery', 'I skipped it'), moment('next_step', 'bye')] }),
      call('b.md', days(2), { moments: [moment('discovery', 'again')] })
    ])
    expect(m.themes[0]).toMatchObject({ theme: 'discovery', calls: 2, label: 'Discovery questions' })
    expect(m.themes[0].moments.map((x) => x.evidence.quote)).toEqual(['I skipped it', 'again'])
    expect(m.themes[0].moments[0].evidence).toMatchObject({ meeting: 'a.md', date: days(1) })
    expect(m.perCall).toHaveLength(2)
  })

  it('picks at most three focus areas from recurring themes and metric rules, with the rule printed', () => {
    const calls = Array.from({ length: 5 }, (_, i) =>
      call(`c${i}.md`, days(i + 1), {
        metrics: metrics({ talk_ratio_you: 0.72, next_step_dated: false, next_step_agreed: false, questions_you: 4, open_questions_you: 0, longest_monologue_you_seconds: 150 }),
        moments: [moment('objection_handling', `q${i}`)]
      })
    )
    const m = buildCoaching(calls)
    expect(m.focus.length).toBe(3)
    const ids = m.focus.map((f) => f.id)
    expect(new Set(ids).size).toBe(3)
    for (const f of m.focus) {
      expect(f.why).toMatch(/rule/)
      expect(f.callsAffected).toBeGreaterThan(0)
      expect(f.callsAffected).toBeLessThanOrEqual(f.callsConsidered)
    }
    const theme = buildCoaching(calls).focus.find((f) => f.id === 'theme-objection_handling')
    expect(theme?.practice).toBe('better objection_handling')
    expect(theme?.evidence.length).toBeGreaterThan(0)
  })

  it('does not flag healthy behaviour', () => {
    const calls = Array.from({ length: 5 }, (_, i) => call(`c${i}.md`, days(i + 1)))
    expect(buildCoaching(calls).focus).toEqual([])
    expect(COACHING_THRESHOLDS.talkRatioMax).toBe(0.6)
  })

  it('computes the next-step rate over sales calls only', () => {
    const m = buildCoaching([
      call('a.md', days(1), { metrics: metrics({ next_step_dated: true }) }),
      call('b.md', days(2), { metrics: metrics({ next_step_dated: false }) }),
      call('d.md', days(3), { category: 'delivery', metrics: metrics({ next_step_dated: false }) })
    ])
    expect(m.nextStep.map((n) => n.file)).toEqual(['a.md', 'b.md'])
  })

  it('treats calls without metrics as unmeasured, not as zero', () => {
    const m = buildCoaching([call('a.md', days(1), { metrics: null }), call('b.md', days(2))])
    expect(m.callsWithMetrics).toBe(1)
    expect(m.totalCalls).toBe(2)
  })
})
