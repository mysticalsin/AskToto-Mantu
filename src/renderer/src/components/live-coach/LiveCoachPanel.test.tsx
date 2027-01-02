import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import { intelCue } from '@shared/live-coach/company-intel'
import type { LiveReflex } from '@shared/live-coach/reflex'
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
  actionNotice?: 'asking' | 'failed' | null,
  onNudgeNow?: () => void
): string =>
  renderToStaticMarkup(
    createElement(LiveCoachPanel, {
      variant: 'dock',
      state,
      aiReady,
      onDone: vi.fn(),
      onNotUseful: vi.fn(),
      ...(actionNotice ? { actionNotice } : {}),
      ...(onNudgeNow ? { onNudgeNow } : {})
    })
  )
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('LiveCoachPanel', () => {
  it('says once that there is nothing to add while paused, not twice in two ways', () => {
    const paused = (nothingNew: boolean): string =>
      renderToStaticMarkup(
        createElement(LiveCoachPanel, {
          variant: 'dock',
          state: stateOf({ status: 'paused-user' }),
          nothingNew,
          onDone: vi.fn(),
          onNotUseful: vi.fn()
        })
      )
    expect(paused(true)).toContain(LIVE_COACH_COPY.nothingNew)
    expect(paused(true)).not.toContain(LIVE_COACH_COPY.waiting)
    expect(paused(false)).toContain(LIVE_COACH_COPY.waiting)
  })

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
    const idle = 'Listening. Context shows here when there is something worth knowing.'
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

  it('is never blank: paused with nothing to show still reads a calm placeholder', () => {
    for (const status of ['paused-user', 'paused-quiet', 'paused-transcript'] as const) {
      const out = html(stateOf({ status }))
      expect(out, status).toContain('data-live-coach-panel')
      expect(out, status).toContain(LIVE_COACH_COPY.waiting)
    }
    expect(html(stateOf({}, cue))).not.toContain(LIVE_COACH_COPY.waiting)
  })

  it('shows only the line, the question and the follow-ups, with Used it and Skip', () => {
    const out = html(stateOf({ captures: [commitment(1, 'send the deck')] }, cue))
    expect(out).toContain(cue.say)
    expect(out).toContain(cue.why)
    expect(out).toContain('Used it')
    expect(out).toContain('Skip')
    expect(out).toContain('1 follow-up saved for after the call')
  })

  it('still says the AI checks are off once a model check was tried and failed', () => {
    const out = html(stateOf({ modelAttempted: true, modelAvailable: false }))
    expect(out).toContain('AI checks are off right now. Pace and clarity cues still work.')
  })

  const NO_AI = 'No AI connected yet. Pace tips only.'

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
    expect(out).toContain('Only your microphone is heard.')
    expect(html(stateOf({ farSideHeard: true }))).not.toContain('Only your microphone is heard.')
  })

  it('shows one quiet count when another cue is waiting, and still only one card', () => {
    const waiting = { ...cue, id: 'next:budget', key: 'next:budget', say: 'Who owns the budget?' }
    const state = stateOf({}, cue)
    state.arbiter.queue = [waiting]
    const out = html(state)
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(out).toContain('data-coach-queue-count')
    expect(out).toContain('+1')
    expect(out).not.toContain(waiting.say)
    expect(html(stateOf({}, cue))).not.toContain('data-coach-queue-count')
  })

  it('shows the action notice, and nothing when there is none', () => {
    const asking = html(stateOf(), null, 'asking')
    expect(asking).toContain(LIVE_COACH_COPY.sources.actionAsked)
    expect(asking).toContain('role="status"')
    expect(asking).toContain('data-live-coach-action-notice')
    expect(html(stateOf(), null, 'failed')).toContain(LIVE_COACH_COPY.sources.actionFailed)
    expect(html(stateOf())).not.toContain(LIVE_COACH_COPY.sources.actionAsked)
    expect(html(stateOf())).not.toContain('data-live-coach-action-notice')
  })

  it('shows the Coach now button only when on, aiReady is true, and onNudgeNow is provided', () => {
    const nudge = vi.fn()
    const idleWithNudge = html(stateOf({ status: 'on' }), true, null, nudge)
    expect(idleWithNudge).toContain('data-coach-nudge-now')
    expect(idleWithNudge).toContain(LIVE_COACH_COPY.nudgeNow)

    const cueWithNudge = html(stateOf({ status: 'on' }, cue), true, null, nudge)
    expect(cueWithNudge).toContain('data-coach-nudge-now')

    expect(html(stateOf({ status: 'on' }), true)).not.toContain('data-coach-nudge-now')
    expect(html(stateOf({ status: 'on' }), false, null, nudge)).not.toContain('data-coach-nudge-now')
    expect(html(stateOf({ status: 'on' }), null, null, nudge)).not.toContain('data-coach-nudge-now')
    expect(html(stateOf({ status: 'on' }), undefined, null, nudge)).not.toContain('data-coach-nudge-now')
    for (const status of ['paused-user', 'paused-quiet', 'paused-transcript', 'off'] as const) {
      expect(html(stateOf({ status }), true, null, nudge), status).not.toContain('data-coach-nudge-now')
    }
  })

  it('shows a crisp outlet badge for company intel context cues without cluttering non-intel cues', () => {
    const intel = intelCue(
      {
        text: 'Airbus opens new European AI hub',
        tip: 'Tie to digital roadmap',
        sourceId: 'gdelt-news',
        sourceName: 'BBC',
        date: '2026-12-08',
        url: 'https://www.bbc.com/news/airbus'
      },
      1000
    )
    const out = html(stateOf({}, intel))
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(out).toContain('data-coach-intel-cue')
    expect(out).toContain('data-coach-intel-outlet')
    expect(out).toContain('BBC, 8 Dec')
    expect(out).toContain('Airbus opens new European AI hub')
    expect(html(stateOf({}, cue))).not.toContain('data-coach-intel-cue')
  })

  it('shows the live reflex pill when reflex is present and no cue is visible, and hides it when a cue is shown', () => {
    const reflex: LiveReflex = {
      kind: 'pricing',
      label: 'Pricing pushback detected, framing counter',
      matchedText: 'Your proposal is 25% above our Q3 budget.',
      detectedAtMs: 1_000
    }
    const idleWithReflex = renderToStaticMarkup(
      createElement(LiveCoachPanel, {
        variant: 'dock',
        state: stateOf({ status: 'on' }),
        aiReady: true,
        reflex,
        onDone: vi.fn(),
        onNotUseful: vi.fn()
      })
    )
    expect(idleWithReflex).toContain('data-coach-reflex')
    expect(idleWithReflex).toContain('data-reflex-kind="pricing"')
    expect(idleWithReflex).toContain('Pricing pushback detected, framing counter')
    expect(idleWithReflex).not.toContain(LIVE_COACH_COPY.idle)

    const cueWithReflex = renderToStaticMarkup(
      createElement(LiveCoachPanel, {
        variant: 'dock',
        state: stateOf({ status: 'on' }, cue),
        aiReady: true,
        reflex,
        onDone: vi.fn(),
        onNotUseful: vi.fn()
      })
    )
    expect(cueWithReflex).not.toContain('data-coach-reflex')
    expect(cueWithReflex).toContain('data-cue-card')
  })

  it('passes onPin and onAskDeeper through to CueCard when provided', () => {
    const out = renderToStaticMarkup(
      createElement(LiveCoachPanel, {
        variant: 'dock',
        state: stateOf({ status: 'on' }, cue),
        onDone: vi.fn(),
        onNotUseful: vi.fn(),
        onPin: vi.fn(),
        onAskDeeper: vi.fn()
      })
    )
    expect(out).toContain('data-cue-pin')
    expect(out).toContain('data-cue-deeper')
  })
})
