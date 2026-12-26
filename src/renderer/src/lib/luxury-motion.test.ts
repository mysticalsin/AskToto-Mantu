import { describe, expect, it } from 'vitest'
import {
  LUXURY_MOTION,
  applyRubberBand,
  createTooltipGroup,
  staggerDelayMs,
  stepSpring,
  withInstantThemeSwitch
} from './luxury-motion'

describe('luxury-motion primitives', () => {
  it('stepSpring settles smoothly toward target with weighted physics', () => {
    let cur = { value: 100, velocity: 450 }
    let settled = false
    for (let i = 0; i < 180; i++) {
      const res = stepSpring(cur, 0, 1 / 60)
      cur = res.state
      if (res.settled) {
        settled = true
        break
      }
    }
    expect(settled).toBe(true)
    expect(cur.value).toBe(0)
    expect(cur.velocity).toBe(0)
  })

  it('applyRubberBand applies progressive resistance symmetrically past edges', () => {
    expect(applyRubberBand(0)).toBe(0)
    const small = applyRubberBand(20, 180)
    const large = applyRubberBand(400, 180)
    expect(small).toBeGreaterThan(0)
    expect(small).toBeLessThan(20)
    expect(large).toBeGreaterThan(small)
    expect(large).toBeLessThan(180)
    expect(applyRubberBand(-80, 180)).toBeCloseTo(-applyRubberBand(80, 180), 6)
  })

  it('createTooltipGroup delays first tooltip (240ms) then opens subsequent tooltips instantly while warm', () => {
    let clock = 1000
    const group = createTooltipGroup(240, 420, () => clock)
    expect(group.enter()).toBe(240)
    group.opened()
    expect(group.enter()).toBe(0)
    group.leave()
    clock += 200
    expect(group.enter()).toBe(0)
    clock += 500
    expect(group.enter()).toBe(240)
  })

  it('staggerDelayMs uses non-uniform human increments', () => {
    const diffs = [
      staggerDelayMs(1) - staggerDelayMs(0),
      staggerDelayMs(2) - staggerDelayMs(1),
      staggerDelayMs(3) - staggerDelayMs(2)
    ]
    expect(diffs[0]).toBeGreaterThanOrEqual(20)
    expect(diffs[0]).toBeLessThanOrEqual(40)
    expect(diffs[1]).not.toBe(diffs[0])
    expect(LUXURY_MOTION.enterMs).toBeGreaterThanOrEqual(280)
    expect(LUXURY_MOTION.enterMs).toBeLessThanOrEqual(340)
  })

  it('withInstantThemeSwitch toggles theme-switching class around mode changes', () => {
    const classes = new Set<string>()
    const fakeDoc = {
      documentElement: {
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c)
        }
      }
    } as unknown as Document
    let activeDuringApply = false
    withInstantThemeSwitch(() => {
      activeDuringApply = classes.has('theme-switching')
    }, fakeDoc)
    expect(activeDuringApply).toBe(true)
    expect(classes.has('theme-switching')).toBe(false)
  })
})
