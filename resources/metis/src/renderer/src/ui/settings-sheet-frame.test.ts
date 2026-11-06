import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_SURFACE_BACKGROUND } from '@shared/settings-bounds'
import { SETTINGS_SHEET_FRAME_CLASS } from './PanelLoading'

const read = (rel: string): string => readFileSync(join(__dirname, '..', rel), 'utf8')
const tokens = read('tokens.css')
const base = read('styles/base.css')
const settingsRoot = read('features/settings/SettingsRoot.tsx')

/** The overlay window is transparent while Settings is open, so the sheet frame itself paints the surface. */
describe('Settings sheet frame paints #120022 (the window does not)', () => {
  it('carries the painted-surface class, the radius and the tight sheet shadow', () => {
    expect(SETTINGS_SHEET_FRAME_CLASS).toContain('settings-sheet')
    expect(SETTINGS_SHEET_FRAME_CLASS).toContain('rounded-2xl')
    expect(SETTINGS_SHEET_FRAME_CLASS).toContain('shadow-[var(--shadow-sheet)]')
  })

  it('paints the surface colour through a token that equals the shared constant', () => {
    expect(tokens).toMatch(new RegExp(`--settings-sheet-bg:\\s*${SETTINGS_SURFACE_BACKGROUND}`, 'i'))
    expect(base).toMatch(/\.settings-sheet\s*\{[^}]*background:\s*var\(--settings-sheet-bg\)/)
    // Declared after .cl-root so the sheet colour wins at equal specificity.
    expect(base.indexOf('.settings-sheet')).toBeGreaterThan(base.indexOf('.cl-root {'))
  })

  it('SettingsRoot and the lazy placeholder share one frame, so the sheet never flashes a different fill', () => {
    expect(settingsRoot).toMatch(/className=\{SETTINGS_SHEET_FRAME_CLASS\}/)
  })

  it('the sheet shadow fits the 6px (p-1.5) overlay gutter, so it is never hard-clipped', () => {
    const m = tokens.match(/--shadow-sheet:\s*([^;]*);/)
    expect(m).not.toBeNull()
    const outer = (m?.[1] ?? '').split(/,(?![^(]*\))/).filter((layer) => !/inset/.test(layer))
    expect(outer.length).toBeGreaterThan(0)
    for (const layer of outer) {
      const lengths = layer
        .replace(/rgba?\([^)]*\)/, '')
        .trim()
        .split(/\s+/)
      const [x, y, blur, spread = 0] = lengths.map((v) => Number.parseFloat(v))
      const extent = Math.max(Math.abs(x), Math.abs(y)) + blur + spread
      expect(extent).toBeLessThanOrEqual(6)
    }
  })
})
