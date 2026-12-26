import { describe, expect, it } from 'vitest'
import { commandLinePlace } from './CommandProposalHost'

describe('where the one-line notice sits', () => {
  it('has a row of its own under the full bar and lies on top elsewhere', () => {
    expect(commandLinePlace(true)).toBe('order-last')
    expect(commandLinePlace(false)).toContain('absolute')
  })
})
