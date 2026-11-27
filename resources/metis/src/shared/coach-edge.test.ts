import { describe, expect, it } from 'vitest'
import {
  COACH_EDGE_ACTIONS,
  COACH_EDGE_OFF,
  COACH_EDGE_QUIET,
  COACH_FIRST_OPEN_MS,
  COACH_HOVER_GRACE_MS,
  coachActionNotice,
  coachEdgeContentHeight,
  coachEdgeRect,
  coachEdgeWantsOpen,
  coachRevealTrigger,
  isCoachEdgeAction,
  isCoachEdgeLive,
  isCoachEdgeQuiet,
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
  ...over
})

describe('coach display edge', () => {
  it('sticks a full-height panel to the right edge, shut or open', () => {
    const shut = coachEdgeRect(WORK, false)
    const open = coachEdgeRect(WORK, true, 180)
    expect(shut).toEqual(open)
    expect(open).toEqual({ x: WORK.x + WORK.width - 344, y: WORK.y, width: 344, height: WORK.height })
    expect(open.x + open.width).toBe(WORK.x + WORK.width)
    expect(coachEdgeRect(WORK, true, 50)).toEqual(open)
    expect(coachEdgeRect(WORK, true, 900)).toEqual(open)
  })

  it('stays on the right edge of a narrow, short, or negative-origin display', () => {
    const narrow = { x: 10, y: 0, width: 200, height: 800 }
    expect(coachEdgeRect(narrow, true, 180)).toEqual({ x: 10, y: 0, width: 200, height: 800 })
    const top = { x: -70, y: -1055, width: 1920, height: 1055 }
    const raised = coachEdgeRect(top, false)
    expect(raised).toEqual({ x: -70 + 1920 - 344, y: -1055, width: 344, height: 1055 })
    expect(raised.x + raised.width).toBe(top.x + top.width)
    const short = { x: 0, y: 0, width: 800, height: 100 }
    expect(coachEdgeRect(short, true, 400)).toEqual({ x: 800 - 344, y: 0, width: 344, height: 100 })
  })

  it('keeps the hover grace and the first open long enough to read', () => {
    expect(COACH_HOVER_GRACE_MS).toBeGreaterThanOrEqual(300)
    expect(COACH_FIRST_OPEN_MS).toBeGreaterThanOrEqual(3000)
  })

  it('ignores sub-8 px jitter and rejects a height that is not a positive number', () => {
    expect(coachEdgeContentHeight(180, null)).toBe(184)
    expect(coachEdgeContentHeight(184, 180)).toBeNull()
    expect(coachEdgeContentHeight(190, 180)).toBe(192)
    expect(coachEdgeContentHeight(50, null)).toBe(136)
    expect(coachEdgeContentHeight(900, null)).toBe(460)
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

  it('only an explicit enabled view is live; off, quiet, and malformed payloads are not', () => {
    expect(isCoachEdgeLive(view())).toBe(true)
    expect(isCoachEdgeLive(COACH_EDGE_OFF)).toBe(false)
    expect(isCoachEdgeLive(COACH_EDGE_QUIET)).toBe(false)
    expect(isCoachEdgeQuiet(COACH_EDGE_QUIET)).toBe(true)
    expect(isCoachEdgeQuiet(COACH_EDGE_OFF)).toBe(false)
    expect(isCoachEdgeQuiet(view())).toBe(false)
    for (const bad of [null, undefined, 'yes', 1, {}, { enabled: 'true' }, { quiet: true }]) {
      expect(isCoachEdgeLive(bad)).toBe(false)
      expect(isCoachEdgeQuiet(bad)).toBe(false)
    }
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
  })
})

describe('first open after Accept', () => {
  it('opens for a visible cue after the first reveal, and that reveal ends with the call', () => {
    const live = view()
    expect(coachRevealTrigger(null, live)).toBe(true)
    expect(coachRevealTrigger(live, live)).toBe(false)
    expect(coachRevealTrigger(view({ consentNeeded: true }), view())).toBe(true)
    expect(coachRevealTrigger(live, null)).toBe(false)
    expect(coachEdgeWantsOpen(live, false, true)).toBe(false)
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
