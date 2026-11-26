import { describe, expect, it } from 'vitest'
import { RIGHT_EDGE_HANDLE, anchorY, legacyDrawerRect, restRect } from './right-edge-geometry'
import {
  COACH_EDGE_ACTIONS,
  COACH_EDGE_OFF,
  COACH_FIRST_OPEN_MS,
  COACH_HOVER_GRACE_MS,
  coachActionNotice,
  coachRevealTrigger,
  coachEdgeRect,
  coachEdgeWantsOpen,
  initialCoachHover,
  isCoachEdgeAction,
  isCoachEdgeLive,
  reduceCoachHover,
  type CoachEdgeView
} from './coach-edge'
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
  it('places a hoverable handle on the display edge and opens the drawer from that edge', () => {
    const shut = coachEdgeRect(WORK, false)
    const open = coachEdgeRect(WORK, true)
    const anchor = anchorY(WORK)
    const drawer = legacyDrawerRect(WORK, anchor)
    expect(shut).toEqual(restRect('handle', WORK, anchor))
    expect(shut.width).toBe(RIGHT_EDGE_HANDLE.width)
    expect(shut.x + shut.width).toBe(WORK.x + WORK.width)
    expect(open).toEqual({ ...drawer, x: WORK.x + WORK.width - drawer.width })
    expect(open.x + open.width).toBe(WORK.x + WORK.width)
  })

  it('keeps the panel open across the resize that follows a hover, then shuts when the pointer is gone', () => {
    const entered = reduceCoachHover(initialCoachHover(), { type: 'enter' })
    expect(entered.open).toBe(true)
    const left = reduceCoachHover(entered, { type: 'leave' })
    expect(left).toMatchObject({ open: true, grace: true })
    expect(reduceCoachHover(left, { type: 'grace-elapsed' }).open).toBe(false)
    expect(reduceCoachHover({ ...left, hovering: true }, { type: 'grace-elapsed' }).open).toBe(true)
    expect(COACH_HOVER_GRACE_MS).toBeGreaterThanOrEqual(300)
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
  })
})

describe('first open after Accept', () => {
  it('reveals once when the coach first goes live, and again when consent is accepted', () => {
    expect(coachRevealTrigger(null, view())).toBe(true)
    expect(coachRevealTrigger(view(), view())).toBe(false)
    expect(coachRevealTrigger(view({ consentNeeded: true }), view({ consentNeeded: false }))).toBe(true)
    expect(coachRevealTrigger(view(), null)).toBe(false)
    expect(coachRevealTrigger(null, null)).toBe(false)
    expect(COACH_FIRST_OPEN_MS).toBeGreaterThanOrEqual(3000)
  })
  it('a reveal opens the window without a hover, and only while the coach is on', () => {
    expect(coachEdgeWantsOpen(view({ listening: false }), false, true)).toBe(true)
    expect(coachEdgeWantsOpen(view({ listening: false }), false, false)).toBe(false)
    expect(coachEdgeWantsOpen(null, false, true)).toBe(false)
  })
})
