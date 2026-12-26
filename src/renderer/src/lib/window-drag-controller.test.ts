import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWindowDragController } from './window-drag-controller'

const FRAME = 16

function setup(deadZonePx = 8) {
  const sent: Array<[number, number]> = []
  const events: string[] = []
  const order: string[] = []
  const c = createWindowDragController({
    deadZonePx: () => deadZonePx,
    send: (dx, dy) => {
      sent.push([dx, dy])
      order.push(`move:${dx},${dy}`)
    },
    onEnd: () => order.push('end'),
    schedule: (run) => {
      const id = setTimeout(run, FRAME)
      return () => clearTimeout(id)
    },
    onStart: () => events.push('start'),
    capture: (id) => events.push(`capture:${id}`)
  })
  return { c, sent, events, order }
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
    move(c, 101, 101)
    c.release()
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([])
    expect(events).toEqual([])
    expect(c.consumeClick()).toBe(false)
  })

  it('crossing the threshold applies the full accumulated delta, so the window stays under the grab point', () => {
    const { c, sent, events } = setup()
    down(c)
    move(c, 106, 102) // 6+2 = 8 reaches the dead zone: the drag starts here
    expect(events).toEqual(['start', 'capture:1'])
    move(c, 120, 100)
    c.release()
    const sum = sent.reduce((acc, [dx, dy]) => [acc[0] + dx, acc[1] + dy], [0, 0])
    expect(sum).toEqual([20, 0]) // window moved exactly as far as the pointer: nothing lost to the dead zone
  })

  it('a 20px move sums to exactly 20px of window movement', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 108, 100)
    vi.advanceTimersByTime(FRAME)
    move(c, 120, 100)
    vi.advanceTimersByTime(FRAME)
    expect(sent.reduce((n, [dx]) => n + dx, 0)).toBe(20)
  })

  it('a 2px wobble is still a click', () => {
    const { c, sent, events } = setup()
    down(c)
    move(c, 101, 101)
    move(c, 102, 100)
    c.release()
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([])
    expect(events).toEqual([])
    expect(c.consumeClick()).toBe(false)
  })

  it('coalesces moves into one flush per frame and flushes the trailing delta when the pointer pauses', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 125, 100)
    move(c, 130, 102)
    expect(sent).toEqual([]) // nothing synchronous per pointermove
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([[30, 2]])
    vi.advanceTimersByTime(500) // pointer paused: nothing left to send, no stray timers
    expect(sent).toHaveLength(1)
    move(c, 131, 102) // a single late move still lands via its own trailing frame
    vi.advanceTimersByTime(FRAME)
    expect(sent).toEqual([
      [30, 2],
      [1, 0]
    ])
  })

  it('pointerup flushes buffered delta immediately and keeps the click swallow flag exactly once', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 124, 100)
    c.release()
    expect(sent).toEqual([[24, 0]])
    expect(c.consumeClick()).toBe(true)
    expect(c.consumeClick()).toBe(false)
  })

  it('a move with no button held ends the drag (missed pointerup) and sends nothing more', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 125, 100)
    move(c, 140, 100, 0)
    expect(sent).toEqual([[25, 0]])
    move(c, 160, 100)
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([[25, 0]])
  })

  it('pointercancel mid-drag stops the drag, flushes, and leaves no stuck click swallow', () => {
    const { c, sent } = setup()
    down(c)
    move(c, 120, 100)
    move(c, 126, 100)
    c.cancel()
    expect(sent).toEqual([[26, 0]])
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

  it('a drag end follows the final flush on the same pipe, exactly once, whichever path ends it', () => {
    const paths: Array<[string, (c: ReturnType<typeof setup>['c']) => void]> = [
      ['pointerup', (c) => c.release()],
      ['pointercancel/blur', (c) => c.cancel()],
      ['buttons-up move', (c) => move(c, 140, 100, 0)]
    ]
    for (const [name, endIt] of paths) {
      const { c, order } = setup()
      down(c)
      move(c, 120, 100)
      move(c, 125, 100) // buffered, not yet flushed
      endIt(c)
      c.release() // a trailing lostpointercapture/pointerup must not end it twice
      c.cancel()
      expect(order, name).toEqual(['move:25,0', 'end'])
    }
  })

  it('a click (never crossed the dead zone) sends no drag end', () => {
    const { c, order } = setup()
    down(c)
    move(c, 102, 101)
    c.release()
    vi.advanceTimersByTime(100)
    expect(order).toEqual([])
  })

  it('a move after the end sends nothing', () => {
    const { c, order } = setup()
    down(c)
    move(c, 130, 100)
    c.release()
    move(c, 200, 100)
    vi.advanceTimersByTime(100)
    expect(order).toEqual(['move:30,0', 'end'])
  })
})
