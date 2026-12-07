import { describe, expect, it } from 'vitest'
import {
  FAT_HOVER_TRIGGER_MIN,
  OVERLAY_REST_BACKGROUND,
  SETTINGS_SURFACE_BACKGROUND,
  SETTINGS_WINDOW_MIN,
  isCrushedSettingsBounds,
  isFatHoverTrigger,
  isForbiddenFlashBackground,
  isHideOrIslandParkSize,
  TONY_LIVE_SETTINGS_CRUSH,
  settingsContentHeight,
  settingsOpenRejectsPark,
  settingsSurfaceMinSize
} from './settings-bounds'

describe('MQA-286 — Settings open path sets full min bounds', () => {
  it('Apple-grade Settings min is 880×800, never Hide 8×2 or Island peek', () => {
    expect(SETTINGS_WINDOW_MIN.width).toBe(880)
    expect(SETTINGS_WINDOW_MIN.height).toBe(800)
    expect(settingsSurfaceMinSize()).toEqual({ width: 880, height: 800 })
    expect(isHideOrIslandParkSize({ width: 8, height: 2 })).toBe(true)
    expect(isHideOrIslandParkSize({ width: 142, height: 19 })).toBe(true)
    expect(isHideOrIslandParkSize({ width: 880, height: 800 })).toBe(false)
    expect(isCrushedSettingsBounds({ width: 8, height: 800 })).toBe(true)
    expect(isCrushedSettingsBounds({ width: 132, height: 15 })).toBe(true)
    expect(isCrushedSettingsBounds({ width: 880, height: 560 })).toBe(true)
    expect(isCrushedSettingsBounds({ width: 880, height: 800 })).toBe(false)
    expect(settingsOpenRejectsPark({ width: 8, height: 2 })).toBe(true)
    expect(settingsOpenRejectsPark({ width: 880, height: 560 })).toBe(true)
    expect(settingsOpenRejectsPark({ width: 880, height: 800 })).toBe(false)
    expect(settingsOpenRejectsPark({ width: 880, height: 325 })).toBe(true)
    expect(settingsOpenRejectsPark(TONY_LIVE_SETTINGS_CRUSH)).toBe(true)
    expect(settingsContentHeight(TONY_LIVE_SETTINGS_CRUSH.height)).toBe(800)
    expect(settingsContentHeight(325)).toBe(800)
    expect(settingsContentHeight(560)).toBe(800)
    expect(settingsContentHeight(792)).toBe(800)
    expect(settingsContentHeight(900)).toBe(900)
    expect(settingsContentHeight(Number.NaN)).toBe(800)
  })

  it('Windows and Mac share the same Settings min (no fake notch width)', () => {
    expect(SETTINGS_WINDOW_MIN.width).toBe(880)
    expect(SETTINGS_WINDOW_MIN.width).not.toBe(8)
    expect(SETTINGS_WINDOW_MIN.width).not.toBe(132)
  })

  it('a short work area lowers the floor to the fitted height', () => {
    expect(settingsSurfaceMinSize(672, 720)).toEqual({ width: 880, height: 672 })
    expect(settingsSurfaceMinSize(800, 720)).toEqual({ width: 880, height: 720 })
    expect(settingsSurfaceMinSize(900, 400)).toEqual({ width: 880, height: 400 })
    expect(settingsSurfaceMinSize(100, 2000)).toEqual({ width: 880, height: 100 })
    expect(settingsSurfaceMinSize(672)).toEqual({ width: 880, height: 672 })
  })

  it('a non-finite measurement does not leave an 800 floor on a short display', () => {
    expect(settingsSurfaceMinSize(Number.NaN, 640)).toEqual({ width: 880, height: 640 })
    expect(settingsSurfaceMinSize(Number.POSITIVE_INFINITY, 640)).toEqual({ width: 880, height: 640 })
    expect(settingsSurfaceMinSize(-20, 640)).toEqual({ width: 880, height: 640 })
    expect(settingsSurfaceMinSize(0, 640)).toEqual({ width: 880, height: 640 })
    expect(settingsSurfaceMinSize(672, Number.NaN)).toEqual({ width: 880, height: 672 })
    expect(settingsSurfaceMinSize(672, Number.POSITIVE_INFINITY)).toEqual({ width: 880, height: 672 })
    expect(settingsSurfaceMinSize(672, -5)).toEqual({ width: 880, height: 672 })
    expect(settingsSurfaceMinSize(672, 0)).toEqual({ width: 880, height: 672 })
  })

  it('keeps 880×800 when the fitted height and the work area can both hold it', () => {
    expect(settingsSurfaceMinSize()).toEqual({ width: 880, height: 800 })
    expect(settingsSurfaceMinSize(800, 1130)).toEqual({ width: 880, height: 800 })
    expect(settingsSurfaceMinSize(950, 1600)).toEqual({ width: 880, height: 800 })
    expect(settingsSurfaceMinSize(900)).toEqual({ width: 880, height: 800 })
  })
})

describe('MQA-289 — leftover clamp must not park 880×133 at Y=39', () => {
  it('880×133 at workArea.y is a fat hover trigger; 8×2 at bounds.y is not', () => {
    expect(FAT_HOVER_TRIGGER_MIN).toEqual({ width: 800, height: 100 })
    expect(isFatHoverTrigger({ width: 880, height: 133, y: 39 }, 39)).toBe(true)
    expect(isFatHoverTrigger({ width: 880, height: 84, y: 39 }, 39)).toBe(false)
    expect(isFatHoverTrigger({ width: 8, height: 2, y: 0 }, 39)).toBe(false)
    expect(isFatHoverTrigger({ width: 142, height: 19, y: 0 }, 39)).toBe(false)
    expect(isFatHoverTrigger({ width: 880, height: 816, y: 39 }, 39)).toBe(false)
  })
})

describe('MQA-288 — no white or solid-black flash colors', () => {
  it('Settings and rest backgrounds are not flash colors', () => {
    expect(isForbiddenFlashBackground(SETTINGS_SURFACE_BACKGROUND)).toBe(false)
    expect(isForbiddenFlashBackground(OVERLAY_REST_BACKGROUND)).toBe(false)
    expect(isForbiddenFlashBackground('#ffffff')).toBe(true)
    expect(isForbiddenFlashBackground('#000000')).toBe(true)
    expect(isForbiddenFlashBackground('#fff')).toBe(true)
    expect(SETTINGS_SURFACE_BACKGROUND).toBe('#120022')
    expect(OVERLAY_REST_BACKGROUND).toBe('#00000000')
  })
})
