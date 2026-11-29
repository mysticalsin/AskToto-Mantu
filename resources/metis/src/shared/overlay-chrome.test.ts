import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OVERLAY_LAYOUT,
  OVERLAY_LAYOUT_COPY,
  OVERLAY_LAYOUTS,
  autoHideOverlayForLayout,
  migrateOverlayLayout,
  overlayAllowsMinimize,
  overlayShowsBarOrb,
  overlayDocksBarCircle,
  shouldForceParkOnBecameIdle,
  shouldRevealParkedOnLeftIdle,
  overlayRestsHidden,
  overlayUsesHover,
  overlayUsesSafeTop,
  overlayHoverIdle,
  overlayHoverForced,
  keepAnswersOpenDesc,
  keepOnTopDesc,
  overlayLayoutCopy,
  overlaySurfaceSettingsChanged,
  overlayAllowsHugWidth,
  overlayHugNextWidth,
  overlayHugWidthFloor,
  WINDOW_RESIZE_HUG_FLOOR_PX,
  isShowMetisHugStub,
  isIncompleteAskReveal,
  overlayRevealedContentHeight,
  ASK_REVEAL_MIN_HEIGHT_PX,
  BAR_IDLE_HEIGHT_PX,
  isSettingsTallHeight,
  rememberBarContentHeight,
  isBarIdleGhostPanel,
  overlayShowsSettingsSheet,
  overlayActivateOpensSettings,
  askRevealHeight,
  isSettingsSlabInsteadOfAsk,
  isShowMetisOnlyStub,
  isFullAskReveal,
  parseOverlayLayout
} from './overlay-chrome'
import { OVERLAY_REST_BACKGROUND, SETTINGS_SURFACE_BACKGROUND } from './settings-bounds'

describe('overlay chrome modes', () => {
  it('keeps the persisted layout vocabulary placement-independent', () => {
    expect(OVERLAY_LAYOUTS).toEqual(['hide', 'island', 'bar'])
  })

  it('default is hide (fresh install, no reinstall required to change later)', () => {
    expect(DEFAULT_OVERLAY_LAYOUT).toBe('hide')
    expect(OVERLAY_LAYOUTS).toEqual(['hide', 'island', 'bar'])
    expect(parseOverlayLayout(undefined)).toBe('hide')
    expect(parseOverlayLayout('nope')).toBe('hide')
    expect(overlayRestsHidden('hide')).toBe(true)
    expect(overlayRestsHidden('island')).toBe(false)
    expect(overlayUsesHover('hide')).toBe(true)
    expect(overlayUsesHover('island')).toBe(true)
    expect(overlayUsesHover('bar')).toBe(false)
    expect(autoHideOverlayForLayout('bar')).toBe(false)
    expect(overlayAllowsMinimize('bar')).toBe(true)
    expect(overlayAllowsMinimize('hide')).toBe(false)
    expect(overlayAllowsMinimize('island')).toBe(false)
    expect(overlayShowsBarOrb('hide', false)).toBe(false)
    expect(overlayShowsBarOrb('hide', true)).toBe(false)
    expect(overlayShowsBarOrb('island', false)).toBe(false)
    expect(overlayShowsBarOrb('island', true)).toBe(false)
    expect(overlayShowsBarOrb('bar', false)).toBe(false)
    expect(overlayShowsBarOrb('bar', true)).toBe(true)
    expect(overlayDocksBarCircle('bar')).toBe(true)
    expect(overlayDocksBarCircle('hide')).toBe(false)
    expect(overlayDocksBarCircle('island')).toBe(false)
  })

  it('closing Settings onto Hide/Island force-parks; Bar does not', () => {
    expect(shouldForceParkOnBecameIdle({ becameIdle: true, usesHover: true })).toBe(true)
    expect(shouldForceParkOnBecameIdle({ becameIdle: true, usesHover: false })).toBe(false)
    expect(shouldForceParkOnBecameIdle({ becameIdle: false, usesHover: true })).toBe(false)
  })

  it('a full surface opened while Hide/Island sat parked reveals the window (History must not stay 8x2)', () => {
    expect(shouldRevealParkedOnLeftIdle({ wasIdle: true, usesHover: true, surfaceRevealed: false })).toBe(true)
    // Already revealed by the pointer: nothing to reveal, no bounds churn under the user's click.
    expect(shouldRevealParkedOnLeftIdle({ wasIdle: true, usesHover: true, surfaceRevealed: true })).toBe(false)
    // Bar never parks; a surface that was never idle did not come from a parked rest.
    expect(shouldRevealParkedOnLeftIdle({ wasIdle: true, usesHover: false, surfaceRevealed: false })).toBe(false)
    expect(shouldRevealParkedOnLeftIdle({ wasIdle: false, usesHover: true, surfaceRevealed: false })).toBe(false)
  })

  it('Settings can switch to island and bar without a reinstall (migrate keeps a saved layout)', () => {
    expect(migrateOverlayLayout({ overlayLayout: 'island' })).toBe('island')
    expect(migrateOverlayLayout({ overlayLayout: 'bar' })).toBe('bar')
    expect(migrateOverlayLayout({ overlayLayout: 'hide' })).toBe('hide')
  })

  it('legacy autoHideOverlay maps to island or bar; an empty profile stays on the hide default', () => {
    expect(migrateOverlayLayout({})).toBeUndefined()
    expect(migrateOverlayLayout({ autoHideOverlay: true })).toBe('island')
    expect(migrateOverlayLayout({ autoHideOverlay: false })).toBe('bar')
  })

  it('hide and island use the safe top; bar does not', () => {
    expect(overlayUsesSafeTop('hide')).toBe(true)
    expect(overlayUsesSafeTop('island')).toBe(true)
    expect(overlayUsesSafeTop('bar')).toBe(false)
  })

  it('Hide stays hover-idle with a standing answer or listening chrome', () => {
    const base = {
      usesHover: true,
      minimized: false,
      onboardingDone: true,
      view: 'answer',
      capturing: false
    }
    expect(overlayHoverIdle(base)).toBe(true)
    expect(overlayHoverIdle({ ...base, minimized: true })).toBe(true)
    expect(overlayHoverIdle({ ...base, view: 'settings' })).toBe(false)
    expect(overlayHoverIdle({ ...base, capturing: true })).toBe(false)
    expect(overlayHoverIdle({ ...base, usesHover: false })).toBe(false)
    expect(overlayHoverForced({ updateReady: false, toast: false, typedInput: false })).toBe(false)
    expect(overlayHoverForced({ updateReady: false, toast: false, typedInput: true })).toBe(true)
    expect(overlayHoverForced({ updateReady: true, toast: false, typedInput: false })).toBe(true)
    expect(isShowMetisHugStub({ width: 120, height: 44 })).toBe(true)
    expect(isShowMetisHugStub({ width: 880, height: 84 })).toBe(false)
    expect(isIncompleteAskReveal({ width: 120, height: 44 })).toBe(true)
    expect(isIncompleteAskReveal({ width: 880, height: 44 })).toBe(true)
    expect(isIncompleteAskReveal({ width: 880, height: 2 })).toBe(true)
    expect(isIncompleteAskReveal({ width: 880, height: 84 })).toBe(false)
    expect(isIncompleteAskReveal({ width: 8, height: 2 })).toBe(false)
    expect(ASK_REVEAL_MIN_HEIGHT_PX).toBe(120)
    expect(
      overlayRevealedContentHeight({
        islandResting: false,
        minimized: false,
        settingsOpen: false,
        reportedHeight: 20
      })
    ).toBe(120)
    expect(
      overlayRevealedContentHeight({
        islandResting: true,
        minimized: false,
        settingsOpen: false,
        reportedHeight: 2
      })
    ).toBe(2)
    expect(
      overlayRevealedContentHeight({
        islandResting: false,
        minimized: false,
        settingsOpen: false,
        reportedHeight: 84,
        usesHover: false
      })
    ).toBe(84)
    expect(BAR_IDLE_HEIGHT_PX).toBe(84)
    expect(isSettingsTallHeight(800)).toBe(true)
    expect(isSettingsTallHeight(84)).toBe(false)
    expect(rememberBarContentHeight(800)).toBe(84)
    expect(rememberBarContentHeight(400)).toBe(400)
    expect(rememberBarContentHeight(84)).toBe(84)
    expect(
      isBarIdleGhostPanel({
        layout: 'bar',
        settingsSurfaceOpen: false,
        width: 880,
        height: 800
      })
    ).toBe(true)
    expect(
      isBarIdleGhostPanel({
        layout: 'bar',
        settingsSurfaceOpen: false,
        width: 880,
        height: 84,
        background: SETTINGS_SURFACE_BACKGROUND
      })
    ).toBe(true)
    expect(
      isBarIdleGhostPanel({
        layout: 'bar',
        settingsSurfaceOpen: true,
        width: 880,
        height: 800
      })
    ).toBe(false)
    expect(
      isBarIdleGhostPanel({
        layout: 'bar',
        settingsSurfaceOpen: false,
        width: 880,
        height: 84
      })
    ).toBe(false)
    expect(
      isBarIdleGhostPanel({
        layout: 'hide',
        settingsSurfaceOpen: false,
        width: 880,
        height: 800
      })
    ).toBe(false)
    expect(
      isBarIdleGhostPanel({
        layout: 'bar',
        settingsSurfaceOpen: false,
        width: 41,
        height: 800,
        minimized: true
      })
    ).toBe(true)
    expect(overlayShowsSettingsSheet('settings', false)).toBe(true)
    expect(overlayShowsSettingsSheet('settings', true)).toBe(false)
    expect(overlayShowsSettingsSheet('answer', false)).toBe(false)
    expect(overlayActivateOpensSettings('hide')).toBe(false)
    expect(overlayActivateOpensSettings('island')).toBe(false)
    expect(overlayActivateOpensSettings('bar')).toBe(true)
    expect(askRevealHeight({ currentHeight: 1017, lastBarHeight: 84 })).toBe(ASK_REVEAL_MIN_HEIGHT_PX)
    expect(askRevealHeight({ currentHeight: 20, lastBarHeight: 84 })).toBe(ASK_REVEAL_MIN_HEIGHT_PX)
    expect(askRevealHeight({ currentHeight: 400, lastBarHeight: 400 })).toBe(400)
    expect(
      isSettingsSlabInsteadOfAsk({
        width: 880,
        height: 1017,
        hasAsk: false,
        buttons: ['Expand Métis']
      })
    ).toBe(true)
    expect(
      isSettingsSlabInsteadOfAsk({
        width: 880,
        height: ASK_REVEAL_MIN_HEIGHT_PX,
        hasAsk: true
      })
    ).toBe(false)
    expect(overlayAllowsHugWidth({ minimized: false, islandResting: false, restWidth: 8, nextWidth: 120 })).toBe(false)
    expect(overlayAllowsHugWidth({ minimized: true, islandResting: false, restWidth: 8, nextWidth: 120 })).toBe(true)
    expect(overlayAllowsHugWidth({ minimized: false, islandResting: true, restWidth: 142, nextWidth: 142 })).toBe(true)
    expect(WINDOW_RESIZE_HUG_FLOOR_PX).toBe(120)
    expect(overlayHugWidthFloor(true)).toBe(51)
    expect(overlayHugWidthFloor(false)).toBe(120)
    expect(overlayHugNextWidth({ reportedWidth: 41, maxWidth: 880, circleRest: true })).toBe(51)
    expect(overlayHugNextWidth({ reportedWidth: 41, maxWidth: 880, circleRest: false })).toBe(120)
  })

  it('top-edge reveal is Ask chrome, not a Show-Métis-only 44px strip', () => {
    const ultronA40 = {
      width: 880,
      height: 44,
      hasAsk: false,
      buttons: ['Show Métis']
    }
    expect(isShowMetisOnlyStub(ultronA40)).toBe(true)
    expect(isFullAskReveal(ultronA40)).toBe(false)
    expect(isShowMetisOnlyStub({ width: 120, height: 44, hasAsk: false, buttons: ['Show Métis'] })).toBe(true)
    // G52: the Island peek's sentence label is still the Show Métis stub.
    expect(isShowMetisOnlyStub({ width: 880, height: 44, hasAsk: false, buttons: ['Show Métis. Listening.'] })).toBe(
      true
    )
    expect(isShowMetisOnlyStub({ width: 40, height: 120, hasAsk: false, buttons: ['Show Métis in Finder'] })).toBe(
      false
    )
    expect(isFullAskReveal({ width: 880, height: 120, hasAsk: true })).toBe(true)
    expect(isFullAskReveal({ width: 880, height: 1017, hasAsk: false })).toBe(false)
    expect(
      isShowMetisOnlyStub({
        width: 880,
        height: 120,
        hasAsk: true,
        buttons: ['Ask', 'Settings']
      })
    ).toBe(false)
    const app = readFileSync(join(__dirname, '../renderer/src/App.tsx'), 'utf8')
    const bar = readFileSync(join(__dirname, '../renderer/src/components/Bar.tsx'), 'utf8')
    expect(app).toMatch(/reveal-now/)
    expect(app).toMatch(/overlayRestsHidden\(overlayLayout\)/)
    expect(bar).toMatch(/aria-label="Ask Métis anything"/)
  })

  it('mouse-away parks Hide without clearing the live Ask answer', () => {
    const app = readFileSync(join(__dirname, '../renderer/src/App.tsx'), 'utf8')
    const index = readFileSync(join(__dirname, '../main/index.ts'), 'utf8')
    expect(app).toMatch(/overlayHoverIdle/)
    expect(app).toMatch(/parkAfterHide/)
    for (const chunk of app.split('parkAfterHide()')) {
      expect(chunk.slice(-160)).not.toMatch(/ask\.clear\(/)
    }
    const parkFn = index.slice(
      index.indexOf('function parkOverlayAfterHideSpring'),
      index.indexOf('function applyHideClickThrough')
    )
    expect(parkFn).toMatch(/parkedOverlayBounds/)
    expect(parkFn).not.toMatch(/ask\.clear/)
    expect(index).toMatch(/scheduleOverlayLeavePark/)
    expect(index).toMatch(/OVERLAY_LEAVE_PARK_MS/)
    expect(
      overlayHoverIdle({
        usesHover: true,
        minimized: false,
        onboardingDone: true,
        view: 'answer',
        capturing: false
      })
    ).toBe(true)
  })

  it('Settings captions say what each chrome does (no em dash, no Vibe Island)', () => {
    expect(OVERLAY_LAYOUT_COPY.hide.title).toBe('Hide')
    expect(OVERLAY_LAYOUT_COPY.hide.desc).toMatch(/Hidden until you move to the top/)
    expect(OVERLAY_LAYOUT_COPY.island.title).toBe('Island')
    expect(OVERLAY_LAYOUT_COPY.island.desc).toMatch(/small island stays visible/)
    expect(OVERLAY_LAYOUT_COPY.bar.title).toBe('Bar')
    expect(OVERLAY_LAYOUT_COPY.bar.desc).toMatch(/bar stays on screen/)
    const all = Object.values(OVERLAY_LAYOUT_COPY)
      .map((c) => `${c.title} ${c.desc}`)
      .join(' ')
    expect(all).not.toMatch(/\u2014/)
    expect(all).not.toMatch(/Vibe Island/)
  })

  it('does not say an answer stays open while that switch is off', () => {
    expect(keepAnswersOpenDesc(false)).toBe('Off. An answer rests when the pointer moves away. Escape still closes it.')
    expect(keepAnswersOpenDesc(false)).not.toContain('stays on screen')
    expect(keepAnswersOpenDesc(true)).toContain('stays on screen')
    expect(keepOnTopDesc(false)).toContain('during calls')
    expect(keepOnTopDesc(true)).not.toContain('during calls')
    expect(keepOnTopDesc(true)).toContain('floats over every app')
    expect(keepOnTopDesc(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(keepOnTopDesc(null)).not.toContain('during calls')
  })

  it('right-edge Settings copy says to move to the right edge, never the top', () => {
    const rightEdge = overlayLayoutCopy('right-edge')
    expect(rightEdge.hide.title).toBe('Hide')
    expect(rightEdge.hide.desc).toMatch(/move to the right edge/)
    expect(rightEdge.hide.desc).not.toMatch(/top/)
    expect(rightEdge.island.desc).toMatch(/right edge/)
    expect(overlayLayoutCopy('top-center')).toEqual(OVERLAY_LAYOUT_COPY)
  })

  it('a live meeting (copilot) stays hover-idle so it can be hidden and parks on leave', () => {
    const meeting = { usesHover: true, minimized: false, onboardingDone: true, view: 'copilot', capturing: false }
    expect(overlayHoverIdle(meeting)).toBe(true)
    expect(overlayHoverIdle({ ...meeting, capturing: true })).toBe(false)
    expect(overlayHoverIdle({ ...meeting, view: 'review' })).toBe(false)
    expect(overlayHoverIdle({ ...meeting, view: 'history' })).toBe(false)
  })

  it('a layout or placement change is a surface change the page must be told about', () => {
    const topHide = { overlayLayout: 'hide', overlayPlacement: 'top-center' }
    expect(overlaySurfaceSettingsChanged(topHide, { ...topHide, overlayPlacement: 'right-edge' })).toBe(true)
    expect(overlaySurfaceSettingsChanged(topHide, { ...topHide, overlayLayout: 'island' })).toBe(true)
    expect(overlaySurfaceSettingsChanged(topHide, { ...topHide })).toBe(false)
  })
})

/** Tony live FAIL: Settings open with a near-black rectangle behind the rounded sheet. The overlay window must
 *  stay transparent (alpha 00); the sheet frame paints SETTINGS_SURFACE_BACKGROUND. */
function isSettingsBlackBox(input: { settingsSurfaceOpen: boolean; background: string }): boolean {
  return input.settingsSurfaceOpen && !/^#[0-9a-f]{6}00$/i.test(input.background.trim())
}

describe('Settings black box (opaque window fill behind the rounded sheet)', () => {
  it('Settings open needs a transparent window fill; the sheet paints the surface', () => {
    expect(isSettingsBlackBox({ settingsSurfaceOpen: true, background: SETTINGS_SURFACE_BACKGROUND })).toBe(true)
    expect(isSettingsBlackBox({ settingsSurfaceOpen: true, background: '#000000' })).toBe(true)
    expect(isSettingsBlackBox({ settingsSurfaceOpen: true, background: OVERLAY_REST_BACKGROUND })).toBe(false)
    expect(isSettingsBlackBox({ settingsSurfaceOpen: false, background: SETTINGS_SURFACE_BACKGROUND })).toBe(false)
  })
})
