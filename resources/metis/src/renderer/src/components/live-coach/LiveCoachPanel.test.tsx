import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'
import { LiveCoachPanel } from './LiveCoachPanel'

const cue: CoachCue = {
  id: 'discovery:impact',
  type: 'discovery',
  key: 'discovery:impact',
  chip: 'Go deeper',
  say: 'How many hours a week does this take?',
  why: 'No number yet.',
  item: 'impact',
  createdAtMs: 0,
  evidenceT: null,
  priority: 10
}

const commitment = (t: number, text: string): CaptureItem => ({
  kind: 'commitment',
  text,
  t,
  by: 'you',
  source: 'local'
})
const pain: CaptureItem = { kind: 'pain', text: 'slow weekly reports', t: 3, by: 'them', source: 'model' }

function stateOf(over: Partial<CoachState> = {}, visible: CoachCue | null = null): CoachState {
  const base = initialCoachState()
  return { ...base, arbiter: { ...base.arbiter, visible }, ...over }
}

const html = (state: CoachState, aiReady?: boolean | null): string =>
  renderToStaticMarkup(
    createElement(LiveCoachPanel, { variant: 'dock', state, aiReady, onDone: vi.fn(), onNotUseful: vi.fn() })
  )
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('LiveCoachPanel', () => {
  it('shows one cue card and, under Then ask, the next question', () => {
    const out = html(stateOf({}, cue))
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(out).toContain('Then ask')
    expect(out).not.toContain('Next question')
    expect(out).toContain('When do you need this in place?')
    expect(count(out, cue.say)).toBe(1)
  })

  it('shows Next question and the question when there is no cue', () => {
    const out = html(stateOf())
    expect(out).not.toContain('data-cue-card')
    expect(out).toContain('Next question')
    expect(out).not.toContain('Then ask')
    expect(out).toContain('How many hours a week does this take?')
  })

  it('says it is listening when on with no cue, and not while a cue is shown', () => {
    const idle = 'Listening. I will speak up only when it helps.'
    expect(html(stateOf())).toContain(idle)
    expect(html(stateOf({}, cue))).not.toContain(idle)
  })

  it('says how many follow-ups were saved, in the singular for one', () => {
    const two = html(stateOf({ captures: [commitment(1, 'send the deck'), commitment(2, 'book a call')] }))
    expect(two).toContain('2 follow-ups saved for after the call')
    const one = html(stateOf({ captures: [commitment(1, 'send the deck')] }))
    expect(one).toContain('1 follow-up saved for after the call')
    expect(one).not.toContain('1 follow-ups')
  })

  it('never shows the checklist, the talk bar or what was captured', () => {
    const base = initialCoachState()
    const state = stateOf({
      youShare: 0.4,
      captures: [commitment(1, 'send the deck'), pain],
      checklist: { ...base.checklist, impact: 'done', nextStep: 'done', pain: 'done' }
    })
    const out = html(state)
    for (const banned of [
      'data-checklist-row',
      'Checklist',
      'Captured',
      'Talk time',
      '% you',
      'send the deck',
      pain.text
    ]) {
      expect(out, banned).not.toContain(banned)
    }
  })

  it('renders nothing when paused and there are no follow-ups', () => {
    expect(html(stateOf({ status: 'paused-user' }))).toBe('')
  })

  it('still says the AI checks are off once a model check was tried and failed', () => {
    const out = html(stateOf({ modelAttempted: true, modelAvailable: false }))
    expect(out).toContain('AI checks are off right now. Pace and clarity cues still work.')
  })

  const NO_AI =
    'No AI is connected yet, so only pace and clarity tips show. The coach starts by itself once your command line tool or the company AI is ready.'

  it('says no AI is connected when main answered that none is ready, and then not that the checks are off', () => {
    const out = html(stateOf({ modelAttempted: true, modelAvailable: false }), false)
    expect(out).toContain(NO_AI)
    expect(out).not.toContain('AI checks are off right now')
  })

  it('does not say it while main has not answered or says an AI is ready', () => {
    expect(html(stateOf())).not.toContain(NO_AI)
    expect(html(stateOf(), null)).not.toContain(NO_AI)
    expect(html(stateOf(), true)).not.toContain(NO_AI)
  })

  it('says no AI is connected even while cues are paused', () => {
    expect(html(stateOf({ status: 'paused-user' }), false)).toContain(NO_AI)
  })

  it('says only the microphone is heard when the far side is not', () => {
    const out = html(stateOf({ farSideHeard: false }))
    expect(out).toContain('Only your microphone is being heard.')
    expect(html(stateOf({ farSideHeard: true }))).not.toContain('Only your microphone is being heard.')
  })
})
