import { describe, expect, it } from 'vitest'
import { createStartDenialTracker } from './meeting-start-denial'

describe('createStartDenialTracker', () => {
  it('remembers a missing gesture until the next accepted start', () => {
    const tracker = createStartDenialTracker()
    expect(tracker.last()).toBeNull()
    tracker.note(false)
    expect(tracker.last()).toBe('no-gesture')
    tracker.note(true)
    expect(tracker.last()).toBeNull()
  })
})
