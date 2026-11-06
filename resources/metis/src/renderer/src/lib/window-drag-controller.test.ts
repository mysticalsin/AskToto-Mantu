import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWindowDragController } from './window-drag-controller'

const FRAME = 16

function setup(deadZonePx = 14) {
  const sent: Array<[number, number]> = []
  const events: string[] = []
  const c = createWindowDragController({
    deadZonePx: () => deadZonePx,
    send: (dx, dy) => sent.push([dx, dy]),
    schedule: (run) => {
      const id = setTimeout(run, FRAME)
      return () => clearTimeout(id)
    },
    onStart: () => events.push('start'),
    capture: (id) => events.push(`capture:${id}`)
  })
  return { c, sent, events }
}

const down = (c: ReturnType<typeof setup>['c'], x = 100, y = 100): void => c.press({ x, y, pointerId: 1 })
const move = (c: ReturnType<typeof setup>['c'], x: number, y: number, buttons = 1): void =>
  c.move({ x, y, buttons, pointerId: 1 })

describe('window drag controller', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a press that never leaves the dead zone is a click, never a drag', () => {
    const { c, sent, events } = setup()
    down(c)
    move(c, 103, 104)
    c.release()
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([])
    expect(events).toEqual([])
    expect(c.consumeClick()).toBe(false)
  })

  it('crossing the threshold starts the drag without a jump, then follows the pointer', () => {
    const { c, sent, events } = setup()
    down(c)
    move(c, 110, 110) // |dx|+|dy| = 20 >= 14: starts here, sends nothing for the dead-zone travel
    expect(events).toEqual(['start', 'capture:1'])
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([])
    move(c, 112, 111)
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([[2, 1]])
  })

  it('coalesces moves into one flush per frame and flushes the trailing delta when the pointer pauses', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 125, 100)
    move(c, 130, 102)
    expect(sent).toEqual([]) // nothing synchronous per pointermove
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([[10, 2]])
    vi.advanceTimersByTime(500) // pointer paused: nothing left to send, no stray timers
    expect(sent).toHaveLength(1)
    move(c, 131, 102) // a single late move still lands via its own trailing frame
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([
      [10, 2],
      [1, 0]
    ])
  })

  it('pointerup flushes buffered delta immediately and keeps the click swallow flag exactly once', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 124, 100)
    c.release()
    expect(sent).toEqual([[4, 0]])
    expect(c.consumeClick()).toBe(true)
    expect(c.consumeClick()).toBe(false)
  })

  it('a move with no button held ends the drag (missed pointerup) and sends nothing more', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 125, 100)
    move(c, 140, 100, 0)
    expect(sent).toEqual([[5, 0]])
    expect(c.state()).toBe('idle')
    move(c, 160, 100)
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([[5, 0]])
  })

  it('pointercancel mid-drag stops the drag, flushes, and leaves no stuck click swallow', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 126, 100)
    c.cancel()
    expect(sent).toEqual([[6, 0]])
    expect(c.state()).toBe('idle')
    expect(c.consumeClick()).toBe(false)
    move(c, 200, 100)
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)
  })

  it('lostpointercapture after a normal pointerup does not clear the swallow of the trailing click', () => {
    const { c } = setup()
    down(c)
    move(c, 130, 100)
    c.release()
    c.cancel() // lostpointercapture fires between pointerup and click
    expect(c.consumeClick()).toBe(true)
  })

  it('moves while idle (no press) are ignored', () => {
    const { c, sent } = setup()
    move(c, 500, 500)
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([])
  })

  it('a new press clears a stale drag flag', () => {
    const { c } = setup()
    down(c)
    move(c, 130, 100)
    c.release()
    down(c)
    c.release()
    expect(c.consumeClick()).toBe(false)
  })

  it('reset (any pointerdown, even on a control that never arms) clears a stale drag flag', () => {
    const { c } = setup()
    down(c)
    move(c, 130, 100)
    c.release()
    c.reset()
    expect(c.consumeClick()).toBe(false)
  })

  it('dragged() is the single read for both the swallow and the activate decision', () => {
    const { c } = setup()
    down(c)
    expect(c.dragged()).toBe(false)
    move(c, 130, 100)
    expect(c.dragged()).toBe(true)
  })
})
