import { describe, expect, it } from 'vitest'
import { createOcrCopyMemory } from './vision-fallback'

describe('createOcrCopyMemory: the sharper OCR copy of the last capture, main-only', () => {
  it('returns the copy for the exact frame it was remembered with, once', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    expect(memory.take('frame-a')).toBe('sharp-a')
    expect(memory.take('frame-a')).toBeUndefined()
  })

  it('does not return a copy for a different frame', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    expect(memory.take('frame-b')).toBeUndefined()
  })

  it('keeps one slot only: a newer capture replaces the older one', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    memory.remember('frame-b', 'sharp-b')
    expect(memory.take('frame-a')).toBeUndefined()
    expect(memory.take('frame-b')).toBe('sharp-b')
  })

  it('forgets after a minute, and on demand', () => {
    let t = 0
    const memory = createOcrCopyMemory({ now: () => t })
    memory.remember('frame-a', 'sharp-a')
    t = 61_000
    expect(memory.take('frame-a')).toBeUndefined()
    memory.remember('frame-c', 'sharp-c')
    memory.forget()
    expect(memory.take('frame-c')).toBeUndefined()
  })

  it('remembers nothing when there is no sharper copy', () => {
    const memory = createOcrCopyMemory({ now: () => 0 })
    memory.remember('frame-a', undefined)
    expect(memory.take('frame-a')).toBeUndefined()
    expect(memory.printOf('frame-a')).toBeUndefined()
  })

  it('remembers the capture-time luma print even when no second OCR copy was encoded', () => {
    let t = 1_000
    const memory = createOcrCopyMemory({ now: () => t })
    const print = { tiles: [{ bits: 7n, level: 12 }] }
    memory.remember('frame-a', undefined, print)
    expect(memory.printOf('frame-a')).toEqual(print)
    expect(memory.printOf('frame-b')).toBeUndefined()
    t = 62_000
    expect(memory.printOf('frame-a')).toBeUndefined()
  })
})
