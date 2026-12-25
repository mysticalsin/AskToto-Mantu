// The walk of the packaged app presses buttons that move. Here: a press beside a button is repeated, one on it never is.
import { describe, expect, it } from 'vitest'
import { aimAt, pressUntilOnIt } from './lib/walk-session.mjs'

/** A page with one button, which holds an icon, and the text beside it. */
function pageWith(label: string) {
  const icon = {}
  const button = {
    label,
    disabled: false,
    getClientRects: () => [1],
    getAttribute: () => button.label,
    contains: (target: unknown) => target === icon,
    scrollIntoView: () => {},
    getBoundingClientRect: () => ({ x: 680, y: 361, width: 20, height: 20 })
  }
  const window: { __landed?: boolean | null } = {}
  let onClick = (_event: { target: unknown }): void => {}
  const run = (expression: string): unknown =>
    new Function('document', 'window', 'addEventListener', `return ${expression}`)(
      { querySelectorAll: () => [button] },
      window,
      (_type: string, listener: typeof onClick) => {
        onClick = listener
      }
    )
  return { button, icon, window, run, click: (target: unknown) => onClick({ target }) }
}

describe('a press on a button that can move', () => {
  it('is repeated when it landed beside the button, and only then', async () => {
    const presses = async (landings: (boolean | null | undefined)[]) => {
      let done = 0
      const beside = await pressUntilOnIt(
        async () => {
          done++
        },
        async () => landings[done - 1]
      )
      return { done, beside }
    }
    expect(await presses([false, true])).toEqual({ done: 2, beside: 1 })
    expect(await presses([false, false, false, true])).toEqual({ done: 3, beside: 3 })
    // On the button: a second press would hide that the app ignored the first.
    expect(await presses([true, true])).toEqual({ done: 1, beside: 0 })
    // The page did not say, for one because the press ended it: a second press could undo the first.
    expect(await presses([null, true])).toEqual({ done: 1, beside: 0 })
    expect(await presses([undefined, true])).toEqual({ done: 1, beside: 0 })
  })

  it('tells a click on the button from one beside it', () => {
    const page = pageWith('Stop meeting')
    expect(page.run(aimAt('Stop meeting'))).toEqual([690, 371])
    expect(page.window.__landed).toBeNull()
    page.click('a line of the transcript')
    expect(page.window.__landed).toBe(false)

    page.run(aimAt('Stop meeting'))
    // The click can change the label before anybody asks.
    page.button.label = 'Start listening'
    page.click(page.icon)
    expect(page.window.__landed).toBe(true)
    expect(page.run(aimAt('Stop meeting'))).toBeNull()
  })
})
