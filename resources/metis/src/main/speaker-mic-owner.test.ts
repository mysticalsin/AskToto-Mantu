import { describe, expect, it, vi } from 'vitest'
import {
  createMicOwnerTracker,
  ownerChangeRelabel,
  type ActiveSystemVoice,
  type OwnerChange
} from './speaker-mic-owner'

/** One voice per axis, so two different axes are far apart and one axis is always the same voice. */
function voice(axis: number): Float32Array {
  const v = new Float32Array(8)
  v[axis] = 1
  v[7] = 0.1
  return v
}

const FIVE_SECONDS = 5_000

function makeTracker(over: { roomLabel?: (e: Float32Array) => string } = {}) {
  const clock = { at: 1_000_000 }
  const fixed: OwnerChange[] = []
  const tracker = createMicOwnerTracker({
    threshold: 0.5,
    bleedThreshold: 0.7,
    activeMs: 10_000,
    now: () => clock.at,
    ...over
  })
  tracker.onOwnerFixed((change) => fixed.push(change))
  const hear = (axis: number, ownerPrint: Float32Array | null = null, active: ActiveSystemVoice[] = []) => {
    clock.at += 1_000
    return tracker.observe(voice(axis), FIVE_SECONDS, active, ownerPrint)
  }
  return { tracker, hear, clock, fixed }
}

describe('owner change relabel', () => {
  it('moves the room voice to the owner and the owner lines to the new room label', () => {
    expect(ownerChangeRelabel({ toOwner: 'Speaker 2', former: 'Speaker 3' }, 'Tony')).toEqual({
      'Speaker 2': 'Tony',
      '': 'Speaker 3',
      Tony: 'Speaker 3'
    })
  })

  it('moves only the owner lines when nobody takes over, and only the room voice when nobody held the role', () => {
    expect(ownerChangeRelabel({ toOwner: null, former: 'Speaker 1' }, 'You')).toEqual({
      '': 'Speaker 1',
      You: 'Speaker 1'
    })
    expect(ownerChangeRelabel({ toOwner: 'Speaker 1', former: null }, 'You')).toEqual({ 'Speaker 1': 'You' })
  })
})

describe('mic owner tracker', () => {
  it('no voiceprint: the dominant mic cluster is the owner', () => {
    const { tracker, hear } = makeTracker()
    for (let i = 0; i < 6; i++) expect(hear(0)).toEqual({ kind: 'owner' })
    expect(tracker.ownerConfirmed()).toBe(true)
    expect(tracker.ownerWindows()).toHaveLength(6)
  })

  it('a second same-room voice on the mic gets Speaker N, never the owner', () => {
    const { tracker, hear } = makeTracker()
    for (let i = 0; i < 5; i++) hear(0)
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(hear(0)).toEqual({ kind: 'owner' })
    expect(tracker.ownerConfirmed()).toBe(false)
  })

  it('first mic speaker with less total speech is relabelled Speaker N once the owner is fixed', () => {
    const { tracker, hear, fixed } = makeTracker()
    expect(hear(0)).toEqual({ kind: 'owner' }) // provisional: the first voice
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(fixed).toEqual([])
    expect(hear(1)).toEqual({ kind: 'owner' }) // 20 s of speech reached: the voice that spoke most is the owner
    expect(fixed).toEqual([{ toOwner: 'Speaker 1', former: 'Speaker 2' }])
    expect(hear(0)).toEqual({ kind: 'room', label: 'Speaker 2' })
    expect(tracker.ownerEmbeddings().length).toBeGreaterThan(0)
  })

  it('same-room-3 with an owner print labels the owner from the print, not dominance', () => {
    const { tracker, hear, fixed } = makeTracker()
    const print = voice(0)
    expect(hear(1)).toEqual({ kind: 'owner' }) // provisional, before the print is heard
    expect(hear(0, print)).toEqual({ kind: 'owner' })
    expect(fixed).toEqual([{ toOwner: null, former: 'Speaker 1' }])
    for (let i = 0; i < 6; i++) expect(hear(1, print)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(hear(2, print)).toEqual({ kind: 'room', label: 'Speaker 2' })
    expect(hear(0, print)).toEqual({ kind: 'owner' })
    expect(tracker.ownerConfirmed()).toBe(false)
  })

  it('mic window matching an active system cluster is bleed and creates no room voice', () => {
    const roomLabel = vi.fn(() => 'Speaker 9')
    const { hear, clock } = makeTracker({ roomLabel })
    for (let i = 0; i < 5; i++) hear(0)
    const playing: ActiveSystemVoice[] = [{ label: 'Speaker 1', centroid: voice(3), lastAt: clock.at }]
    expect(hear(3, null, playing)).toEqual({ kind: 'bleed' })
    expect(roomLabel).not.toHaveBeenCalled()
    // A voice that has not played for a while is not bleed: it is someone in the room.
    const stale: ActiveSystemVoice[] = [{ label: 'Speaker 1', centroid: voice(3), lastAt: clock.at - 60_000 }]
    expect(hear(3, null, stale)).toEqual({ kind: 'room', label: 'Speaker 9' })
    expect(roomLabel).toHaveBeenCalledTimes(1)
  })

  it('confirms the owner when one voice holds 90% of the mic speech, or on This is me', () => {
    const solo = makeTracker()
    for (let i = 0; i < 9; i++) solo.hear(0)
    solo.hear(1)
    expect(solo.tracker.ownerConfirmed()).toBe(true)

    const shared = makeTracker()
    for (let i = 0; i < 6; i++) shared.hear(0)
    for (let i = 0; i < 4; i++) shared.hear(1)
    expect(shared.tracker.ownerConfirmed()).toBe(false)
    expect(shared.tracker.ownerWindows()).toBeNull()
    expect(shared.tracker.setOwner('owner')).toBeNull()
    expect(shared.tracker.ownerConfirmed()).toBe(true)
    expect(shared.tracker.ownerWindows()).toHaveLength(6)
  })

  it('needs at least three windows of the owner before they can be learned', () => {
    const { tracker, hear } = makeTracker()
    hear(0)
    hear(0)
    expect(tracker.ownerConfirmed()).toBe(true)
    expect(tracker.ownerWindows()).toBeNull()
    hear(0)
    expect(tracker.ownerWindows()).toHaveLength(3)
  })

  it('This is me on a room voice swaps the owner and that voice', () => {
    const { tracker, hear } = makeTracker()
    for (let i = 0; i < 5; i++) hear(0)
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(tracker.setOwner('Speaker 1')).toEqual({ toOwner: 'Speaker 1', former: 'Speaker 2' })
    expect(tracker.ownerConfirmed()).toBe(true)
    expect(hear(1)).toEqual({ kind: 'owner' })
    expect(hear(0)).toEqual({ kind: 'room', label: 'Speaker 2' })
    expect(tracker.setOwner('Speaker 9')).toBeNull()
  })

  it('Not me turns the owner into a room voice and hands the role to the next voice', () => {
    const { tracker, hear } = makeTracker()
    for (let i = 0; i < 5; i++) hear(0)
    expect(hear(1)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(tracker.notOwner()).toEqual({ toOwner: 'Speaker 1', former: 'Speaker 2' })
    expect(hear(0)).toEqual({ kind: 'room', label: 'Speaker 2' })
    expect(hear(1)).toEqual({ kind: 'owner' })
  })

  it('Not me with nobody else on the mic leaves no owner until someone new speaks', () => {
    const { tracker, hear } = makeTracker()
    for (let i = 0; i < 5; i++) hear(0)
    expect(tracker.notOwner()).toEqual({ toOwner: null, former: 'Speaker 1' })
    expect(hear(0)).toEqual({ kind: 'room', label: 'Speaker 1' })
    expect(hear(2)).toEqual({ kind: 'owner' })
    expect(createMicOwnerTracker({ threshold: 0.5, bleedThreshold: 0.7, activeMs: 1, now: () => 0 }).notOwner()).toBeNull()
  })
})
