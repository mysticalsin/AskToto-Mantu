import { describe, expect, it } from 'vitest'
import { windowUserVisible } from './ui-sound-gate'

describe('ui sound gate', () => {
  it('stays silent until the first visibility probe', () => {
    expect(windowUserVisible()).toBe(false)
  })
})
