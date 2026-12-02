import { describe, expect, it } from 'vitest'
import { createScreenRing, RING_BYTE_LIMIT, RING_LIMIT, type ScreenSnap } from './screen-ring'

function snap(n: number, text = `note ${n}`): ScreenSnap {
  return { text, capturedAt: n, confirmedAt: n, hash: n, windowId: 'w1' }
}

describe('screen ring', () => {
  it('keeps only the latest snapshots and only their text', () => {
    const ring = createScreenRing()
    for (let i = 1; i <= RING_LIMIT + 5; i++) ring.push(snap(i))
    expect(ring.recent()).toHaveLength(RING_LIMIT)
    expect(ring.latest()?.text).toBe(`note ${RING_LIMIT + 5}`)
    expect(ring.recent()[0]?.text).toBe('note 6')
    const dumped = JSON.stringify(ring.latest())
    expect(dumped).not.toContain('image')
    expect(dumped).not.toContain('PIXELS')
  })

  it('drops a smuggled image field and caps stored text at 256 KB', () => {
    const ring = createScreenRing()
    ring.push({ ...snap(1, 'a'.repeat(RING_BYTE_LIMIT + 50_000)), image: 'PIXELS' } as ScreenSnap)
    expect(ring.bytes()).toBeLessThanOrEqual(RING_BYTE_LIMIT)
    expect(JSON.stringify(ring.recent())).not.toContain('PIXELS')
    expect(ring.latest()?.text.length).toBeLessThanOrEqual(RING_BYTE_LIMIT)
  })

  it('bumps freshness without copying the text again, and clear drops everything', () => {
    const ring = createScreenRing()
    ring.push(snap(10, 'board notes'))
    ring.touch(20)
    expect(ring.latest()).toMatchObject({ text: 'board notes', confirmedAt: 20, capturedAt: 10 })
    expect(ring.recent()).toHaveLength(1)
    ring.clear()
    expect(ring.latest()).toBeNull()
    expect(ring.bytes()).toBe(0)
  })
})
