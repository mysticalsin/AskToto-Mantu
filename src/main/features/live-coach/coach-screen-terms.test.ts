import { describe, expect, it, vi } from 'vitest'
import {
  COACH_SCREEN_BUDGET_MS,
  COACH_SCREEN_MAX_AGE_MS,
  coachScreenTerms,
  withScreenTerms,
  type CoachScreenTermsDeps
} from './coach-screen-terms'

const NOW = 5_000_000

function deps(over: Partial<CoachScreenTermsDeps> = {}): CoachScreenTermsDeps {
  return {
    settings: () => ({ liveCoach: true, backgroundScreenContext: true }),
    coachingAllowed: () => true,
    recent: () => [{ text: 'Aldermoor renewal pipeline Aldermoor forecast', capturedAt: NOW - 5_000 }],
    now: () => NOW,
    clock: () => 0,
    ...over
  }
}

describe('coachScreenTerms', () => {
  it('returns a few distinctive words from fresh on-device screen text', () => {
    expect(coachScreenTerms(deps())).toEqual(['aldermoor', 'forecast', 'pipeline', 'renewal'])
  })

  it('caps at six terms', () => {
    const text = 'alpha bravo charlie delta echoes foxtrot golfing hotel indigo juliet'
    expect(coachScreenTerms(deps({ recent: () => [{ text, capturedAt: NOW }] }))).toHaveLength(6)
  })

  it('ignores screen text older than a minute', () => {
    const recent = () => [{ text: 'Aldermoor renewal', capturedAt: NOW - COACH_SCREEN_MAX_AGE_MS - 1 }]
    expect(coachScreenTerms(deps({ recent }))).toEqual([])
  })

  it.each([
    ['the coach is off', { settings: () => ({ liveCoach: false, backgroundScreenContext: true }) }],
    ['background screen context is off', { settings: () => ({ liveCoach: true, backgroundScreenContext: false }) }],
    ['the organisation turned coaching off', { coachingAllowed: () => false }]
  ])('does not read the screen ring at all when %s', (_label, over) => {
    const recent = vi.fn(() => [{ text: 'Aldermoor', capturedAt: NOW }])
    expect(coachScreenTerms(deps({ ...over, recent }))).toEqual([])
    expect(recent).not.toHaveBeenCalled()
  })

  it('no reader, a thrown read, or a non-array is no terms and never throws', () => {
    expect(coachScreenTerms(deps({ recent: () => null }))).toEqual([])
    expect(
      coachScreenTerms(
        deps({
          recent: () => {
            throw new Error('ring gone')
          }
        })
      )
    ).toEqual([])
    expect(coachScreenTerms(deps({ recent: () => 'nope' as never }))).toEqual([])
    expect(
      coachScreenTerms(
        deps({
          settings: () => {
            throw new Error('settings gone')
          }
        })
      )
    ).toEqual([])
  })

  it(`drops the terms when the scan runs past its ${COACH_SCREEN_BUDGET_MS} ms budget`, () => {
    let t = 0
    const clock = () => {
      t += COACH_SCREEN_BUDGET_MS
      return t
    }
    expect(coachScreenTerms(deps({ clock }))).toEqual([])
  })

  it('a full ring (20 reads, 256 KB) is scanned well inside the budget', () => {
    const filler = 'roadmap budget hiring vendor contract renewal '.repeat(280)
    const recent = () => Array.from({ length: 20 }, (_, n) => ({ text: filler, capturedAt: NOW - n * 1_000 }))
    const started = performance.now()
    const terms = coachScreenTerms(deps({ recent, clock: () => 0 }))
    expect(performance.now() - started).toBeLessThan(250)
    expect(terms.length).toBeGreaterThan(0)
  })
})

describe('withScreenTerms', () => {
  it('appends screen terms as lower-weight OR words after the transcript query', () => {
    expect(withScreenTerms('Globex renewal is late', ['aldermoor', 'forecast'])).toBe(
      'Globex renewal is late OR aldermoor OR forecast'
    )
  })

  it('drops terms the transcript query already has as whole words, and duplicates', () => {
    expect(withScreenTerms('Globex Renewal timing', ['renewal', 'globex', 'timing', 'aldermoor', 'aldermoor'])).toBe(
      'Globex Renewal timing OR aldermoor'
    )
  })

  it('keeps the transcript query alone when there are no terms, or no transcript query', () => {
    expect(withScreenTerms('Globex renewal', [])).toBe('Globex renewal')
    expect(withScreenTerms('   ', ['aldermoor'])).toBe('   ')
  })

  it('never adds more than six terms or an over-long token', () => {
    const terms = ['alpha', 'bravo', 'charlie', 'delta', 'echoes', 'foxtrot', 'golfing', 'q'.repeat(40)]
    const out = withScreenTerms('renewal', terms)
    expect(out.split(' OR ')).toHaveLength(7)
    expect(out).not.toContain('qqqq')
  })

  it('a term that is not a plain lowercase word is not added', () => {
    expect(withScreenTerms('renewal', ['ok-term', 'a@b', 'UPPER', 'fine'])).toBe('renewal OR fine')
  })
})
