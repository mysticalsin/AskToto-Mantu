import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { findSetting } from '@shared/settings-registry'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { parseStealthTheme } from './StealthThemePicker'

describe('StealthThemePicker and Christmas hidden-mode glow', () => {
  it('defaults stealthTheme to aurora in schema, DEFAULT_SETTINGS, and settings registry, and accepts christmas opt-in (MET-024)', () => {
    expect(DEFAULT_SETTINGS.stealthTheme).toBe('aurora')
    expect(BaseSettingsSchema.shape.stealthTheme.parse(undefined)).toBe('aurora')
    expect(BaseSettingsSchema.shape.stealthTheme.parse('christmas')).toBe('christmas')
    expect(BaseSettingsSchema.shape.stealthTheme.parse('aurora')).toBe('aurora')
    expect(() => BaseSettingsSchema.shape.stealthTheme.parse('invalid')).toThrow()
    expect(findSetting('stealthTheme')).toMatchObject({
      kind: 'enum',
      default: 'aurora',
      options: ['aurora', 'christmas']
    })
  })

  it('normalizes unknown values to aurora in parseStealthTheme so Christmas is strictly opt-in (MET-024)', () => {
    expect(parseStealthTheme('christmas')).toBe('christmas')
    expect(parseStealthTheme('aurora')).toBe('aurora')
    expect(parseStealthTheme(undefined)).toBe('aurora')
    expect(parseStealthTheme('snow')).toBe('aurora')
  })

  it('ships festive red, pine green, and warm gold CSS rules when data-stealth-theme="christmas" is active', () => {
    const css = readAppCss()
    expect(css).toMatch(/:root\[data-stealth-theme=['"]christmas['"]\] \.aw-hidden-rainbow/)
    expect(css).toMatch(/:root\[data-stealth-theme=['"]christmas['"]\] \.aw-hidden-rainbow::before/)
    expect(css).toMatch(/\.stealth-theme-bar--christmas/)
  })
})
