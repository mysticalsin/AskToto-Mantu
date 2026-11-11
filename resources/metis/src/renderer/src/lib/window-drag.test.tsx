import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowDragDeps } from './window-drag-controller'
import { useWindowDrag } from './window-drag'

const captured = vi.hoisted(() => ({ deps: null as unknown }))
vi.mock('./window-drag-controller', () => ({
  createWindowDragController: (deps: unknown) => {
    captured.deps = deps
    return { reset: () => {}, release: () => {}, cancel: () => {}, move: () => false, dispose: () => {} }
  }
}))

function Probe(): null {
  useWindowDrag()
  return null
}

describe('the window drag hook sends moves and its end over the same IPC channel', () => {
  const windowMoveBy = vi.fn()
  beforeEach(() => {
    captured.deps = null
    windowMoveBy.mockReset()
    vi.stubGlobal('window', { toto: { windowMoveBy } })
    renderToStaticMarkup(<Probe />)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('each frame of a drag is a plain moveBy delta', () => {
    ;(captured.deps as WindowDragDeps).send(3, -4)
    expect(windowMoveBy).toHaveBeenCalledWith(3, -4)
  })

  it('the drag end is a (0, 0) moveBy flagged as the end, so main settles the orb then and only then', () => {
    ;(captured.deps as WindowDragDeps).onEnd?.()
    expect(windowMoveBy).toHaveBeenCalledWith(0, 0, true)
  })
})
