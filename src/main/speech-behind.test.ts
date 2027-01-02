import { describe, expect, it } from 'vitest'
import { createFallBehindWatch } from './speech-behind'

const window = (seconds: number): number => seconds * 16_000

describe('a meeting whose transcript falls behind', () => {
  const run = (ms: number[], gapMs = 1000) => {
    let now = 0
    const watch = createFallBehindWatch(() => now)
    for (const took of ms) {
      now += gapMs
      watch.note(window(5), took)
    }
    return { watch, later: (by: number) => (now += by) }
  }

  it('says so when most recent windows take over half their length', () => {
    expect(run([9000, 3000, 3000, 3000, 3000]).watch.read().behind).toBe(true)
  })

  it('stays quiet for a PC that keeps up, one slow window, or the model load', () => {
    expect(run([20_000, 500, 500, 500, 500, 500]).watch.read().behind).toBe(false)
    expect(run([500, 500, 9000, 500, 500, 500]).watch.read().behind).toBe(false)
  })

  it('starts again for the next meeting', () => {
    const { watch, later } = run([9000, 3000, 3000, 3000, 3000])
    const first = watch.read().meeting
    later(10 * 60_000)
    watch.note(window(5), 500)
    expect(watch.read()).toEqual({ meeting: first + 1, behind: false })
  })
})

describe('a quiet stretch inside one meeting', () => {
  it('does not start the meeting again', () => {
    let now = 0
    const watch = createFallBehindWatch(() => now)
    watch.meetingStarted(1)
    for (let i = 0; i < 6; i++) watch.note(16_000, 900)
    const before = watch.read()
    now += 10 * 60_000
    watch.note(16_000, 900)
    expect(watch.read()).toEqual(before)
    watch.meetingStarted(2)
    expect(watch.read()).toEqual({ meeting: before.meeting + 1, behind: false })
  })
})
