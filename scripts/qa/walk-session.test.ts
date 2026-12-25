// The walk of the packaged app presses buttons that move. Here: a press is repeated when the button had moved away
// before the click arrived, and never when it still stood there.
import { describe, expect, it } from 'vitest'
import { aimAt, pressWhereItIs } from './lib/walk-session.mjs'

/** A page with one button of 20 by 20 pixels. */
function pageWith(label: string) {
  const button = {
    label,
    top: 361,
    disabled: false,
    isConnected: true,
    getClientRects: () => [1],
    getAttribute: () => button.label,
    scrollIntoView: () => {},
    getBoundingClientRect: () => ({
      x: 680,
      y: button.top,
      width: 20,
      height: 20,
      left: 680,
      right: 700,
      top: button.top,
      bottom: button.top + 20
    })
  }
  const window: { __moved?: boolean | null } = {}
  let onClick = (_event: { clientX: number; clientY: number }): void => {}
  const run = (expression: string): unknown =>
    new Function('document', 'window', 'addEventListener', `return ${expression}`)(
      { querySelectorAll: () => [button] },
      window,
      (_type: string, listener: typeof onClick) => {
        onClick = listener
      }
    )
  return { button, window, run, click: (clientX: number, clientY: number) => onClick({ clientX, clientY }) }
}

describe('a press on a button that can move', () => {
  it('is repeated when the button had moved away, and only then', async () => {
    let done = 0
    const press = (moved: (boolean | null | undefined)[]): Promise<number> => {
      done = 0
      return pressWhereItIs(
        'Stop meeting',
        async () => {
          done++
        },
        async () => moved[done - 1]
      )
    }
    expect([await press([true, false]), done]).toEqual([1, 2])
    // It stood still: a second press would hide that the app ignored the first.
    expect([await press([false, false]), done]).toEqual([0, 1])
    // The page did not say, for one because the press ended it: a second press could undo the first.
    expect([await press([null, false]), done]).toEqual([0, 1])
    expect([await press([undefined, false]), done]).toEqual([0, 1])
    await expect(press([true, true, true, false])).rejects.toThrow('"Stop meeting" had moved away')
    expect(done).toBe(3)
  })

  it('the page tells a button that moved from one that stands still', () => {
    const { button, window, run, click } = pageWith('Stop meeting')
    expect(run(aimAt('Stop meeting'))).toEqual([690, 371])
    expect(window.__moved).toBeNull()
    button.top = 427
    click(690, 371)
    expect(window.__moved).toBe(true)

    // Pressed where it is, whatever lies over it and whatever the click makes of its label.
    expect(run(aimAt('Stop meeting'))).toEqual([690, 437])
    button.label = 'Start listening'
    click(690, 437)
    expect(window.__moved).toBe(false)

    // Gone, not moved: there is nothing to press again.
    button.label = 'Stop meeting'
    run(aimAt('Stop meeting'))
    button.isConnected = false
    button.label = 'Start listening'
    click(690, 437)
    expect(window.__moved).toBe(false)
  })
})
