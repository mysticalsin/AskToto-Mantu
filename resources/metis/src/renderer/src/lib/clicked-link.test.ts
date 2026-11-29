import { describe, expect, it } from 'vitest'
import { clickedLinkHref } from './clicked-link'

const plain = {
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false
}

describe('clickedLinkHref', () => {
  it('returns the address of a plain click', () => {
    expect(clickedLinkHref({ ...plain, href: 'https://example.com/a' })).toBe('https://example.com/a')
    expect(clickedLinkHref({ ...plain, href: 'mailto:a@example.com' })).toBe('mailto:a@example.com')
  })

  it('leaves a modified click, a cancelled click, and an in-page link alone', () => {
    expect(clickedLinkHref({ ...plain, defaultPrevented: true, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, button: 1, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, ctrlKey: true, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, metaKey: true, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, shiftKey: true, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, altKey: true, href: 'https://example.com/a' })).toBeNull()
    expect(clickedLinkHref({ ...plain, href: '#section' })).toBeNull()
    expect(clickedLinkHref({ ...plain, href: null })).toBeNull()
    expect(clickedLinkHref({ ...plain, href: '' })).toBeNull()
  })
})
