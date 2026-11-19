import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { latchOverlayDismissal } from './countdown-dismissal'

const setup = (resting = false) => {
  const win = new EventEmitter()
  const state = { resting }
  const dismissed = vi.fn()
  latchOverlayDismissal(win, { rested: () => state.resting, dismissed })
  return { win, state, dismissed }
}

describe('latchOverlayDismissal', () => {
  it('latches a hide at once, whatever the window looks like when the event arrives', () => {
    const h = setup(false)
    h.win.emit('hide')
    expect(h.dismissed).toHaveBeenCalledTimes(1)
  })

  it('latches a minimize at once', () => {
    const h = setup(false)
    h.win.emit('minimize')
    expect(h.dismissed).toHaveBeenCalledTimes(1)
  })

  it.each(['resize', 'move'] as const)('latches a %s of a window that is parked or collapsed to the pill', (event) => {
    const h = setup(true)
    h.win.emit(event)
    expect(h.dismissed).toHaveBeenCalledTimes(1)
  })

  it.each(['resize', 'move'] as const)('ignores a %s of a window that is open', (event) => {
    const h = setup(false)
    h.win.emit(event)
    expect(h.dismissed).not.toHaveBeenCalled()
  })
})
