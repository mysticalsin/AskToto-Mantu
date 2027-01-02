import { describe, expect, it } from 'vitest'
import { ANSWER_FIRST_RAIL } from './answer-first'
import { codingLevelLine, inferCodingLevel, isCodingLevel, DEFAULT_CODING_LEVEL } from './coding-level'
import { routeTier } from './routing'

describe('coding level line', () => {
  it('defaults to intermediate and follows the setting', () => {
    expect(DEFAULT_CODING_LEVEL).toBe('intermediate')
    expect(codingLevelLine(undefined, 'reverse a string')).toMatch(/codes regularly/)
    expect(codingLevelLine('beginner', 'reverse a string')).toMatch(
      /step-by-step explanation in plain words, comments inside the code/
    )
    expect(codingLevelLine('expert', 'reverse a string')).toMatch(/code first, minimal prose, no basics/)
    expect(isCodingLevel('guru')).toBe(false)
  })
  it('a question that makes the level obvious wins for that turn', () => {
    expect(inferCodingLevel("I'm new to coding, how do loops work?")).toBe('beginner')
    expect(inferCodingLevel('senior engineer here, skip the basics: debounce in TS')).toBe('expert')
    expect(codingLevelLine('expert', "I'm a beginner, show a loop")).toMatch(/beginner/)
    expect(inferCodingLevel('reverse a string')).toBeNull()
  })
  it('is one short line', () => {
    for (const l of ['beginner', 'intermediate', 'expert']) expect(codingLevelLine(l, 'x')).not.toContain('\n')
  })
})

describe('code quality and format rules in the rail', () => {
  it('asks for complete runnable code, imports, and an exact length when one is requested', () => {
    expect(ANSWER_FIRST_RAIL).toMatch(/complete and runnable/)
    expect(ANSWER_FIRST_RAIL).toMatch(/import or version/)
    expect(ANSWER_FIRST_RAIL).toMatch(/explicit length or shape \("in 2 sentences"/)
    expect(ANSWER_FIRST_RAIL).toMatch(/never LaTeX/)
    expect(ANSWER_FIRST_RAIL).not.toMatch(/—/)
  })
  it('reads "2x3" as 2 rows by 3 columns, rows first', () => {
    expect(ANSWER_FIRST_RAIL).toMatch(/"2x3" means 2 rows by 3 columns, header row included/)
  })
})

describe('tier for coding asks', () => {
  it('starts every coding ask on the quick tier unless depth is asked for', () => {
    const prompt = 'Write Go code for a distributed token bucket rate limiter that is free of races'
    expect(routeTier({ mode: 'answer', prompt }, 'auto')).toBe('base')
    expect(routeTier({ mode: 'answer', prompt: `Think hard. ${prompt}` }, 'auto')).toBe('think')
    expect(routeTier({ mode: 'answer', prompt: `Think hard. ${prompt}` }, 'never')).toBe('base')
  })
})
