import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MantuLogo } from './MantuLogo'

describe('MantuLogo single-line centered tagline', () => {
  it.each([140, 148, 190])('keeps the tagline on a single unwrapped line at size=%d', (size) => {
    const html = renderToStaticMarkup(createElement(MantuLogo, { size, tagline: true }))
    // Outer flex container must NOT constrain width to `size`, while inner mark clip box keeps `width:${size}px`
    expect(html).toMatch(/^<div class="flex select-none flex-col items-center"><div style="width:\d+px;height:/)
    expect(html).toContain(`width:${size}px`)
    expect(html).toContain('whitespace-nowrap')
    expect(html).toContain('Audacious ideas, Delivered beyond')
  })
})
