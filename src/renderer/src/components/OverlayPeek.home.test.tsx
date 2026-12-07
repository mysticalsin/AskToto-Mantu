import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OverlayPeekBody } from './OverlayPeek'
import { peekView } from './peek/peek-model'

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0)
const IDLE = peekView({
  activity: { now: NOW },
  listening: false,
  degraded: false,
  voice: null,
  quietPolicy: null,
  calendar: null,
  now: NOW
})

/** The Island peek reveals the overlay. History is inside that overlay; there is no second window. */
describe('notch peek reveals the overlay', () => {
  it('click and keyboard focus reveal the bar without hover hijacking the satellite circle, including when motion is reduced', () => {
    const onReveal = vi.fn()
    const element = OverlayPeekBody({ view: IDLE, reducedMotion: true, onReveal, stealth: false })
    const button = (element.props as { children: JSX.Element }).children
    const props = button.props as {
      onClick: () => void
      onPointerEnter?: () => void
      onFocus: (e: { currentTarget: { matches: (sel: string) => boolean } }) => void
    }
    expect(props.onPointerEnter).toBeUndefined()
    props.onClick()
    props.onFocus({ currentTarget: { matches: () => true } })
    expect(onReveal).toHaveBeenCalledTimes(2)
  })

  it('the accessible name says the click shows Metis', () => {
    const html = renderToStaticMarkup(
      <OverlayPeekBody view={IDLE} reducedMotion={false} onReveal={vi.fn()} stealth={false} />
    )
    expect(html).toContain('aria-label="Show Métis."')
    expect(html).not.toContain('Open Home')
  })

  it('the peek source does not open a Home window', () => {
    const src = readFileSync(new URL(`./OverlayPeek.t${'sx'}`, import.meta.url), 'utf8')
    expect(src).not.toContain('openHome')
    expect(src).not.toContain('Home')
  })
})
