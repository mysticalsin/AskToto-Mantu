import { describe, expect, it } from 'vitest'
import { createOrbPositionMemory, shouldParkHideLayoutOnBlur } from './orb-position-memory'

describe('MET-006: createOrbPositionMemory', () => {
  const displays = [
    { id: 1, workArea: { x: 0, y: 25, width: 1512, height: 957 } },
    { id: 2, workArea: { x: 1512, y: 0, width: 2560, height: 1415 } },
    { id: 3, workArea: { x: -1920, y: 0, width: 1920, height: 1055 } }
  ]

  it('restores dragged orb coordinates on display 2 across expand -> collapse', () => {
    const mem = createOrbPositionMemory()
    mem.record(3980, 1200, 2)
    expect(mem.restore(displays, 51, 51)).toEqual({ x: 3980, y: 1200, displayId: 2 })
  })

  it('brings the globe back flush against an edge, where a drag is allowed to leave it', () => {
    // The 51px window keeps a 5px shadow margin around the globe, which may hang past the work area.
    const mem = createOrbPositionMemory()
    mem.record(-5, 20, 1)
    expect(mem.restore(displays, 51, 51)).toEqual({ x: -5, y: 20, displayId: 1 })
    mem.record(1466, 936, 1)
    expect(mem.restore(displays, 51, 51)).toEqual({ x: 1466, y: 936, displayId: 1 })
  })

  it('clamps restored orb coordinates inside the saved display workArea on negative-X display 3', () => {
    const mem = createOrbPositionMemory()
    mem.record(-1918, 1040, 3)
    expect(mem.restore(displays, 51, 51)).toEqual({
      x: -1918,
      y: 1009,
      displayId: 3
    })
  })

  it('returns null after clear() or when the saved display disconnects', () => {
    const mem = createOrbPositionMemory()
    mem.record(3980, 1200, 2)
    expect(mem.restore([displays[0]], 51, 51)).toBeNull()
    mem.clear()
    expect(mem.restore(displays, 51, 51)).toBeNull()
  })
})

describe('MET-005: shouldParkHideLayoutOnBlur', () => {
  it('parks a revealed hide-layout overlay on outside click when idle', () => {
    expect(
      shouldParkHideLayoutOnBlur({
        layout: 'hide',
        islandResting: false,
        settingsOpen: false,
        exclusiveStage: false,
        listening: false,
        minimized: false
      })
    ).toBe(true)
  })

  it('parks a revealed Pill on outside click too: the set-up promises a small pill, not a bar that stays', () => {
    expect(
      shouldParkHideLayoutOnBlur({
        layout: 'island',
        islandResting: false,
        settingsOpen: false,
        exclusiveStage: false,
        listening: false,
        minimized: false
      })
    ).toBe(true)
  })

  it('does not park while listening, in bar layout, or in settings', () => {
    expect(
      shouldParkHideLayoutOnBlur({
        layout: 'hide',
        islandResting: false,
        settingsOpen: false,
        exclusiveStage: false,
        listening: true,
        minimized: false
      })
    ).toBe(false)
    expect(
      shouldParkHideLayoutOnBlur({
        layout: 'bar',
        islandResting: false,
        settingsOpen: false,
        exclusiveStage: false,
        listening: false,
        minimized: false
      })
    ).toBe(false)
    expect(
      shouldParkHideLayoutOnBlur({
        layout: 'hide',
        islandResting: false,
        settingsOpen: true,
        exclusiveStage: false,
        listening: false,
        minimized: false
      })
    ).toBe(false)
  })
})
