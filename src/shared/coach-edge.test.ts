import { describe, expect, it } from 'vitest'
import { RIGHT_EDGE_HANDLE, anchorY, cardTop, restRect } from './right-edge-geometry'
import {
  COACH_EDGE_ACTIONS,
  COACH_EDGE_OFF,
  COACH_FIRST_OPEN_MS,
  COACH_HOVER_GRACE_MS,
  coachActionNotice,
  coachEdgeContentHeight,
  coachEdgeRect,
  coachEdgeWantsOpen,
  coachRevealTrigger,
  isCoachEdgeAction,
  isCoachEdgeLive,
  type CoachEdgeView
} from './coach-edge'
import type { CoachCue } from './live-coach/types'
import { initialCoachState } from './live-coach/engine'

const WORK = { x: 0, y: 25, width: 1440, height: 800 }

const view = (over: Partial<CoachEdgeView> = {}): CoachEdgeView => ({
  enabled: true,
  contentProtection: true,
  listening: true,
  stopping: false,
  state: initialCoachState(),
  userPaused: false,
  consentNeeded: false,
  aiReady: true,
  harness: false,
  brief: { shown: false, loading: false, result: null },
  context: null,
  ...over
})

describe('coach display edge', () => {
  it('places a hoverable handle on the display edge and opens a compact card inside the work area', () => {
    const shut = coachEdgeRect(WORK, false)
    const open = coachEdgeRect(WORK, true, 180)
    const anchor = anchorY(WORK)
    expect(shut).toEqual(restRect('handle', WORK, anchor))
    expect(shut.width).toBe(RIGHT_EDGE_HANDLE.width)
    expect(shut.height).toBe(RIGHT_EDGE_HANDLE.height)
    expect(shut.x + shut.width).toBe(WORK.x + WORK.width)
    expect(open.width).toBe(420)
    expect(open.height).toBe(184)
    expect(WORK.x + WORK.width - (open.x + open.width)).toBe(12)
    expect(open.y).toBe(cardTop(WORK, anchor, open.height))
    expect(open.x).toBeGreaterThanOrEqual(WORK.x)
    expect(open.y).toBeGreaterThanOrEqual(WORK.y)
    expect(open.x + open.width).toBeLessThanOrEqual(WORK.x + WORK.width)
    expect(open.y + open.height).toBeLessThanOrEqual(WORK.y + WORK.height)
  })

  it('ceils the open height to 8 px and clamps it, including on a display with a negative origin', () => {
    expect(coachEdgeRect(WORK, true, 50).height).toBe(136)
    expect(coachEdgeRect(WORK, true, 900).height).toBe(752)
    expect(coachEdgeRect(WORK, true, Number.NaN).height).toBe(320)
    expect(coachEdgeRect(WORK, true, Number.POSITIVE_INFINITY).height).toBe(320)
    expect(coachEdgeRect(WORK, true).height).toBe(320)
    const narrow = { x: 10, y: 0, width: 200, height: 800 }
    const slim = coachEdgeRect(narrow, true, 180)
    expect(slim.width).toBe(176)
    expect(slim.x + slim.width).toBeLessThanOrEqual(narrow.x + narrow.width)
    const top = { x: -70, y: -1055, width: 1920, height: 1055 }
    const raised = coachEdgeRect(top, true, 180)
    expect(raised.width).toBe(420)
    expect(raised.height).toBe(184)
    expect(coachEdgeRect(top, true, 1200).height).toBe(960)
    expect(top.x + top.width - (raised.x + raised.width)).toBe(12)
    expect(raised.x).toBeGreaterThanOrEqual(top.x)
    expect(raised.y).toBeGreaterThanOrEqual(top.y)
    expect(raised.x + raised.width).toBeLessThanOrEqual(top.x + top.width)
    expect(raised.y + raised.height).toBeLessThanOrEqual(top.y + top.height)
    const short = { x: 0, y: 0, width: 800, height: 100 }
    const fitted = coachEdgeRect(short, true, 400)
    expect(fitted.height).toBe(52)
    expect(fitted.y).toBeGreaterThanOrEqual(short.y)
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(short.y + short.height)
  })

  it('keeps the hover grace at 400ms and the first open long enough to read', () => {
    expect(COACH_HOVER_GRACE_MS).toBe(400)
    expect(399 >= COACH_HOVER_GRACE_MS).toBe(false)
    expect(400 >= COACH_HOVER_GRACE_MS).toBe(true)
    expect(COACH_FIRST_OPEN_MS).toBeGreaterThanOrEqual(3000)
  })

  it('ignores sub-8 px jitter and rejects a height that is not a positive number', () => {
    expect(coachEdgeContentHeight(180, null)).toBe(184)
    expect(coachEdgeContentHeight(184, 180)).toBeNull()
    expect(coachEdgeContentHeight(190, 180)).toBe(192)
    expect(coachEdgeContentHeight(50, null)).toBe(136)
    expect(coachEdgeContentHeight(1200, null)).toBe(960)
    expect(coachEdgeContentHeight(Number.NaN, null)).toBeNull()
    expect(coachEdgeContentHeight(0, null)).toBeNull()
    expect(coachEdgeContentHeight(-4, null)).toBeNull()
  })

  it('a pending consent question opens the edge by itself, and only during a live call', () => {
    expect(coachEdgeWantsOpen(view({ consentNeeded: true }), false)).toBe(true)
    expect(coachEdgeWantsOpen(view({ consentNeeded: true, stopping: true }), false)).toBe(false)
    expect(coachEdgeWantsOpen(view({ consentNeeded: true, listening: false }), false)).toBe(false)
    expect(coachEdgeWantsOpen(view(), false)).toBe(false)
    expect(coachEdgeWantsOpen(null, false)).toBe(false)
    expect(coachEdgeWantsOpen(null, true)).toBe(true)
  })

  it('only an explicit enabled view is live; off and malformed payloads are not', () => {
    expect(isCoachEdgeLive(view())).toBe(true)
    expect(isCoachEdgeLive(COACH_EDGE_OFF)).toBe(false)
    for (const bad of [null, undefined, 'yes', 1, {}, { enabled: 'true' }]) expect(isCoachEdgeLive(bad)).toBe(false)
  })

  it('the view is plain data that survives the structured clone between windows', () => {
    const v = view()
    expect(structuredClone(v)).toEqual(v)
  })

  it('keeps only an asking or failed action notice', () => {
    expect(coachActionNotice('failed')).toBe('failed')
    expect(coachActionNotice('asking')).toBe('asking')
    expect(coachActionNotice(null)).toBeNull()
    expect(coachActionNotice(undefined)).toBeNull()
    expect(coachActionNotice('nope')).toBeNull()
    expect(coachActionNotice(1)).toBeNull()
    expect(coachActionNotice({})).toBeNull()
  })

  it('knows only the fixed taps', () => {
    for (const a of COACH_EDGE_ACTIONS) expect(isCoachEdgeAction(a)).toBe(true)
    for (const bad of ['', 'quit', 'DONE', null, 3, {}]) expect(isCoachEdgeAction(bad)).toBe(false)
    expect(isCoachEdgeAction('hover-pause')).toBe(true)
    expect(isCoachEdgeAction('hover-resume')).toBe(true)
    expect(isCoachEdgeAction('nudge-now')).toBe(true)
    expect(isCoachEdgeAction({ type: 'prep-company', company: 'Airbus', seq: 2 })).toBe(true)
    expect(isCoachEdgeAction({ type: 'prep-company', company: 'Airbus', seq: -1 })).toBe(false)
    expect(
      isCoachEdgeAction({ type: 'ask-deeper', say: 'Ask about timeline.', chip: 'Counter', citation: 'BBC, 8 Dec' })
    ).toBe(true)
    expect(isCoachEdgeAction({ type: 'ask-deeper', say: '   ' })).toBe(false)
  })
})

describe('first open after Accept', () => {
  it('opens for a visible cue after the first reveal, and that reveal ends with the call', () => {
    const live = view()
    expect(coachRevealTrigger(null, live)).toBe(true)
    expect(coachRevealTrigger(live, live)).toBe(false)
    expect(coachRevealTrigger(view({ consentNeeded: true }), view())).toBe(true)
    expect(coachRevealTrigger(live, null)).toBe(false)
    expect(coachEdgeWantsOpen(live, false, true)).toBe(true)
    expect(coachEdgeWantsOpen(live, false, false)).toBe(false)

    const state = initialCoachState()
    const cue: CoachCue = {
      id: 'c1',
      type: 'pace',
      key: 'c1',
      chip: 'Hand over',
      say: 'What does that look like on your side?',
      why: 'You have talked for a while.',
      createdAtMs: 1,
      evidenceT: null,
      priority: 40
    }
    const cued = view({ state: { ...state, arbiter: { ...state.arbiter, visible: cue } } })
    expect(coachEdgeWantsOpen(cued, false, false)).toBe(true)

    const ended = view({ listening: false })
    expect(coachEdgeWantsOpen(ended, false, true)).toBe(false)
    expect(coachEdgeWantsOpen(ended, true, true)).toBe(true)
    const brief = view({ listening: false, brief: { shown: true, loading: false, result: null } })
    expect(coachEdgeWantsOpen(brief, false, false)).toBe(true)
    expect(coachEdgeWantsOpen(view({ listening: true, stopping: true }), false, true)).toBe(false)
    expect(coachEdgeWantsOpen(view({ consentNeeded: true, listening: false }), false, true)).toBe(false)
    expect(coachEdgeWantsOpen(null, false, true)).toBe(false)
    const hidden = initialCoachState()
    hidden.status = 'off'
    const quiet = view({ state: { ...hidden, arbiter: { ...hidden.arbiter, visible: cue } } })
    expect(coachEdgeWantsOpen(quiet, false, false)).toBe(false)
  })
})

describe('the goal typed on the consent card', () => {
  it('crosses the edge window only as a short string', () => {
    expect(isCoachEdgeAction({ type: 'goal', goal: 'agree a start date' })).toBe(true)
    expect(isCoachEdgeAction({ type: 'goal', goal: 'x'.repeat(161) })).toBe(false)
    expect(isCoachEdgeAction({ type: 'goal', goal: 5 })).toBe(false)
  })
})
