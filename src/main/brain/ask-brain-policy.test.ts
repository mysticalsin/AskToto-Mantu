import { describe, expect, it } from 'vitest'
import {
  ASK_BRAIN_BUDGET_CHARS,
  SUGGEST_BRAIN_BUDGET_CHARS,
  SUGGEST_BRAIN_WAIT_MS,
  askBrainLookupText,
  clipAtLine,
  dispatchWaitMs,
  SUGGEST_BRAIN_REPROOF_MS,
  askBrainPolicy,
  brainBodyCap
} from './ask-brain-policy'

// ASK-FR-26 / ASK-AC-24: every ask mode consults the owner's second brain; live suggestions are capped.
describe('askBrainPolicy (ASK-FR-26, ASK-AC-24)', () => {
  it.each(['answer', 'vision', 'suggest'])('ASK-AC-24: the %s ask mode looks in the brain', (mode) => {
    expect(askBrainPolicy(mode).lookup).toBe(true)
  })

  it('ASK-AC-24: answer and vision keep the full budget and no policy wait cap', () => {
    for (const mode of ['answer', 'vision']) {
      const p = askBrainPolicy(mode)
      expect(p.budgetChars).toBe(ASK_BRAIN_BUDGET_CHARS)
      expect(p.waitCapMs).toBeUndefined()
    }
    expect(ASK_BRAIN_BUDGET_CHARS).toBe(8_000)
  })

  it('ASK-AC-24: a live suggestion gets a 200 ms wait cap and a 4000 char budget', () => {
    const p = askBrainPolicy('suggest')
    expect(p.waitCapMs).toBe(SUGGEST_BRAIN_WAIT_MS)
    expect(p.budgetChars).toBe(SUGGEST_BRAIN_BUDGET_CHARS)
    expect(SUGGEST_BRAIN_WAIT_MS).toBe(200)
    expect(SUGGEST_BRAIN_BUDGET_CHARS).toBe(4_000)
    expect(SUGGEST_BRAIN_BUDGET_CHARS).toBeLessThan(ASK_BRAIN_BUDGET_CHARS)
  })

  it.each(['summary', 'recap', 'ingest', ''])('does not look in the brain for the non-ask kind %j', (mode) => {
    expect(askBrainPolicy(mode).lookup).toBe(false)
  })
})

describe('brainBodyCap', () => {
  it('leaves the full-budget body cap at the long-standing 5000 chars', () => {
    expect(brainBodyCap(ASK_BRAIN_BUDGET_CHARS)).toBe(5_000)
    expect(brainBodyCap(undefined)).toBe(5_000)
  })

  it('shrinks the body so the whole guarded block fits the suggest budget', () => {
    const cap = brainBodyCap(SUGGEST_BRAIN_BUDGET_CHARS)
    expect(cap).toBeLessThan(SUGGEST_BRAIN_BUDGET_CHARS)
    expect(cap).toBeGreaterThan(3_000)
  })

  it('never goes negative', () => {
    expect(brainBodyCap(10)).toBe(0)
  })
})

describe('askBrainLookupText', () => {
  it('joins the prompt and transcript for an answer', () => {
    expect(askBrainLookupText({ mode: 'answer', prompt: 'P', transcript: 'T' })).toBe('P\nT')
    expect(askBrainLookupText({ mode: 'answer', prompt: 'P' })).toBe('P\n')
  })

  it('reads only the transcript tail for a live suggestion so a long meeting stays cheap', () => {
    const transcript = 'x'.repeat(50_000) + 'TAIL'
    const text = askBrainLookupText({ mode: 'suggest', prompt: '', transcript })
    expect(text.endsWith('TAIL')).toBe(true)
    expect(text.length).toBeLessThan(7_000)
  })
})

describe('clipAtLine', () => {
  it('cuts at the last line break before the cap so no fact loses its citation', () => {
    const body = 'fact one [m1]\nfact two [m2]\nfact three [m3]'
    expect(clipAtLine(body, 30)).toBe('fact one [m1]\nfact two [m2]')
    expect(clipAtLine(body, 1_000)).toBe(body)
  })

  it('falls back to a hard cut when there is no line break', () => {
    expect(clipAtLine('abcdefghij', 4)).toBe('abcd')
  })
})

describe('dispatchWaitMs (ASK-AC-26)', () => {
  it('floors a live suggestion at 50 ms so a valid slice is not dropped by a spent budget', () => {
    expect(SUGGEST_BRAIN_REPROOF_MS).toBe(50)
    expect(dispatchWaitMs('suggest', 200, 220)).toBe(50)
    expect(dispatchWaitMs('suggest', 200, 100)).toBe(100)
    expect(dispatchWaitMs('suggest', 200)).toBe(200)
  })

  it('leaves every other mode as before, including the CLI answer rule', () => {
    expect(dispatchWaitMs('answer', 1_500, 1_000)).toBe(500)
    expect(dispatchWaitMs('answer', 1_500)).toBe(1_500)
    expect(dispatchWaitMs('answer', 1_500, 2_000)).toBe(-500)
  })
})
