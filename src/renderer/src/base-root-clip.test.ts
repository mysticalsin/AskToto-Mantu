import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The overlay window is sized to its content and must never scroll. `overflow: hidden` still leaves #root a
// scroll container, so focusing a menu item that sits below the 140 px bar scrolled #root and made the whole
// bar jump for a frame. `overflow: clip` is not a scroll container, so focus() cannot scroll it.
const base = readFileSync(new URL('./styles/base.css', import.meta.url), 'utf8')

// Last rule matching the selector, since the later rule wins the cascade.
function rule(selector: RegExp): string {
  const matches = [...base.matchAll(new RegExp(selector.source, 'gm'))]
  const match = matches[matches.length - 1]
  if (!match) throw new Error(`rule not found: ${selector}`)
  return base.slice(match.index, base.indexOf('}', match.index))
}

describe('base.css root scrolling', () => {
  it('makes #root overflow: clip so focus cannot scroll the overlay window', () => {
    const root = rule(/^#root\s*\{/)
    expect(root).toMatch(/overflow:\s*clip\s*;/)
    expect(root).not.toMatch(/overflow:\s*hidden/)
  })

  it('keeps html and body unscrollable', () => {
    expect(rule(/^html,\s*body,\s*#root\s*\{/)).toMatch(/overflow:\s*hidden\s*;/)
  })
})
