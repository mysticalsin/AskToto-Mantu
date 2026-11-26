import { describe, expect, it } from 'vitest'
import {
  overlayActivateOpensSettings,
  overlayAllowsMinimize,
  overlayRestsHidden,
  overlayShowsSettingsSheet,
  overlayUsesHover,
  type OverlayLayout
} from '@shared/overlay-chrome'
import { shouldParkHoverRestAfterLeavingSurface } from '../../island/geometry'
import {
  initialOverlayChrome,
  transitionOverlayChrome,
  type OverlayChrome,
  type OverlayChromeEvent
} from './overlay-state'

/**
 * Hide, island, bar, Keep open, settings and minimise, as transitions on the chrome record.
 * The results match the gates that used to be separate flags.
 */
const layouts: OverlayLayout[] = ['hide', 'island', 'bar']
const clear: OverlayChrome = initialOverlayChrome()
const busy: OverlayChrome = {
  minimized: true,
  islandResting: true,
  pinned: true,
  settingsSurfaceOpen: true,
  parkLatched: true
}

function step(event: OverlayChromeEvent, from: OverlayChrome = clear): OverlayChrome {
  return transitionOverlayChrome(from, event)
}

describe('hide, island and bar', () => {
  it('hide and island rest on hover; bar stays up', () => {
    expect(layouts.filter(overlayUsesHover)).toEqual(['hide', 'island'])
    expect(layouts.filter(overlayRestsHidden)).toEqual(['hide'])
  })

  it('a fresh window rests only when the layout hovers', () => {
    expect(step({ type: 'set-resting', islandResting: overlayUsesHover('hide') }).islandResting).toBe(true)
    expect(step({ type: 'set-resting', islandResting: overlayUsesHover('island') }).islandResting).toBe(true)
    expect(step({ type: 'set-resting', islandResting: overlayUsesHover('bar') }).islandResting).toBe(false)
  })
})

describe('minimise and restore', () => {
  it('is bar only; hide and island ignore the pill', () => {
    expect(layouts.filter(overlayAllowsMinimize)).toEqual(['bar'])
  })

  it('minimize drops rest and raises the pill; expand and renderer loss clear only the pill', () => {
    const pill = step({ type: 'minimize' }, step({ type: 'begin-park' }))
    expect(pill).toEqual({ ...clear, minimized: true })
    expect(step({ type: 'expand-pill' }, pill)).toEqual(clear)
    expect(step({ type: 'renderer-gone' }, busy).minimized).toBe(false)
    expect(step({ type: 'clear-minimized' }, busy)).toEqual({ ...busy, minimized: false })
  })

  it('restore-session writes the three saved flags and leaves the pin and latch', () => {
    expect(
      step({ type: 'restore-session', minimized: false, islandResting: false, settingsSurfaceOpen: false }, busy)
    ).toEqual({ ...busy, minimized: false, islandResting: false, settingsSurfaceOpen: false })
  })

  it('leaving the pill or Settings parks hide and island when the pointer is outside', () => {
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'hide', pointerInIslandOrBar: false })).toBe(true)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'island', pointerInIslandOrBar: false })).toBe(true)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'bar', pointerInIslandOrBar: false })).toBe(false)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'hide', pointerInIslandOrBar: true })).toBe(false)
  })
})

describe('Keep open', () => {
  it('a pin survives park and reveal, and drop-pin clears only the pin', () => {
    const pinned = step({ type: 'set-pin', pinned: true })
    expect(step({ type: 'begin-park' }, pinned)).toEqual({ ...clear, pinned: true, islandResting: true })
    expect(step({ type: 'reveal' }, { ...pinned, islandResting: true, parkLatched: true }).pinned).toBe(true)
    expect(step({ type: 'drop-pin' }, pinned)).toEqual(clear)
  })
})

describe('settings surface', () => {
  it('the sheet is settings and not the circle pill', () => {
    expect(overlayShowsSettingsSheet('settings', false)).toBe(true)
    expect(overlayShowsSettingsSheet('settings', true)).toBe(false)
    expect(overlayShowsSettingsSheet('answer', false)).toBe(false)
  })

  it('activate opens Settings only for bar', () => {
    expect(layouts.filter((layout) => overlayActivateOpensSettings(layout))).toEqual(['bar'])
  })

  it('opening Settings clears rest and the pill; History stays open; hover leave rests', () => {
    const open = step({ type: 'open-settings' }, busy)
    expect(open).toEqual({ ...busy, settingsSurfaceOpen: true, islandResting: false, minimized: false })
    expect(step({ type: 'surface-open' }, { ...open, islandResting: true }).islandResting).toBe(false)
    expect(step({ type: 'leave-settings', hover: true }, open)).toEqual({
      ...busy,
      settingsSurfaceOpen: false,
      islandResting: true,
      minimized: false
    })
    expect(step({ type: 'leave-settings', hover: false }, open).islandResting).toBe(false)
  })
})

describe('park, reveal and focus', () => {
  it('an explicit Hide latches only the value it is given', () => {
    expect(step({ type: 'latch-park', latched: true }).parkLatched).toBe(true)
    expect(step({ type: 'latch-park', latched: false }, busy).parkLatched).toBe(false)
    expect(step({ type: 'begin-park' }).parkLatched).toBe(false)
  })

  it('a layout change parks without a latch, and a reveal or focus clears rest and the latch', () => {
    const latched = step({ type: 'latch-park', latched: true }, step({ type: 'begin-park' }))
    expect(step({ type: 'layout-park' }, latched)).toEqual({ ...clear, islandResting: true })
    expect(step({ type: 'reveal' }, latched)).toEqual(clear)
    expect(step({ type: 'clear-latch' }, latched)).toEqual({ ...latched, parkLatched: false })
    expect(step({ type: 'placement-moved' }, latched).parkLatched).toBe(false)
  })

  it('exclusive onboarding clears minimised, rest and Settings', () => {
    expect(step({ type: 'exclusive-onboarding' }, busy)).toEqual({
      ...busy,
      minimized: false,
      islandResting: false,
      settingsSurfaceOpen: false
    })
  })

  it('does not mutate the record it was given, and an unknown event changes nothing', () => {
    const from = { ...busy }
    expect(step({ type: 'minimize' }, from).minimized).toBe(true)
    expect(from).toEqual(busy)
    expect(step({ type: 'nope' } as never, busy)).toEqual(busy)
    expect(transitionOverlayChrome(null as never, { type: 'clear-minimized' })).toEqual(clear)
  })
})
