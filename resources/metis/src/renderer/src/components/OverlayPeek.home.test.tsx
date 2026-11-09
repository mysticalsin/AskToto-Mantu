import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OverlayPeekBody, openHomeOrReveal } from './OverlayPeek'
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

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

/** G51: the notch peek is a Home entry point. Hover and focus still reveal the bar (G52); a click opens Home. */
describe('notch peek opens Home (G51)', () => {
  it('click opens Home; hover and focus still only reveal the bar', () => {
    const onReveal = vi.fn()
    const onOpenHome = vi.fn()
    const element = OverlayPeekBody({ view: IDLE, reducedMotion: false, onReveal, onOpenHome, stealth: false })
    const button = (element.props as { children: JSX.Element }).children
    const props = button.props as { onClick: () => void; onPointerEnter: () => void; onFocus: () => void }
    props.onClick()
    expect(onOpenHome).toHaveBeenCalledTimes(1)
    expect(onReveal).not.toHaveBeenCalled()
    props.onPointerEnter()
    props.onFocus()
    expect(onReveal).toHaveBeenCalledTimes(2)
    expect(onOpenHome).toHaveBeenCalledTimes(1)
  })

  it('the accessible name says what the click does', () => {
    const html = renderToStaticMarkup(
      <OverlayPeekBody view={IDLE} reducedMotion={false} onReveal={vi.fn()} onOpenHome={vi.fn()} stealth={false} />
    )
    expect(html).toContain('aria-label="Open Home."')
    const withoutHome = renderToStaticMarkup(
      <OverlayPeekBody view={IDLE} reducedMotion={false} onReveal={vi.fn()} stealth={false} />
    )
    expect(withoutHome).toContain('aria-label="Show Métis."')
  })

  it('when main says Home cannot open yet, or the call fails, the click reveals the bar instead', async () => {
    const onReveal = vi.fn()
    openHomeOrReveal(async () => true, onReveal)()
    await flush()
    expect(onReveal).not.toHaveBeenCalled()
    openHomeOrReveal(async () => false, onReveal)()
    await flush()
    expect(onReveal).toHaveBeenCalledTimes(1)
    openHomeOrReveal(async () => Promise.reject(new Error('denied')), onReveal)()
    await flush()
    expect(onReveal).toHaveBeenCalledTimes(2)
  })
})
