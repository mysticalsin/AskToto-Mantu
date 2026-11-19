import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from './copy'
import { initialCoachState, type CoachState } from './engine'
import { followUpCount, nextQuestion, visibleCue } from './next-question'
import type { CaptureItem, ChecklistItem, ChecklistState, CoachCue } from './types'

const checklist = (open: ChecklistItem[]): CoachState['checklist'] => ({
  context: 'unknown',
  pain: 'unknown',
  impact: 'unknown',
  tools: 'unknown',
  stakeholders: 'unknown',
  timeline: 'unknown',
  nextStep: 'unknown',
  ...Object.fromEntries(open.map((item) => [item, 'open' as ChecklistState]))
})

const cue = (type: CoachCue['type'], item?: ChecklistItem): CoachCue => ({
  id: `${type}:${item ?? 'x'}`,
  type,
  key: `${type}:${item ?? 'x'}`,
  chip: 'Chip',
  say: 'Say this.',
  why: 'Because.',
  item,
  createdAtMs: 0,
  evidenceT: null,
  priority: 10
})

function stateOf(over: Partial<CoachState> = {}, visible: CoachCue | null = null): CoachState {
  const base = initialCoachState()
  return { ...base, arbiter: { ...base.arbiter, visible }, ...over }
}

describe('nextQuestion', () => {
  it('asks the first open item in checklist order, from the fixed table', () => {
    const state = stateOf({ checklist: checklist(['impact', 'timeline']) })
    expect(nextQuestion(state)).toBe('How many hours a week does this take?')
    expect(nextQuestion(state)).toBe(LIVE_COACH_COPY.ask.impact)
  })

  it('skips the item the visible discovery cue already asks', () => {
    const state = stateOf({ checklist: checklist(['impact', 'timeline']) }, cue('discovery', 'impact'))
    expect(nextQuestion(state)).toBe('When do you need this in place?')
  })

  it('has nothing to add when the only open item is the one the visible close cue asks', () => {
    const state = stateOf({ checklist: checklist(['nextStep']) }, cue('close', 'nextStep'))
    expect(nextQuestion(state)).toBeNull()
    expect(nextQuestion({ ...state, arbiter: { ...state.arbiter, visible: null } })).toBe(
      'What should we each do next, and by when?'
    )
  })

  it('never asks about an item that is unknown', () => {
    expect(nextQuestion(stateOf({ checklist: checklist([]) }))).toBeNull()
  })

  it('never asks about an item that is done', () => {
    const done = { ...checklist([]), impact: 'done' as ChecklistState }
    expect(nextQuestion(stateOf({ checklist: done }))).toBeNull()
  })

  it('is null while the coach is paused', () => {
    expect(nextQuestion(stateOf({ status: 'paused-user', checklist: checklist(['impact']) }))).toBeNull()
  })
})

describe('visibleCue', () => {
  it('returns the cue while the coach is on', () => {
    const shown = cue('pace')
    expect(visibleCue(stateOf({}, shown))).toBe(shown)
  })

  it('returns null while paused, even when a cue is set', () => {
    expect(visibleCue(stateOf({ status: 'paused-user' }, cue('pace')))).toBeNull()
  })
})

describe('followUpCount', () => {
  it('counts only the commitments', () => {
    const item = (kind: CaptureItem['kind'], t: number): CaptureItem => ({
      kind,
      text: `text ${t}`,
      t,
      by: 'you',
      source: 'local'
    })
    const captures = [item('commitment', 1), item('pain', 2), item('commitment', 3)]
    expect(followUpCount(stateOf({ captures }))).toBe(2)
    expect(followUpCount(stateOf())).toBe(0)
  })
})
