import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OVERLAY_LAYOUT_COPY, OVERLAY_LAYOUTS } from '@shared/overlay-chrome'
import { OverlayChromePicker } from './OverlayChromePicker'

const picker = readFileSync(join(__dirname, './OverlayChromePicker.tsx'), 'utf8')
const settings = readFileSync(join(__dirname, '../features/settings/SettingsRoot.tsx'), 'utf8')
const css = readAppCss()

describe('Settings overlay chrome cards', () => {
  it('filters Bar at right edge while preserving accessible radio navigation', () => {
    expect(picker).toMatch(/allowedOverlayLayouts\(placement\)/)
    expect(picker).toMatch(/resolveOverlayPresentation/)
    expect(picker).toMatch(/placement: OverlayPlacement/)
    expect(picker).toMatch(/role="radio"/)
    expect(picker).toMatch(/onKeyDown/)
    expect(picker).toMatch(/ArrowRight/)
    expect(picker).toMatch(/min-h-11/)
    expect(picker).toMatch(/aria-live="polite"/)
    expect(picker).toMatch(/Bar is available only at Top center/)
  })

  it('renders a diagram card for hide, island, and bar', () => {
    expect(OVERLAY_LAYOUTS).toEqual(['hide', 'island', 'bar'])
    expect(picker).toMatch(/data-chrome-diagram=\{id\}/)
    expect(picker).toMatch(/overlay-chrome-diagram--\$\{id\}/)
    for (const id of OVERLAY_LAYOUTS) {
      expect(css).toMatch(`.overlay-chrome-diagram--${id}`)
    }
    expect(picker).toMatch(/copy\[id\]\.title/)
    expect(picker).toMatch(/copy\[id\]\.desc/)
    expect(picker).toMatch(/copy = OVERLAY_LAYOUT_COPY/)
    expect(picker).toMatch(/Hidden until you move to the top|OVERLAY_LAYOUT_COPY/)
    expect(OVERLAY_LAYOUT_COPY.hide.desc).toBe('Hidden until you move to the top.')
    expect(OVERLAY_LAYOUT_COPY.island.desc).toBe('A small island stays visible. Hover opens it.')
    expect(OVERLAY_LAYOUT_COPY.bar.desc).toBe('The bar stays on screen.')
    expect(picker).toMatch(/overlay-chrome-diagram__orb/)
    expect(css).toMatch(/overlay-chrome-diagram__orb/)
  })

  // MQA-341: diagrams must show the right edge rather than a horizontal top-edge strip.
  it('draws the right-edge choices vertically and never offers a horizontal bar', () => {
    const markup = renderToStaticMarkup(createElement(OverlayChromePicker, {
      value: 'hide', placement: 'right-edge', locked: false, onChange: () => {}
    }))
    expect(markup).toContain('data-chrome-placement="right-edge"')
    expect(markup).toContain('overlay-chrome-diagram--right-edge')
    expect(markup).toContain('data-chrome-diagram="hide"')
    expect(markup).toContain('data-chrome-diagram="island"')
    expect(markup).not.toContain('data-chrome-diagram="bar"')
    expect(css).toMatch(/\.overlay-chrome-diagram--right-edge\.overlay-chrome-diagram--hide \.overlay-chrome-diagram__mark/)
    expect(css).toMatch(/\.overlay-chrome-diagram--right-edge\.overlay-chrome-diagram--island \.overlay-chrome-diagram__mark/)
  })

  // T1131-013: the Appearance body must not keep a blank band under the preview or under the chrome cards.
  it('closes the Appearance body gap above the first group and when the chrome note is idle', () => {
    const appearance = settings.slice(settings.indexOf('title="Appearance"'), settings.indexOf('title="Language"'))
    expect(appearance).toMatch(/className="settings-appearance-body mt-3 px-1"/)
    expect(css).toMatch(/\.settings-appearance-body > :first-child \{\n  margin-top: 0;/)

    const politeOpen = (markup: string): string => {
      const tag = markup.match(/<p\b[^>]*>/g)?.find((candidate) => candidate.includes('aria-live="polite"'))
      expect(tag).toBeDefined()
      return tag ?? ''
    }
    const top = renderToStaticMarkup(createElement(OverlayChromePicker, {
      value: 'hide', placement: 'top-center', locked: false, onChange: () => {}
    }))
    expect(politeOpen(top)).toMatch(/\shidden(?:=""|='')?(?=[\s>])/)
    expect(top).not.toContain('Bar is available only at Top center.')

    const edge = renderToStaticMarkup(createElement(OverlayChromePicker, {
      value: 'island', placement: 'right-edge', locked: false, onChange: () => {}
    }))
    expect(edge).toContain('Bar is available only at Top center.')
    expect(politeOpen(edge)).not.toMatch(/\shidden(?:=""|='')?(?=[\s>])/)
  })

  it('switching overlayLayout patches settings immediately', () => {
    expect(settings).toMatch(/<OverlayChromePicker/)
    expect(settings).toMatch(/overlayLayout: id/)
    expect(settings).toMatch(/autoHideOverlay: autoHideOverlayForLayout\(id\)/)
    expect(picker).toMatch(/onClick=\{\(\) => onChange\(id\)\}/)
    expect(picker).toMatch(/overlay-chrome-card--selected/)
  })
})
