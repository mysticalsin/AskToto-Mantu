import { describe, expect, it } from 'vitest'
import { RECORDING_ALERT_COOLDOWN_MS, createRecordingQuiet } from './recording-quiet'

function harness() {
  let now = 1_700_000_000_000
  return {
    quiet: createRecordingQuiet(() => now),
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('createRecordingQuiet', () => {
  it('is not quiet before any recording', () => {
    expect(harness().quiet.quiet()).toBe(false)
  })

  it('is quiet while a recording runs, however long it runs', () => {
    const h = harness()
    h.quiet.note(true)
    h.advance(60 * 60_000)
    expect(h.quiet.quiet()).toBe(true)
  })

  it('stays quiet for 2.5 s after the recording stops, then ends', () => {
    const h = harness()
    h.quiet.note(true)
    h.quiet.note(false)
    expect(RECORDING_ALERT_COOLDOWN_MS).toBe(2_500)
    h.advance(2_499)
    expect(h.quiet.quiet()).toBe(true)
    h.advance(1)
    expect(h.quiet.quiet()).toBe(false)
  })

  it('a new recording inside the cooldown is quiet again', () => {
    const h = harness()
    h.quiet.note(true)
    h.quiet.note(false)
    h.advance(1_000)
    h.quiet.note(true)
    h.advance(10_000)
    expect(h.quiet.quiet()).toBe(true)
  })
})
