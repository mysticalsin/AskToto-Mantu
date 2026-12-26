import { describe, expect, it } from 'vitest'
import { createHiddenThrottle, isAppHiddenAtRest, screenPreprocessSettings } from './overlay-idle-rest'

const win = (visible: boolean) => ({ isVisible: () => visible })

describe('isAppHiddenAtRest', () => {
  it('returns false when there are no windows', () => {
    expect(
      isAppHiddenAtRest({ windows: [], overlay: null, islandResting: true, layout: 'hide', listening: false })
    ).toBe(false)
  })

  it('returns true when every window is invisible', () => {
    const overlay = win(false)
    expect(
      isAppHiddenAtRest({ windows: [overlay], overlay, islandResting: false, layout: 'bar', listening: false })
    ).toBe(true)
  })

  it('returns true when only the parked hide-layout overlay is visible and no meeting is listening', () => {
    const overlay = win(true)
    const hud = win(false)
    expect(
      isAppHiddenAtRest({ windows: [overlay, hud], overlay, islandResting: true, layout: 'hide', listening: false })
    ).toBe(true)
  })

  it('returns false while listening, revealed, in bar/island layout, or when another window is visible', () => {
    const overlay = win(true)
    const dashboard = win(true)
    expect(
      isAppHiddenAtRest({ windows: [overlay], overlay, islandResting: true, layout: 'hide', listening: true })
    ).toBe(false)
    expect(
      isAppHiddenAtRest({ windows: [overlay], overlay, islandResting: false, layout: 'hide', listening: false })
    ).toBe(false)
    expect(
      isAppHiddenAtRest({ windows: [overlay], overlay, islandResting: true, layout: 'bar', listening: false })
    ).toBe(false)
    expect(
      isAppHiddenAtRest({ windows: [overlay], overlay, islandResting: true, layout: 'island', listening: false })
    ).toBe(false)
    expect(
      isAppHiddenAtRest({
        windows: [overlay, dashboard],
        overlay,
        islandResting: true,
        layout: 'hide',
        listening: false
      })
    ).toBe(false)
  })
})

describe('createHiddenThrottle', () => {
  it('runs every tick while visible and 1 in N ticks while hidden at rest', () => {
    let hidden = false
    const shouldRun = createHiddenThrottle(() => hidden, 5)
    expect([shouldRun(), shouldRun()]).toEqual([true, true])

    hidden = true
    expect([shouldRun(), shouldRun(), shouldRun(), shouldRun(), shouldRun(), shouldRun()]).toEqual([
      false,
      false,
      false,
      false,
      true,
      false
    ])

    hidden = false
    expect(shouldRun()).toBe(true)
    hidden = true
    expect(shouldRun()).toBe(false)
  })
})

describe('screenPreprocessSettings', () => {
  it('projects only backgroundScreenContext and localLlm', () => {
    const read = screenPreprocessSettings(() => ({
      backgroundScreenContext: true,
      localLlm: { enabled: false, modelId: 'qwen' },
      overlayLayout: 'hide',
      profile: { name: 'Private' }
    }))
    expect(read()).toEqual({ backgroundScreenContext: true, localLlm: { enabled: false, modelId: 'qwen' } })
  })
})
