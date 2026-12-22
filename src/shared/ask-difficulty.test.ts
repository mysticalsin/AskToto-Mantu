import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { assessDifficulty, DIFFICULTY_REASONS } from './ask-difficulty'
import { buildFactCheckClaimPrompt, FACT_CHECK_SCREEN_PROMPT } from './quick-actions'
import { routeTier } from './routing'

type Row = { label: 'simple' | 'hard'; q: string }
const load = (name: string): Row[] =>
  JSON.parse(readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')) as Row[]
const rows = load('./ask-difficulty.golden.json')
const simple = rows.filter((r) => r.label === 'simple')
const hard = rows.filter((r) => r.label === 'hard')

describe('assessDifficulty against the labelled questions', () => {
  it('holds at least 140 questions, about half of them hard', () => {
    expect(rows.length).toBeGreaterThanOrEqual(140)
    expect(hard.length / rows.length).toBeGreaterThan(0.4)
  })

  it.each(simple.map((r) => r.q))('simple stays on the cheapest model: %s', (q) => {
    expect(assessDifficulty(q).tier).toBe('base')
  })

  it('at least 90 % of the hard questions go one step up', () => {
    const missed = hard.filter((r) => assessDifficulty(r.q).tier !== 'think').map((r) => r.q)
    expect(missed.length, missed.join('\n')).toBeLessThanOrEqual(Math.floor(hard.length * 0.1))
  })

  it("reasons are fixed labels, never the user's words", () => {
    for (const { q } of rows) {
      for (const reason of assessDifficulty(q).reasons) expect(DIFFICULTY_REASONS).toContain(reason)
    }
  })
})

// Written after the rules were finished and never tuned against. Only the cost side is pinned: how many of its hard
// questions go up is a measurement (3 of 20 when written), not a target to fit the rules to.
describe('assessDifficulty against the held-out questions', () => {
  it.each(
    load('./ask-difficulty.heldout.json')
      .filter((r) => r.label === 'simple')
      .map((r) => r.q)
  )('simple stays on the cheapest model: %s', (q) => {
    expect(assessDifficulty(q).tier).toBe('base')
  })
})

describe('speed', () => {
  const units = ['design the system and compare ', '\n1. ', '"""a ', '``` ', 'why ', 'aaaaaaaa']
  const fill = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
  const best = (text: string): number => {
    let ms = Infinity
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now()
      assessDifficulty(text)
      ms = Math.min(ms, performance.now() - t0)
    }
    return ms
  }

  it.each(units)('stays quick on 20,000 characters of %j', (unit) => {
    // Under 1 ms on a current Mac; the margin is for slow shared CI runners.
    expect(best(fill(unit, 20_000))).toBeLessThan(10)
  })

  it.each([...units, ' ', '\n', '1', '?. ', 'design a '])('cannot blow up on 100,000 characters of %j', (unit) => {
    expect(best(fill(unit, 100_000))).toBeLessThan(50)
  })
})

describe('a fact-check follows the question check', () => {
  const check = (claim: string) =>
    routeTier({ mode: 'answer', kind: 'factcheck', prompt: buildFactCheckClaimPrompt(claim) }, 'auto')

  it.each(['the sky is blue', 'water boils when heated', 'le ciel est bleu'])('stays cheap: %s', (claim) => {
    expect(check(claim)).toBe('base')
  })

  it.each([
    'Our revenue grew 30% last year',
    'The contract was signed in March',
    'The GDPR forbids storing that data',
    'It costs a few million euros',
    'Postgres is faster than MySQL',
    'La loi interdit cette pratique',
    'Nous avons doublé nos ventes',
    'Notre offre est moins chère que la leur'
  ])('goes up: %s', (claim) => {
    expect(check(claim)).toBe('think')
  })

  it('a claim that cannot be read here (screen) keeps the careful tier', () => {
    expect(routeTier({ mode: 'vision', kind: 'factcheck', prompt: FACT_CHECK_SCREEN_PROMPT }, 'auto')).toBe('think')
  })

  it('never and always keep their meaning', () => {
    const prompt = buildFactCheckClaimPrompt('Revenue grew 30%')
    expect(routeTier({ mode: 'answer', kind: 'factcheck', prompt }, 'never')).toBe('base')
    expect(routeTier({ mode: 'answer', kind: 'factcheck', prompt }, 'always')).toBe('think')
  })
})
