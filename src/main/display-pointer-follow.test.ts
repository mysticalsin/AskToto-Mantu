import { describe, expect, it } from 'vitest'
import {
  POINTER_DISPLAY_DWELL_MS,
  createPointerDisplayFollower,
  shouldWatchForPointerDisplayFollow
} from './display-pointer-follow'
import { BUILT_IN, FOLD } from './display-target-fake-screen.test'

describe('createPointerDisplayFollower', () => {
  const base = {
    pinnedDisplay: null,
    displayCount: 2,
    windowDisplay: BUILT_IN,
    cursorDisplay: FOLD,
    layout: 'island' as const,
    islandResting: true,
    windowVisible: true,
    settingsSurfaceOpen: false,
    windowMinimized: false
  }

  it('moves to the pointer display after the dwell threshold in "Where my pointer is" mode', () => {
    const follower = createPointerDisplayFollower()
    expect(follower.step({ ...base, now: 1000 })).toBeNull()
    expect(follower.step({ ...base, now: 1000 + POINTER_DISPLAY_DWELL_MS - 1 })).toBeNull()
    expect(follower.step({ ...base, now: 1000 + POINTER_DISPLAY_DWELL_MS })).toBe(FOLD)
  })

  it('follows the pointer in always-visible bar mode too', () => {
    const follower = createPointerDisplayFollower(200)
    expect(follower.step({ ...base, layout: 'bar', islandResting: false, now: 100 })).toBeNull()
    expect(follower.step({ ...base, layout: 'bar', islandResting: false, now: 300 })).toBe(FOLD)
  })

  it('never moves when a specific display is pinned, Settings is open, or a hover answer is revealed', () => {
    const follower = createPointerDisplayFollower(0)
    expect(follower.step({ ...base, pinnedDisplay: BUILT_IN, now: 100 })).toBeNull()
    expect(follower.step({ ...base, settingsSurfaceOpen: true, now: 200 })).toBeNull()
    expect(follower.step({ ...base, islandResting: false, windowVisible: true, now: 300 })).toBeNull()
  })

  it('resets dwell if the pointer returns to the window display before threshold', () => {
    const follower = createPointerDisplayFollower(250)
    expect(follower.step({ ...base, now: 100 })).toBeNull()
    expect(follower.step({ ...base, cursorDisplay: BUILT_IN, now: 200 })).toBeNull()
    expect(follower.step({ ...base, now: 300 })).toBeNull()
    expect(follower.step({ ...base, now: 549 })).toBeNull()
    expect(follower.step({ ...base, now: 550 })).toBe(FOLD)
  })
})

describe('shouldWatchForPointerDisplayFollow', () => {
  it('only arms extra watching on macOS/Windows when multi-monitor and unpinned', () => {
    expect(
      shouldWatchForPointerDisplayFollow({ platform: 'darwin', onboardingDone: true, pinnedDisplay: null, displayCount: 2 })
    ).toBe(true)
    expect(
      shouldWatchForPointerDisplayFollow({ platform: 'win32', onboardingDone: true, pinnedDisplay: null, displayCount: 2 })
    ).toBe(true)
    expect(
      shouldWatchForPointerDisplayFollow({ platform: 'darwin', onboardingDone: true, pinnedDisplay: null, displayCount: 1 })
    ).toBe(false)
    expect(
      shouldWatchForPointerDisplayFollow({ platform: 'darwin', onboardingDone: true, pinnedDisplay: FOLD, displayCount: 2 })
    ).toBe(false)
  })
})
