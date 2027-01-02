import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import { CONTENT_PROTECTION_DEFAULT, hiddenFromScreenShare } from './screen-share-visibility'
import { readModuleSource } from '../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../renderer/src/features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../renderer/src/App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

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

  it('reads as visible on a system that cannot hide a window, whatever the setting says', () => {
    expect(hiddenFromScreenShare(true, 'Linux x86_64')).toBe(false)
    expect(hiddenFromScreenShare(true, 'MacIntel')).toBe(true)
    expect(hiddenFromScreenShare(true, 'Win32')).toBe(true)
  })

  it('does not fall back to hidden while renderer settings are still missing', () => {
    const app = readAppSurface()
    expect(app).not.toMatch(/contentProtection \?\? true/)
    expect(app).toMatch(/hiddenFromScreenShare\(settings\?\.contentProtection\)/)
    const coach = app.slice(app.indexOf('<CoachEdgePublisher'), app.indexOf('/>', app.indexOf('<CoachEdgePublisher')))
    expect(coach).toMatch(/contentProtection=\{hiddenFromScreenShare\(settings\?\.contentProtection\)\}/)
  })

  it('presses the eye only while hide-from-share is on', () => {
    const bar = read('../renderer/src/components/Bar.tsx')
    expect(bar).not.toMatch(/active=\{!props\.stealth\}/)
    expect(bar).toMatch(/ariaPressed=\{props\.stealth\}/)
    expect(bar).toMatch(/aria-pressed=\{ariaPressed\}/)
    expect(bar).toMatch(/active=\{props\.stealth\}/)
  })
})
