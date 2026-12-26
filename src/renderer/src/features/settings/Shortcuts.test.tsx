import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KeyChips, keyEventToAccelerator, splitDisplayAccelerator } from './Shortcuts'

function keyEvent(
  key: string,
  opts: { code?: string; ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}
) {
  return {
    key,
    code: opts.code,
    ctrlKey: !!opts.ctrl,
    metaKey: !!opts.meta,
    altKey: !!opts.alt,
    shiftKey: !!opts.shift
  } as never
}

describe('keyEventToAccelerator', () => {
  it('derives the letter from e.code for macOS Option+S instead of recording SS from ß', () => {
    expect(keyEventToAccelerator(keyEvent('ß', { code: 'KeyS', alt: true }), false)).toBe('Alt+S')
    expect(keyEventToAccelerator(keyEvent('ß', { code: 'KeyS', meta: true, alt: true }), false)).toBe(
      'CommandOrControl+Alt+S'
    )
  })

  it('derives letters and digits from e.code for macOS Option dead keys and shifted digits', () => {
    expect(keyEventToAccelerator(keyEvent('Dead', { code: 'KeyE', alt: true }), false)).toBe('Alt+E')
    expect(keyEventToAccelerator(keyEvent('¡', { code: 'Digit1', alt: true }), false)).toBe('Alt+1')
    expect(keyEventToAccelerator(keyEvent('!', { code: 'Digit1', ctrl: true, shift: true }), true)).toBe(
      'CommandOrControl+Shift+1'
    )
  })

  it('preserves literal + key recording', () => {
    expect(keyEventToAccelerator(keyEvent('+', { code: 'Equal', ctrl: true }), true)).toBe('CommandOrControl++')
  })
})

describe('KeyChips and splitDisplayAccelerator', () => {
  it('splits accelerators ending with a literal + into non-empty chips', () => {
    expect(splitDisplayAccelerator('Ctrl++')).toEqual(['Ctrl', '+'])
    expect(splitDisplayAccelerator('Ctrl+Shift++')).toEqual(['Ctrl', 'Shift', '+'])
    expect(splitDisplayAccelerator('⌘++')).toEqual(['⌘', '+'])
    expect(splitDisplayAccelerator('Ctrl+Shift+S')).toEqual(['Ctrl', 'Shift', 'S'])
  })

  it('renders CommandOrControl++ as two non-empty chips ending in +', () => {
    const html = renderToStaticMarkup(createElement(KeyChips, { accelerator: 'CommandOrControl++' }))
    const chips = [...html.matchAll(/<span class="inline-flex[^"]*">([^<]*)<\/span>/g)].map((m) => m[1])
    expect(chips).toHaveLength(2)
    expect(chips[1]).toBe('+')
    expect(chips.every((chip) => chip.length > 0)).toBe(true)
  })
})
