import { describe, expect, it } from 'vitest'
import { contextDocSize } from './PersonalizeModes'

describe('context document size', () => {
  it('shows a short file as characters, not 0.0k', () => {
    expect(contextDocSize(0)).toBe('0 characters')
    expect(contextDocSize(1)).toBe('1 character')
    expect(contextDocSize(13)).toBe('13 characters')
    expect(contextDocSize(999)).toBe('999 characters')
  })

  it('keeps the compact form once the file reaches a thousand characters', () => {
    expect(contextDocSize(1000)).toBe('1.0k chars')
    expect(contextDocSize(1500)).toBe('1.5k chars')
  })
})
