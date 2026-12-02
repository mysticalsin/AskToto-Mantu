import { describe, expect, it } from 'vitest'
import {
  COACH_SHOWCASE_CLIPS,
  COACH_SHOWCASE_NOTE,
  coachShowcaseAt,
  coachShowcaseStep
} from './coach-showcase'

describe('coach showcase clips (OVERLAY-AC-22)', () => {
  it('opens on the first example and will not step backward', () => {
    const frame = coachShowcaseAt(0)
    expect(frame.heading).toBe(`Clip 1 of ${COACH_SHOWCASE_CLIPS.length}`)
    expect(frame.clip).toBe(COACH_SHOWCASE_CLIPS[0])
    expect(frame.hasPrevious).toBe(false)
    expect(frame.hasNext).toBe(true)
    expect(coachShowcaseStep(0, -1)).toBe(0)
  })

  it('labels each clip with the chip and does not explain it (OVERLAY-AC-22)', () => {
    expect(COACH_SHOWCASE_CLIPS.length).toBeGreaterThan(1)
    for (const clip of COACH_SHOWCASE_CLIPS) {
      expect(clip).not.toHaveProperty('why')
      expect(clip.chip.endsWith('.')).toBe(false)
      expect(clip.chip.trim().length).toBeGreaterThan(0)
      expect(clip.say.trim().length).toBeGreaterThan(0)
      expect(clip.say).not.toMatch(/Example of /)
      expect(clip.id.trim().length).toBeGreaterThan(0)
    }
    const ids = COACH_SHOWCASE_CLIPS.map((clip) => clip.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('steps one clip at a time and stops on the last', () => {
    const last = COACH_SHOWCASE_CLIPS.length - 1
    expect(coachShowcaseAt(coachShowcaseStep(0, 1)).clip).toBe(COACH_SHOWCASE_CLIPS[1])
    expect(coachShowcaseAt(last).hasNext).toBe(false)
    expect(coachShowcaseAt(last).hasPrevious).toBe(true)
    expect(coachShowcaseStep(last, 1)).toBe(last)
    expect(coachShowcaseStep(last + 4, 1)).toBe(last)
    expect(coachShowcaseStep(last, -1)).toBe(last - 1)
  })

  it('clamps empty, non-finite, fractional, and past-the-end indexes', () => {
    const last = COACH_SHOWCASE_CLIPS.length - 1
    const malformed = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.2, 0.9]
    for (const index of malformed) {
      expect(coachShowcaseAt(index).index).toBe(0)
      expect(coachShowcaseStep(index, -1)).toBe(0)
    }
    expect(coachShowcaseAt(1.9).index).toBe(1)
    expect(coachShowcaseAt(1.9).clip).toBe(COACH_SHOWCASE_CLIPS[1])
    expect(coachShowcaseAt(last + 20).index).toBe(last)
    expect(coachShowcaseStep(Number.NaN, 1)).toBe(1)
    expect(coachShowcaseAt(undefined as unknown as number).index).toBe(0)
    expect(coachShowcaseAt('' as unknown as number).index).toBe(0)
    expect(coachShowcaseAt('nope' as unknown as number).index).toBe(0)
  })

  it('uses the example disclaimer on every frame', () => {
    expect(COACH_SHOWCASE_NOTE).toBe('Example clip. Not from a live call.')
    expect(coachShowcaseAt(0).heading.startsWith('Clip 1 of ')).toBe(true)
    expect(coachShowcaseAt(COACH_SHOWCASE_CLIPS.length).clip.say).toBe(
      COACH_SHOWCASE_CLIPS[COACH_SHOWCASE_CLIPS.length - 1].say
    )
  })
})
