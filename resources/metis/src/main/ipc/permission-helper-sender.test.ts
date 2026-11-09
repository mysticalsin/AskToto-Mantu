import { describe, expect, it } from 'vitest'
import { isHelperTopFrame } from './permission-helper-sender'

const contents = (url = 'file:///app/permission-helper.html') => ({ getURL: () => url })

describe('isHelperTopFrame (S-10)', () => {
  it('accepts the helper top frame at its current URL', () => {
    const c = contents()
    expect(isHelperTopFrame({ sender: c, senderFrame: { parent: null, url: c.getURL() } }, c)).toBe(true)
  })
  it('refuses another WebContents, or none open', () => {
    const c = contents()
    expect(isHelperTopFrame({ sender: contents(), senderFrame: { parent: null, url: c.getURL() } }, c)).toBe(false)
    expect(isHelperTopFrame({ sender: c, senderFrame: { parent: null, url: c.getURL() } }, null)).toBe(false)
  })
  it('refuses a subframe, a missing frame, and a frame URL that is not the page', () => {
    const c = contents()
    expect(isHelperTopFrame({ sender: c, senderFrame: { parent: {}, url: c.getURL() } }, c)).toBe(false)
    expect(isHelperTopFrame({ sender: c, senderFrame: null }, c)).toBe(false)
    expect(isHelperTopFrame({ sender: c }, c)).toBe(false)
    expect(isHelperTopFrame({ sender: c, senderFrame: { parent: null, url: 'https://evil.example/' } }, c)).toBe(false)
  })
})
