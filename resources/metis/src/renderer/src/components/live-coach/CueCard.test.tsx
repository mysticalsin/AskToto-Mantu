import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CoachCue } from '@shared/live-coach/types'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { CueCard } from './CueCard'

const cue: CoachCue = {
  id: 'pace:share:1',
  type: 'pace',
  key: 'pace:share:1',
  text: 'You are doing most of the talking. Hand over with a question.',
  createdAtMs: 0,
  evidenceT: null,
  priority: 40
}

function setup() {
  const onDone = vi.fn()
  const onNotUseful = vi.fn()
  const root = CueCard({ cue, onDone, onNotUseful }) as unknown as El
  const buttons = elementsOf(root).filter((e) => e.type === 'button')
  const button = (name: string): El => {
    const found = buttons.find((b) => textOf(b).trim() === name)
    expect(found, `a button named ${name}`).toBeDefined()
    return found as El
  }
  const key = (name: string, onButton = false): void => {
    const target = onButton ? button('Done') : root
    expect(typeof root.props.onKeyDown).toBe('function')
    root.props.onKeyDown({
      key: name,
      target,
      currentTarget: root,
      preventDefault: () => {},
      stopPropagation: () => {}
    })
  }
  return { root, button, key, onDone, onNotUseful }
}

describe('CueCard', () => {
  it('renders the cue text once', () => {
    const html = renderToStaticMarkup(createElement(CueCard, { cue, onDone: () => {}, onNotUseful: () => {} }))
    expect(html.split(cue.text).length - 1).toBe(1)
  })

  it('is a polite status region the keyboard can reach', () => {
    const { root } = setup()
    expect(root.props.role).toBe('status')
    expect(root.props['aria-live']).toBe('polite')
    expect(root.props.tabIndex).toBe(0)
  })

  it('has real buttons named Done and Not useful', () => {
    const { button } = setup()
    expect(button('Done').props.type).toBe('button')
    expect(button('Not useful').props.type).toBe('button')
  })

  it('calls the right handler once per click', () => {
    const { button, onDone, onNotUseful } = setup()
    button('Done').props.onClick()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onNotUseful).not.toHaveBeenCalled()
    button('Not useful').props.onClick()
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('treats Escape on the card as Not useful', () => {
    const { key, onNotUseful, onDone } = setup()
    key('Escape')
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
  })

  it('treats Enter on the card as Done', () => {
    const { key, onNotUseful, onDone } = setup()
    key('Enter')
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onNotUseful).not.toHaveBeenCalled()
  })

  it('does not double-fire when Enter is pressed on a button inside the card', () => {
    const { key, onDone, onNotUseful } = setup()
    key('Enter', true)
    expect(onDone).not.toHaveBeenCalled()
    expect(onNotUseful).not.toHaveBeenCalled()
  })

  it('ignores other keys', () => {
    const { key, onDone, onNotUseful } = setup()
    key('a')
    expect(onDone).not.toHaveBeenCalled()
    expect(onNotUseful).not.toHaveBeenCalled()
  })
})
