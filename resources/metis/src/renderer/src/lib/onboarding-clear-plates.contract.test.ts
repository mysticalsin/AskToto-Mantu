import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, textContrast, type Rgb } from '../../../test-helpers/right-edge-contrast'

const dir = join(__dirname, '../styles')
const files = [
  'onboarding-scenes.css',
  'onboarding-appearance.css',
  'onboarding-coach-showcase.css',
  'onboarding-stage.css'
]

/** Darker purple slabs that sat on top of the kinetic bed. The bed itself (#05010a) is not one of them. */
const DARK_PURPLE = new RegExp(
  [
    '#(?:1a1028|2a1840|342050|3d2468|24162f|2a084c|12041f|3a0b6b|1a0630)',
    'rgb\\(\\s*36[\\s,]+22[\\s,]+47',
    'rgba?\\(\\s*24[\\s,]+16[\\s,]+36',
    'var\\(\\s*--glass-(?:fill-elevated|scrim-bar)\\s*\\)'
  ].join('|'),
  'i'
)

function backgroundHits(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const hits: string[] = []
  for (const match of clean.matchAll(/background(?:-color|-image)?\s*:[^;]*;/gi)) {
    const paint = match[0]
    if (DARK_PURPLE.test(paint)) hits.push(paint.replace(/\s+/g, ' ').trim())
  }
  return hits
}

function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

describe('onboarding has no darker purple container over the kinetic bed', () => {
  it('paints no darker purple box, panel, or plate in any onboarding stylesheet', () => {
    const hits = files.flatMap((file) =>
      backgroundHits(readFileSync(join(dir, file), 'utf8')).map((hit) => `${file}: ${hit}`)
    )
    expect(hits).toEqual([])
    const bed = hexRgb('#05010a')
    const wash = hexRgb('#1a0033')
    const ink = hexRgb('#f4f4f5')
    const white: Rgb = [255, 255, 255]
    expect(contrastRatio(white, bed)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(white, wash)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ink, bed)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ink, wash)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast([255, 255, 255, 0.74], [], bed)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast([255, 255, 255, 0.74], [], wash)).toBeGreaterThanOrEqual(4.5)
  })

  it('clears the shared diagram gradient and the preview bar inside appearance', () => {
    const css = readFileSync(join(dir, 'onboarding-appearance.css'), 'utf8')
    const diagramAt = css.indexOf('.onboard-appearance .overlay-chrome-diagram {')
    const diagram = css.slice(diagramAt, css.indexOf('}', diagramAt))
    expect(diagram).toMatch(/background:\s*transparent\s*;/)
    const barAt = css.indexOf('.onboard-appearance-preview__bar {')
    const bar = css.slice(barAt, css.indexOf('}', barAt))
    expect(bar).toMatch(/background:\s*transparent\s*;/)
    expect(bar).not.toMatch(/rgba\(\s*20\s*,\s*20\s*,\s*22/)
  })
})
