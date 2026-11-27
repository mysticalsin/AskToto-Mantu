import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CoachQuietSlide } from './CoachQuietSlide'

const here = __dirname
const css = (name: string): string => readFileSync(resolve(here, `../../styles/${name}`), 'utf8')

describe('quiet coach panel on the right edge', () => {
  it('says the coach is quiet, stays on the right, and does not take focus', () => {
    const html = renderToStaticMarkup(<CoachQuietSlide />)
    expect(html).toContain('data-coach-edge="right"')
    expect(html).toContain('data-coach-quiet="true"')
    expect(html).toContain('data-coach-open="true"')
    expect(html).toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(LIVE_COACH_COPY.edgeWaiting).toBe(
      'The coach is quiet until a call gives it something worth saying.'
    )
    expect(html).not.toMatch(/autoFocus|autofocus|tabIndex|tabindex|<button/i)
  })

  it('enters from the right on translate only, and fades under reduced motion', () => {
    const card = css('coach-card.css')
    const enter = card.slice(card.indexOf('@keyframes coach-from-right-in'), card.indexOf('@keyframes coach-from-right-in-reduced'))
    expect(enter).toContain('translate3d(100%, 0, 0)')
    expect(enter).not.toContain('scale')
    const reduced = card.slice(card.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toContain('coach-from-right-in-reduced')
    expect(reduced).not.toContain('translate')

    const edge = css('coach-edge.css')
    const edgeIn = edge.slice(edge.indexOf('@keyframes coach-edge-in {'), edge.indexOf('@keyframes coach-edge-out'))
    expect(edgeIn).toContain('translate3d(100%, 0, 0)')
    expect(edgeIn).not.toContain('scale')
    const opening = edge.slice(edge.indexOf('.coach-edge__panel--opening'), edge.indexOf('.coach-edge__panel--closing'))
    expect(opening).toContain('animation: coach-edge-in 180ms cubic-bezier(0.2, 0, 0, 1) both;')
    expect(opening).not.toContain('ease-spring')
    const edgeReduced = edge.slice(edge.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(edgeReduced).toContain('coach-edge-in-reduced')
    expect(edgeReduced).not.toContain('translate')

    const fromRight = card.slice(card.indexOf('.coach-from-right {'), card.indexOf('.coach-from-right__panel'))
    expect(fromRight).toContain('top: 0')
    expect(fromRight).toContain('bottom: 0')
    expect(fromRight).toContain('right: 0')
    expect(fromRight).not.toContain('top: 8px')
    expect(fromRight).not.toContain('left: 0')
    const quiet = edge.slice(edge.indexOf(".coach-edge[data-coach-quiet='true']"))
    expect(quiet).toContain('height: 100%')
    expect(quiet).toContain('min-height: 100%')
    expect(quiet).not.toContain('height: auto')
    expect(quiet).not.toContain('margin-top')
  })
})
