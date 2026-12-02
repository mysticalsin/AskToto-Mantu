import { describe, expect, it } from 'vitest'
import { DEMO_FOOTER_ACTIONS, DEMO_PART_COUNT, demoFooterActions, demoPartIndex } from './onboarding-demo-footer'

describe('demo footer contract', () => {
  it('names exactly three scenario controls', () => {
    expect(DEMO_FOOTER_ACTIONS.map((action) => action.label)).toEqual(['Previous', 'Replay the step', 'Next'])
    expect(DEMO_FOOTER_ACTIONS.map((action) => action.id)).toEqual(['previous', 'replay', 'next'])
    expect(DEMO_PART_COUNT).toBe(4)
  })

  it('returns that same set for every part, including out-of-range indexes', () => {
    const labels = ['Previous', 'Replay the step', 'Next']
    const ids = ['previous', 'replay', 'next']
    for (const part of [-1, 0, 1, 2, 3, 4, 99, Number.NaN, Number.POSITIVE_INFINITY]) {
      const actions = demoFooterActions(part)
      expect(actions).toHaveLength(3)
      expect(actions.map((action) => action.label)).toEqual(labels)
      expect(actions.map((action) => action.id)).toEqual(ids)
    }
  })

  it('does not offer a fourth bottom option', () => {
    for (let part = 0; part < DEMO_PART_COUNT; part++) {
      const actions = demoFooterActions(part)
      expect(actions.map((action) => action.id)).toEqual(['previous', 'replay', 'next'])
      expect(actions.map((action) => action.label).join('\n')).not.toMatch(/pause|set me up|coaching/i)
    }
  })

  it('disables Previous only on the first part when nothing is behind the demo', () => {
    expect(demoFooterActions(0).find((action) => action.id === 'previous')?.disabled).toBe(true)
    for (const part of [1, 2, 3]) {
      expect(demoFooterActions(part).every((action) => action.disabled === false)).toBe(true)
    }
    expect(demoPartIndex(-4)).toBe(0)
    expect(demoPartIndex(3.9)).toBe(3)
    expect(demoPartIndex(Number.NaN)).toBe(0)
    expect(demoPartIndex(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('enables Previous on the first part when a real scene is behind the demo', () => {
    const first = demoFooterActions(0, true).find((action) => action.id === 'previous')
    expect(first?.disabled).toBe(false)
    expect(demoFooterActions(0, false).find((action) => action.id === 'previous')?.disabled).toBe(true)
    for (const part of [1, 2, 3]) {
      expect(demoFooterActions(part, false).find((action) => action.id === 'previous')?.disabled).toBe(false)
      expect(demoFooterActions(part, true).find((action) => action.id === 'previous')?.disabled).toBe(false)
    }
  })
})
