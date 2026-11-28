import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CoachQuietSlide } from './CoachQuietSlide'

const here = __dirname
const css = (name: string): string => readFileSync(resolve(here, `../../styles/${name}`), 'utf8')

describe('two cards on the right edge', () => {
  it('draws no quiet card and does not take focus', () => {
    const html = renderToStaticMarkup(<CoachQuietSlide />)
    expect(html).toBe('')
  })

  it('puts the recap at the top right and the coach lower, easing in from the right', () => {
    const edge = css('coach-edge.css')
    const top = edge.slice(edge.indexOf('.coach-edge__slot--top'), edge.indexOf('.coach-edge__slot--lower'))
    const lower = edge.slice(edge.indexOf('.coach-edge__slot--lower'), edge.indexOf('.coach-edge__slot .live-coach-surface'))
    expect(top).toContain('top: 12px')
    expect(lower).toContain('bottom: 24px')
    const slots = edge.slice(edge.indexOf('.coach-edge__slot {'), edge.indexOf('.coach-edge__slot--opening'))
    expect(slots).toContain('height: auto')
    expect(slots).not.toContain('min-height: 100%')
    // OVERLAY-AC-21: a dark color-scheme paints this full-height window as a solid column.
    const root = edge.slice(0, edge.indexOf('.coach-edge {'))
    expect(root).toContain('color-scheme: only light')
    expect(root).not.toContain('color-scheme: dark')
    const opening = edge.slice(edge.indexOf('.coach-edge__slot--opening'), edge.indexOf('.coach-edge__slot--closing'))
    expect(opening).toContain('animation: coach-edge-in 180ms cubic-bezier(0.2, 0, 0, 1) both;')
    expect(opening).not.toContain('scale')
    expect(opening).not.toContain('ease-spring')
    const edgeIn = edge.slice(edge.indexOf('@keyframes coach-edge-in {'), edge.indexOf('@keyframes coach-edge-out'))
    expect(edgeIn).toContain('translate3d(100%, 0, 0)')
    const reduced = edge.slice(edge.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toContain('coach-edge-in-reduced')
    expect(reduced).not.toContain('translate')
  })
})
