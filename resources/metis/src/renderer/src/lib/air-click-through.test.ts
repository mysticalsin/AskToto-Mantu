import { describe, expect, it } from 'vitest'
import { isOverlayAir } from './air-click-through'

describe('isOverlayAir', () => {
  const root = { id: 'overlay-root' }
  const html = { id: 'html' }
  const body = { id: 'body' }
  const mount = { id: 'root' }
  const page = [html, body, mount]

  it('the overlay root itself (its transparent glow padding) and the page around it are air', () => {
    for (const target of [root, html, body, mount]) expect(isOverlayAir(target, root, page)).toBe(true)
  })

  it('anything painted inside the root is the widget', () => {
    expect(isOverlayAir({ id: 'toolbar-button' }, root, page)).toBe(false)
    expect(isOverlayAir({ id: 'glass-bar' }, root, page)).toBe(false)
  })

  it('no target, or no root yet, is never the root', () => {
    expect(isOverlayAir(null, root, page)).toBe(false)
    expect(isOverlayAir(undefined, null, page)).toBe(false)
    expect(isOverlayAir({ id: 'x' }, null, page)).toBe(false)
  })
})
