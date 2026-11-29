import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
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

const html = (
  state: CoachState,
  aiReady?: boolean | null,
  actionNotice?: 'asking' | 'failed' | null
): string =>
  renderToStaticMarkup(
    createElement(LiveCoachPanel, {
      variant: 'dock',
      state,
      aiReady,
      onDone: vi.fn(),
      onNotUseful: vi.fn(),
      ...(actionNotice ? { actionNotice } : {})
    })
  )
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('LiveCoachPanel', () => {
  it('shows one cue card and, under Then ask, the next question', () => {
    const out = html(stateOf({}, cue))
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(out).toContain('data-cue-priority')
    expect(out).toContain('CONSIDER')
    expect(out).toContain(cue.why)
    expect(out).not.toContain(cue.chip)
    expect(out).toContain('Then ask')
    expect(out).not.toContain('Next question')
    expect(out).toContain('When do you need this in place?')
    expect(count(out, cue.say)).toBe(1)
    expect(out).not.toContain('glass-strong')
  })

  it('with no cue says only that the coach is quiet', () => {
    const out = html(stateOf())
    expect(out).not.toContain('data-cue-card')
    expect(out).not.toContain('Next question')
    expect(out).not.toContain('Then ask')
    expect(out).not.toContain('How many hours a week does this take?')
    expect(out).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(out).not.toContain('ACT NOW')
    expect(out).not.toContain('CONSIDER')
    expect(out).not.toContain('REMEMBER')
  })

  it('does not claim to be listening when on with no cue, and not while a cue is shown', () => {
    const idle = 'Listening. I will speak up only when it helps.'
    expect(html(stateOf())).not.toContain(idle)
    expect(html(stateOf())).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(html(stateOf({}, cue))).not.toContain(idle)
    expect(html(stateOf({}, cue))).not.toContain(LIVE_COACH_COPY.edgeWaiting)
  })

  it('OVERLAY-AC-21: one cue says who it is for, and an idle panel does not invent that line', () => {
    const withCue = html(stateOf({}, cue))
    expect(withCue).toContain(cue.say)
    expect(withCue).toContain(cue.why)
    expect(withCue).toContain(LIVE_COACH_COPY.forYou)
    expect(html(stateOf())).not.toContain(LIVE_COACH_COPY.forYou)
  })

  it('does not turn saved commitments into a second line on the card', () => {
    const two = html(stateOf({ captures: [commitment(1, 'send the deck'), commitment(2, 'book a call')] }))
    expect(two).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(two).not.toContain('follow-ups saved')
    expect(two).not.toContain('send the deck')
    const one = html(stateOf({ captures: [commitment(1, 'send the deck')] }, cue))
    expect(one).toContain(cue.say)
    expect(one).not.toContain('follow-up')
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

  it('is never blank: paused with nothing to show still reads the quiet sentence', () => {
    for (const status of ['paused-user', 'paused-quiet', 'paused-transcript'] as const) {
      const out = html(stateOf({ status }))
      expect(out, status).toContain('data-live-coach-panel')
      expect(out, status).toContain(LIVE_COACH_COPY.edgeWaiting)
      expect(out, status).not.toContain(LIVE_COACH_COPY.waiting)
    }
    expect(html(stateOf({}, cue))).not.toContain(LIVE_COACH_COPY.waiting)
    expect(html(stateOf({}, cue))).not.toContain(LIVE_COACH_COPY.edgeWaiting)
  })

  it('shows the line, why it appeared, the question, Used it and Skip', () => {
    const out = html(stateOf({ captures: [commitment(1, 'send the deck')] }, cue))
    expect(out).toContain(cue.say)
    expect(out).toContain(cue.why)
    expect(out).toContain('CONSIDER')
    expect(out).toContain('Used it')
    expect(out).toContain('Skip')
    expect(out).not.toContain('follow-up')
  })

  it('does not add an AI or microphone line beside the recommendation', () => {
    const quiet = html(stateOf({ modelAttempted: true, modelAvailable: false, farSideHeard: false }), false)
    expect(quiet).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(quiet).not.toContain(LIVE_COACH_COPY.modelOff)
    expect(quiet).not.toContain(LIVE_COACH_COPY.noAi)
    expect(quiet).not.toContain(LIVE_COACH_COPY.micOnly)
    const withCue = html(stateOf({ modelAttempted: true, modelAvailable: false, farSideHeard: false }, cue), false)
    expect(withCue).toContain(cue.say)
    expect(withCue).not.toContain(LIVE_COACH_COPY.modelOff)
    expect(withCue).not.toContain(LIVE_COACH_COPY.noAi)
    expect(withCue).not.toContain(LIVE_COACH_COPY.micOnly)
  })

  it('shows one card when another cue is waiting, and does not preview it', () => {
    const waiting = { ...cue, id: 'next:budget', key: 'next:budget', say: 'Who owns the budget?' }
    const state = stateOf({}, cue)
    state.arbiter.queue = [waiting]
    const out = html(state)
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(out).not.toContain('data-coach-queue-count')
    expect(out).not.toContain('+1')
    expect(out).not.toContain(waiting.say)
  })

  it('shows the action notice beside a cue, and only the quiet sentence when there is no cue', () => {
    const asking = html(stateOf({}, cue), null, 'asking')
    expect(asking).toContain(LIVE_COACH_COPY.sources.actionAsked)
    expect(asking).toContain('role="status"')
    expect(asking).toContain('data-live-coach-action-notice')
    expect(html(stateOf({}, cue), null, 'failed')).toContain(LIVE_COACH_COPY.sources.actionFailed)
    const quiet = html(stateOf(), null, 'asking')
    expect(quiet).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(quiet).not.toContain(LIVE_COACH_COPY.sources.actionAsked)
    expect(quiet).not.toContain('data-live-coach-action-notice')
    expect(html(stateOf({}, cue))).not.toContain('data-live-coach-action-notice')
  })
})
