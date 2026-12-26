import { describe, expect, it } from 'vitest'
import { afterUpdateError } from './update-ready'

describe('a download that failed', () => {
  it('does not leave the toast on downloading', () => {
    expect(afterUpdateError({ open: true, available: false, percent: 40 })).toEqual({ open: false })
  })
  it('keeps a ready or offered update', () => {
    const ready = { open: true, available: false, version: '2.22.0' }
    expect(afterUpdateError(ready)).toBe(ready)
  })
})
