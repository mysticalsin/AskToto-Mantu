import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COACH_EDGE_GRACE_MS,
  COACH_PANEL_HEIGHT,
  COACH_PANEL_MAX_HEIGHT,
  COACH_PEEK_FOLD_MS,
  COACH_MOTION,
  coachCardSize,
  coachMotion,
  coachPanelOpen,
  coachVisibleWhenHidden,
  coachWindowBounds,
  rectsOverlap,
  initialCoachEdge,
  reduceCoachEdge,
  sideNotchPath,
  type CoachEdgeState
} from './coach-edge'

const enabled: CoachEdgeState = { ...initialCoachEdge, enabled: true, phase: 'strip' }

describe('coach edge fold rules', () => {
  it('stays open through 449ms and folds at 450ms', () => {
    const left = reduceCoachEdge(reduceCoachEdge(enabled, { type: 'enter' }), { type: 'leave', at: 1000 })
    expect(reduceCoachEdge(left, { type: 'tick', at: 1000 + COACH_EDGE_GRACE_MS - 1 }).phase).toBe('open')
    expect(reduceCoachEdge(left, { type: 'tick', at: 1000 + COACH_EDGE_GRACE_MS }).phase).toBe('strip')
  })

  it('a peek stays through 5999ms and folds at 6000ms', () => {
    const peek = reduceCoachEdge(enabled, { type: 'peek', at: 0 })
    expect(reduceCoachEdge(peek, { type: 'tick', at: COACH_PEEK_FOLD_MS - 1 }).phase).toBe('peek')
    expect(reduceCoachEdge(peek, { type: 'tick', at: COACH_PEEK_FOLD_MS }).phase).toBe('strip')
  })

  it('pin ignores the grace fold and the peek fold', () => {
    const pinned = reduceCoachEdge(reduceCoachEdge(enabled, { type: 'enter' }), { type: 'pin' })
    const left = reduceCoachEdge(pinned, { type: 'leave', at: 0 })
    expect(reduceCoachEdge(left, { type: 'tick', at: COACH_EDGE_GRACE_MS + 5 }).phase).toBe('pinned')
    const peeked = reduceCoachEdge(pinned, { type: 'peek', at: 0 })
    expect(reduceCoachEdge(peeked, { type: 'tick', at: COACH_PEEK_FOLD_MS + 5 }).phase).toBe('pinned')
  })

  it('a disabled coach ignores hover, and onboarding hides it', () => {
    expect(reduceCoachEdge(initialCoachEdge, { type: 'enter' }).phase).toBe('off')
    expect(reduceCoachEdge(enabled, { type: 'onboarding' }).phase).toBe('off')
    expect(reduceCoachEdge(enabled, { type: 'disable' }).enabled).toBe(false)
  })

  it('holds the pin across a sweep of tick times', () => {
    let state = reduceCoachEdge(reduceCoachEdge(enabled, { type: 'enter' }), { type: 'pin' })
    state = reduceCoachEdge(state, { type: 'leave', at: 10 })
    for (let at = 0; at <= 20000; at += 137) {
      state = reduceCoachEdge(state, { type: 'tick', at })
      expect(state.phase).toBe('pinned')
      expect(coachPanelOpen(state)).toBe(true)
    }
  })

  it('does not mark cases skipped', () => {
    const src = readFileSync(join(__dirname, 'coach-edge.test.ts'), 'utf8')
    expect(src).not.toMatch(/\b(it|test|describe)\.skip\b|\bxit\b|\bxfail\b/)
  })
})

describe('coach window placement', () => {
  it('sits below the top bar on every scale and inset', () => {
    const display = { x: 0, y: 0, width: 1440, height: 1200 }
    for (const scale of [1, 1.25, 1.5, 2]) {
      for (const inset of [0, 25, 39]) {
        const bar = { x: 280, y: inset, width: 880, height: Math.round(86 * scale) }
        const coach = coachWindowBounds(display, 'open', bar.y + bar.height)
        expect(coach.y).toBe(bar.y + bar.height + 12)
        expect(rectsOverlap(coach, bar)).toBe(false)
      }
    }
    expect(rectsOverlap({ x: 0, y: 0, width: 40, height: 40 }, { x: 10, y: 10, width: 40, height: 40 })).toBe(true)
  })

  it('keeps one fixed window on the right edge, taller than the old 300px card', () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const open = coachWindowBounds(display, 'open')
    const strip = coachWindowBounds(display, 'strip')
    expect(strip).toEqual(open)
    expect(open.x + open.width).toBe(display.x + display.width)
    expect(open.height).toBeGreaterThan(300)
    expect(open.height).toBeLessThanOrEqual(COACH_PANEL_MAX_HEIGHT)
    expect(open.height).toBe(COACH_PANEL_HEIGHT)
    expect(coachCardSize('strip').width).toBeLessThan(coachCardSize('open').width)
    expect(coachCardSize('open').height).toBeGreaterThan(coachCardSize('strip').height)
    expect(COACH_MOTION.unfold).toEqual({ response: 0.42, damping: 0.78 })
    expect(COACH_MOTION.contents).toEqual({ response: 0.36, damping: 0.82 })
    expect(COACH_MOTION.reduceMotion).toBe(0.12)
  })

  it('stays on the right edge for a spread of displays, including Hidden', () => {
    expect(coachVisibleWhenHidden()).toBe(true)
    for (const width of [800, 1280, 1440, 1800, 2560]) {
      for (const height of [600, 900, 1200]) {
        const display = { x: 20, y: 10, width, height }
        for (const phase of ['strip', 'open', 'pinned', 'peek', 'off'] as const) {
          const bounds = coachWindowBounds(display, phase)
          expect(bounds.x + bounds.width).toBe(display.x + display.width)
          expect(bounds.height).toBeLessThanOrEqual(COACH_PANEL_MAX_HEIGHT)
          expect(bounds.height).toBeLessThanOrEqual(height - 48)
        }
      }
    }
  })

  it('draws concave shoulders and uses opacity only when motion is reduced', () => {
    const path = sideNotchPath(420, 640)
    expect(path.startsWith('M 420 0')).toBe(true)
    expect(path).toContain('A 39 39')
    expect(coachMotion(true)).toBe('opacity')
    expect(coachMotion(false)).toBe('spring')
  })
})
