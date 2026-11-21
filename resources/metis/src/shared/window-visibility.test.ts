import { describe, expect, it } from 'vitest'
import {
  QUIT_BUDGET_MS,
  STAY_VISIBLE_CLICKS,
  VISIBILITY_DEADLINE_MS,
  claimLandedInTime,
  classifyTestFailure,
  collapseMayProceed,
  initialLifecycle,
  isUserVisible,
  overlapArea,
  placeOnActiveDisplay,
  quitFinishedOnTime,
  reduceLifecycle,
  uiSoundsAllowed,
  visibilityProbe,
  type Observation,
  type Rect
} from './window-visibility'

/**
 * Verifier-owned property tests for the overlay window lifecycle.
 * A timeout is an infrastructure error after one retry (INFRASTRUCTURE_TIMEOUT_RETRIES).
 * This suite runs every case. A skipped case is a failed gate.
 */
export const INFRASTRUCTURE_TIMEOUT_RETRIES = 1

const display: Rect = { x: 0, y: 0, width: 1800, height: 1169 }

function observation(over: Partial<Observation> = {}): Observation {
  return {
    hasWindow: true,
    isVisible: true,
    opacity: 1,
    bounds: { x: 0, y: 0, width: 1800, height: 1169 },
    activeDisplay: display,
    onCurrentSpace: true,
    contentProtected: true,
    intentionalHairline: false,
    ...over
  }
}

describe('window lifecycle', { retry: INFRASTRUCTURE_TIMEOUT_RETRIES, timeout: 5_000 }, () => {
  it('treats a timeout as an infrastructure error only after one retry', () => {
    expect(classifyTestFailure(new Error('Test timed out in 5000ms'), 0)).toBe('retry')
    expect(classifyTestFailure(new Error('hook timed out'), 1)).toBe('infrastructure-timeout')
    expect(classifyTestFailure(new Error('expected true to be false'), 1)).toBe('assertion')
  })

  it('keeps sounds silent unless the user can see the window and interface sounds are on', () => {
    const flags = [false, true]
    for (const userVisible of flags) {
      for (const uiSounds of flags) {
        expect(uiSoundsAllowed(userVisible, uiSounds)).toBe(userVisible && uiSounds)
      }
    }
  })

  it('decides user visibility from the space, opacity, and bounds, never from content protection', () => {
    const visibles = [false, true]
    const opacities = [0, 0.001, 1]
    const spaces = [false, true]
    const protections = [false, true]
    const boundsList: Rect[] = [
      { x: 0, y: 0, width: 8, height: 2 },
      { x: 0, y: 0, width: 51, height: 51 },
      { x: 0, y: 0, width: 1800, height: 1169 },
      { x: 5000, y: 5000, width: 880, height: 551 }
    ]
    for (const isVisible of visibles) {
      for (const opacity of opacities) {
        for (const onCurrentSpace of spaces) {
          for (const contentProtected of protections) {
            for (const bounds of boundsList) {
              const hairline = bounds.width <= 8 && bounds.height <= 2
              const base = observation({
                isVisible,
                opacity,
                onCurrentSpace,
                contentProtected,
                bounds,
                intentionalHairline: hairline
              })
              const flipped = { ...base, contentProtected: !contentProtected }
              expect(isUserVisible(flipped)).toBe(isUserVisible(base))
              const expected =
                isVisible && opacity > 0 && onCurrentSpace && !hairline && overlapArea(bounds, display) > 0
              expect(isUserVisible(base)).toBe(expected)
            }
          }
        }
      }
    }
  })

  it('accepts a claim that lands at the 2 s boundary and rejects one millisecond later', () => {
    expect(VISIBILITY_DEADLINE_MS).toBe(2_000)
    expect(claimLandedInTime(0, 0)).toBe(true)
    expect(claimLandedInTime(0, 2_000)).toBe(true)
    expect(claimLandedInTime(0, 2_001)).toBe(false)
    expect(claimLandedInTime(10, 9)).toBe(false)
  })

  it('puts an off-space fullscreen window on the active display within one claim', () => {
    const offSpace = observation({ onCurrentSpace: false, contentProtected: true })
    const result = reduceLifecycle(initialLifecycle, { type: 'boot', at: 0, observation: offSpace })
    expect(result.commands.some((command) => command.type === 'pin-all-spaces')).toBe(true)
    expect(result.commands.some((command) => command.type === 'keep-content-protection')).toBe(true)
    expect(result.commands).toContainEqual({ type: 'publish', userVisible: true })
    expect(result.state.phase).toBe('user-visible')
    expect(result.state.pinned).toBe(true)
    expect(claimLandedInTime(result.state.claimAt ?? -1, 0)).toBe(true)

    const confirmed = reduceLifecycle(result.state, {
      type: 'observe',
      at: VISIBILITY_DEADLINE_MS,
      observation: observation({ onCurrentSpace: true })
    })
    expect(confirmed.state.phase).toBe('user-visible')
    expect(claimLandedInTime(0, VISIBILITY_DEADLINE_MS)).toBe(true)

    const late = reduceLifecycle(initialLifecycle, {
      type: 'observe',
      at: VISIBILITY_DEADLINE_MS + 1,
      observation: offSpace
    })
    expect(late.state.phase).not.toBe('user-visible')
  })

  it('stays user-visible through 5 clicks after boot and after re-activation', () => {
    let state = reduceLifecycle(initialLifecycle, {
      type: 'boot',
      at: 0,
      observation: observation({ onCurrentSpace: false })
    }).state
    for (let click = 1; click <= STAY_VISIBLE_CLICKS; click += 1) {
      const next = reduceLifecycle(state, { type: 'click', at: click })
      expect(next.commands.some((command) => command.type === 'hide')).toBe(false)
      expect(next.state.phase).toBe('user-visible')
      expect(next.state.clicksWhileVisible).toBe(click)
      state = next.state
    }
    const again = reduceLifecycle(state, {
      type: 'activate',
      at: 50,
      observation: observation({ onCurrentSpace: false })
    })
    expect(again.state.phase).toBe('user-visible')
    expect(again.commands.some((command) => command.type === 'pin-all-spaces')).toBe(true)
    let stayed = again.state
    for (let click = 1; click <= STAY_VISIBLE_CLICKS; click += 1) {
      const next = reduceLifecycle(stayed, { type: 'click', at: 50 + click })
      expect(next.state.phase).toBe('user-visible')
      stayed = next.state
    }
  })

  it('does not play the hidden hairline as a visible window and does not move it', () => {
    const hairline = observation({
      opacity: 0,
      bounds: { x: 896, y: 0, width: 8, height: 2 },
      onCurrentSpace: false,
      intentionalHairline: true
    })
    expect(isUserVisible(hairline)).toBe(false)
    expect(placeOnActiveDisplay(hairline.bounds, display, true)).toBeNull()
    const result = reduceLifecycle(initialLifecycle, { type: 'boot', at: 0, observation: hairline })
    expect(result.state.phase).toBe('intentionally-hidden')
    expect(result.commands).toContainEqual({ type: 'publish', userVisible: false })
    expect(result.commands.some((command) => command.type === 'place')).toBe(false)
    expect(uiSoundsAllowed(false, true)).toBe(false)
  })

  it('moves a window that misses the active display onto that display', () => {
    const elsewhere: Rect = { x: 4000, y: 200, width: 880, height: 551 }
    expect(overlapArea(elsewhere, display)).toBe(0)
    const placed = placeOnActiveDisplay(elsewhere, display, false)
    expect(placed).not.toBeNull()
    expect(overlapArea(placed as Rect, display)).toBeGreaterThan(0)
    const edge: Rect = { x: display.width, y: 0, width: 10, height: 10 }
    expect(overlapArea(edge, display)).toBe(0)
    const onePixel: Rect = { x: display.width - 1, y: 0, width: 10, height: 10 }
    expect(overlapArea(onePixel, display)).toBeGreaterThan(0)
  })

  it('keeps Settings open when the bar collapses on its own', () => {
    expect(collapseMayProceed(true, 'automatic')).toBe(false)
    expect(collapseMayProceed(true, 'user')).toBe(true)
    expect(collapseMayProceed(false, 'automatic')).toBe(true)
    const open = reduceLifecycle(initialLifecycle, { type: 'settings', open: true }).state
    const automatic = reduceLifecycle(open, { type: 'bar-collapse', cause: 'automatic' })
    expect(automatic.state.settingsOpen).toBe(true)
    expect(automatic.commands).toContainEqual({ type: 'keep-settings' })
    expect(automatic.commands.some((command) => command.type === 'close-settings')).toBe(false)
    const explicit = reduceLifecycle(open, { type: 'bar-collapse', cause: 'user' })
    expect(explicit.state.settingsOpen).toBe(false)
    expect(explicit.commands).toContainEqual({ type: 'close-settings' })
  })

  it('forces quit at the 3 s budget and not one millisecond earlier', () => {
    expect(QUIT_BUDGET_MS).toBe(3_000)
    expect(quitFinishedOnTime(0, 3_000)).toBe(true)
    expect(quitFinishedOnTime(0, 3_001)).toBe(false)
    const quitting = reduceLifecycle(initialLifecycle, { type: 'quit', at: 0 }).state
    expect(quitting.phase).toBe('quitting')
    const early = reduceLifecycle(quitting, { type: 'tick', at: QUIT_BUDGET_MS - 1 })
    expect(early.commands.some((command) => command.type === 'force-quit')).toBe(false)
    const due = reduceLifecycle(quitting, { type: 'tick', at: QUIT_BUDGET_MS })
    expect(due.commands).toContainEqual({ type: 'force-quit' })
    const finished = reduceLifecycle(quitting, { type: 'quit-finished', at: QUIT_BUDGET_MS })
    expect(finished.commands.some((command) => command.type === 'force-quit')).toBe(false)
    const overdue = reduceLifecycle(quitting, { type: 'quit-finished', at: QUIT_BUDGET_MS + 1 })
    expect(overdue.commands).toContainEqual({ type: 'force-quit' })
  })

  it('publishes a visibility probe a harness can read while content protection blanks screenshots', () => {
    const probe = visibilityProbe(observation({ contentProtected: true, onCurrentSpace: true }), true)
    expect(probe.userVisible).toBe(true)
    expect(probe.contentProtected).toBe(true)
    expect(probe.screenshotReliable).toBe(false)
    expect(probe.pinnedToAllSpaces).toBe(true)
    expect(probe.bounds).toEqual({ x: 0, y: 0, width: 1800, height: 1169 })
    const unprotected = visibilityProbe(observation({ contentProtected: false }), true)
    expect(unprotected.screenshotReliable).toBe(true)
  })
})
