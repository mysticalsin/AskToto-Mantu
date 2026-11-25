import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

const setOverlayPinned = vi.fn(async () => undefined)
beforeEach(() => {
  setOverlayPinned.mockClear()
  vi.stubGlobal('window', { toto: { setOverlayPinned }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

describe('overlay pin store', () => {
  it('tells main once per change, and stays silent when main already knows', async () => {
    const { setPinned, isPinned } = await import('./overlay-pin')
    setPinned(true)
    setPinned(true)
    expect(setOverlayPinned).toHaveBeenCalledTimes(1)
    expect(setOverlayPinned).toHaveBeenCalledWith(true)
    expect(isPinned()).toBe(true)
    setPinned(false, false)
    expect(isPinned()).toBe(false)
    expect(setOverlayPinned).toHaveBeenCalledTimes(1)
  })
  it('the button names its state', async () => {
    const { KeepOpenButton } = await import('../components/KeepOpenButton')
    const html = renderToStaticMarkup(createElement(KeepOpenButton))
    expect(html).toContain('Keep open')
    expect(html).toContain('aria-pressed="false"')
  })
})
