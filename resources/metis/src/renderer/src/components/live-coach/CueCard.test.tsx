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
  chip: 'Hand over',
  say: 'What is your take on this?',
  why: 'You are doing most of the talking.',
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
    const target = onButton ? button('Used it') : root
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
  it('renders the say line, the why and the chip once each', () => {
    const html = renderToStaticMarkup(createElement(CueCard, { cue, onDone: () => {}, onNotUseful: () => {} }))
    for (const part of [cue.say, cue.why, cue.chip]) expect(html.split(part).length - 1, part).toBe(1)
  })

  it('is a polite status region the keyboard can reach', () => {
    const { root } = setup()
    expect(root.props.role).toBe('status')
    expect(root.props['aria-live']).toBe('polite')
    expect(root.props.tabIndex).toBe(0)
  })

  it('has real buttons named Used it and Skip', () => {
    const { button } = setup()
    expect(button('Used it').props.type).toBe('button')
    expect(button('Skip').props.type).toBe('button')
  })

  it('calls the right handler once per click', () => {
    const { button, onDone, onNotUseful } = setup()
    button('Used it').props.onClick()
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onNotUseful).not.toHaveBeenCalled()
    button('Skip').props.onClick()
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('treats Escape on the card as Skip', () => {
    const { key, onNotUseful, onDone } = setup()
    key('Escape')
    expect(onNotUseful).toHaveBeenCalledTimes(1)
    expect(onDone).not.toHaveBeenCalled()
  })

  it('keeps Escape on the card from reaching any other Escape handler', () => {
    const { root } = setup()
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    root.props.onKeyDown({ key: 'Escape', target: root, currentTarget: root, preventDefault, stopPropagation })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
  })

  it('treats Enter on the card as Used it', () => {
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
