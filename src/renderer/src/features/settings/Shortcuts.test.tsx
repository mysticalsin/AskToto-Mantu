import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { installDocument, type MiniNode } from '../../test-helpers/brain-record-share-dom'
import { KeyChips, keyEventToAccelerator, Shortcuts, splitDisplayAccelerator } from './Shortcuts'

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

function find(node: MiniNode, match: (n: MiniNode) => boolean): MiniNode | null {
  if (match(node)) return node
  for (const child of node.childNodes) {
    const hit = find(child, match)
    if (hit) return hit
  }
  return null
}

describe('recording a shortcut', () => {
  it('says why Shift with a letter is not taken, saves nothing and keeps recording', async () => {
    const doc = installDocument()
    Object.assign(window, { toto: { getShortcutFailures: async () => [] } })
    const patch = vi.fn()
    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)
    const settings = { shortcuts: {}, managedKeys: [] } as unknown as PublicSettings
    await act(async () => root.render(createElement(Shortcuts, { settings, patch })))
    const labelled = (label: string) => find(host, (n) => n.getAttribute('aria-label') === label)
    await act(async () => labelled('Edit Open settings shortcut')!.click())
    await act(async () => labelled('Open settings shortcut')!.press('A', { code: 'KeyA', shiftKey: true }))

    expect(host.textContent).toContain('ordinary typing')
    expect(patch).not.toHaveBeenCalled()
    expect(labelled('Open settings shortcut')).not.toBeNull()

    // A later key that makes no shortcut by itself must not leave the sentence about Shift standing.
    await act(async () => labelled('Open settings shortcut')!.press('g', { code: 'KeyG' }))
    expect(host.textContent).not.toContain('ordinary typing')
    expect(patch).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})
