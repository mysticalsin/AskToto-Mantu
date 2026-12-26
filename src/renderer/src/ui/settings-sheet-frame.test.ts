import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from '@shared/ipc'
import { SETTINGS_SURFACE_BACKGROUND } from '@shared/settings-bounds'
import { Settings } from '../components/Settings'
import { SETTINGS_SHEET_FRAME_CLASS } from './PanelLoading'

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})

const read = (rel: string): string => readFileSync(join(__dirname, '..', rel), 'utf8')
const tokens = read('tokens.css')
const base = read('styles/base.css')

// window.toto is only touched in effects (not run by static markup) or read lazily; a deep stub covers the rest.
const stub = (): unknown =>
  new Proxy(() => undefined, {
    get: (_t, k) => (k === 'then' ? undefined : stub()),
    apply: () => new Promise(() => {})
  })
beforeEach(() => vi.stubGlobal('window', { navigator: { platform: 'MacIntel' }, toto: stub() }))
afterEach(() => vi.unstubAllGlobals())

/** The Settings sheet as the user gets it, rendered. */
function renderSettings(): string {
  const settings = PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: ''
  })
  return renderToStaticMarkup(
    createElement(Settings, {
      settings,
      initialTab: 'personalize',
      refreshSettings: async () => {},
      patch: () => {},
      saveKey: async () => {},
      recoverEncryptedProfile: async () => ({ ok: false }),
      clearKey: async () => {},
      testKey: async () => ({ ok: true }),
      navigationGuard: {} as never
    })
  )
}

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
    // The placeholder draws SETTINGS_SHEET_FRAME_CLASS; the rendered sheet root must carry exactly that class.
    const root = /^<div class="([^"]*)"/.exec(renderSettings())
    expect(root?.[1]).toBe(SETTINGS_SHEET_FRAME_CLASS)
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

  it('the ask widget and collapsed pill shadows fit the 6px (p-1.5) overlay gutter with no rectangular edge clip', () => {
    const askWidgetCss = read('styles/ask-widget.css')
    for (const selector of ['.aw-widget', '.aw-pill']) {
      const start = askWidgetCss.indexOf(`${selector} {`)
      expect(start, selector).toBeGreaterThan(-1)
      const block = askWidgetCss.slice(start, askWidgetCss.indexOf('}', start))
      const m = block.match(/box-shadow:\s*([^;]*);/)
      expect(m, selector).not.toBeNull()
      const outer = (m?.[1] ?? '').split(/,(?![^(]*\))/).filter((layer) => !/inset/.test(layer))
      if (selector === '.aw-widget') {
        expect(outer.length, selector).toBe(0)
      } else {
        expect(outer.length, selector).toBeGreaterThan(0)
      }
      for (const layer of outer) {
        const lengths = layer
          .replace(/rgba?\([^)]*\)|var\([^)]*\)/g, '')
          .trim()
          .split(/\s+/)
        const [x, y, blur, spread = 0] = lengths.map((v) => Number.parseFloat(v))
        const extent = Math.max(Math.abs(x), Math.abs(y)) + blur + spread
        expect(extent, `${selector}: ${layer.trim()}`).toBeLessThanOrEqual(5)
      }
    }
  })
})
