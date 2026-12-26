import { describe, expect, it } from 'vitest'
import { OVERLAY_VISIBILITY_IPC, parseOverlayVisibility } from './overlay-visibility-ipc'

describe('overlay visibility contract', () => {
  it('names one push channel, outside ipc.ts', () => {
    expect(OVERLAY_VISIBILITY_IPC).toEqual({ changed: 'overlay:visibility' })
  })

  it('accepts exactly { visible: boolean, seq: non-negative integer }', () => {
    expect(parseOverlayVisibility({ visible: false, seq: 3 })).toEqual({ visible: false, seq: 3 })
    expect(parseOverlayVisibility({ visible: true, seq: 0 })).toEqual({ visible: true, seq: 0 })
  })

  it('drops anything else', () => {
    for (const raw of [
      null,
      undefined,
      true,
      'hidden',
      [],
      { visible: 'false', seq: 1 },
      { visible: false },
      { visible: false, seq: -1 },
      { visible: false, seq: 1.5 },
      { visible: false, seq: Number.NaN },
      { visible: false, seq: 1, extra: 'x' }
    ]) {
      expect(parseOverlayVisibility(raw)).toBeNull()
    }
  })
})
