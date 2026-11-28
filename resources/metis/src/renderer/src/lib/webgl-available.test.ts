import { describe, expect, it } from 'vitest'
import { webglCanStart } from './webgl-available'

describe('webglCanStart', () => {
  it('is false when this process has no document, and it does not ask again', () => {
    expect(webglCanStart()).toBe(false)
    expect(webglCanStart()).toBe(false)
  })
})
