import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import {
  CONTENT_PROTECTION_DEFAULT,
  hiddenFromScreenShare,
  privateViewEyeNote,
  SCREEN_SHARE_HIDE_UNAVAILABLE,
  screenShareHideSupported
} from './screen-share-visibility'

/**
 * t1171u — onboarding and the bar are drawn in the overlay window. That window calls
 * setContentProtection(contentProtectionOn()), and contentProtectionOn() is the settings flag.
 * The flag defaulted ON, so a fresh share excluded setup before anyone touched the eye.
 * Hide-from-share (the eye next to the rainbow, and the hide rainbow itself) is opt-in.
 */
const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8').replace(/\r\n/g, '\n')

describe('t1171u screen-share default', () => {
  it('ships contentProtection off so a fresh profile, including onboarding, stays in the share', () => {
    expect(CONTENT_PROTECTION_DEFAULT).toBe(false)
    expect(DEFAULT_SETTINGS.contentProtection).toBe(false)
  })

  it('treats a missing flag as visible and an explicit eye-on as hidden', () => {
    expect(hiddenFromScreenShare(undefined)).toBe(false)
    expect(hiddenFromScreenShare(null)).toBe(false)
    expect(hiddenFromScreenShare(false)).toBe(false)
    expect(hiddenFromScreenShare(true)).toBe(true)
  })

  it('does not fall back to hidden while renderer settings are still missing', () => {
    const app = read('../renderer/src/App.tsx')
    expect(app).not.toMatch(/contentProtection \?\? true/)
    expect(app).toMatch(/hiddenFromScreenShare\(settings\?\.contentProtection\)/)
  })

  it('presses the eye only while hide-from-share is on', () => {
    const bar = read('../renderer/src/components/Bar.tsx')
    expect(bar).not.toMatch(/active=\{!props\.stealth\}/)
    expect(bar).toMatch(/const shareHidden = props\.screenShareHideSupported !== false && props\.stealth/)
    expect(bar).toMatch(/active=\{shareHidden\}/)
    expect(bar).toMatch(/ariaPressed=\{shareHidden\}/)
    expect(bar).toMatch(/aria-pressed=\{ariaPressed\}/)
  })

  it('does not offer hide-from-share on Linux', () => {
    expect(screenShareHideSupported('linux')).toBe(false)
    expect(screenShareHideSupported('mac')).toBe(true)
    expect(screenShareHideSupported('windows')).toBe(true)
    expect(SCREEN_SHARE_HIDE_UNAVAILABLE).toMatch(/not available on this computer/)
  })

  it('does not say the eye hides a share where that cannot happen', () => {
    expect(privateViewEyeNote('linux')).toBe(
      `Separate from the eye button on the bar. ${SCREEN_SHARE_HIDE_UNAVAILABLE}`
    )
    expect(privateViewEyeNote('linux')).not.toContain('which only hides')
    expect(privateViewEyeNote('mac')).toBe(
      'Separate from the eye button on the bar, which only hides Métis in a screen share.'
    )
    expect(privateViewEyeNote('windows')).toBe(privateViewEyeNote('mac'))
  })
})
