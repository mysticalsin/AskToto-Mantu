import { describe, expect, it } from 'vitest'
import { CHANGING_INTERVAL_MS, IDLE_INTERVAL_MS, nextReadCadence, type ReadCadenceInput } from './read-cadence'

function input(over: Partial<ReadCadenceInput> = {}): ReadCadenceInput {
  return {
    screenChanging: false,
    batterySaver: false,
    listenHeadroomLow: false,
    locked: false,
    displayAsleep: false,
    cpuPercent: 0,
    ...over
  }
}

describe('nextReadCadence', () => {
  it('looks about once a second while the screen is changing', () => {
    const decision = nextReadCadence(input({ screenChanging: true }))
    expect(decision).toEqual({ paused: false, intervalMs: CHANGING_INTERVAL_MS, readPixels: true })
    expect(CHANGING_INTERVAL_MS).toBe(1_000)
  })

  it('backs off to between 5 and 10 seconds when the screen is idle', () => {
    const decision = nextReadCadence(input())
    expect(decision.paused).toBe(false)
    if (!decision.paused) {
      expect(decision.intervalMs).toBe(IDLE_INTERVAL_MS)
      expect(decision.intervalMs).toBeGreaterThanOrEqual(5_000)
      expect(decision.intervalMs).toBeLessThanOrEqual(10_000)
    }
  })

  it.each([
    ['battery-saver', { batterySaver: true }],
    ['listen-headroom', { listenHeadroomLow: true }],
    ['locked', { locked: true }],
    ['display-sleep', { displayAsleep: true }],
    ['cpu', { cpuPercent: 70 }]
  ] as const)('pauses for %s and does no pixel work', (reason, over) => {
    expect(nextReadCadence(input({ screenChanging: true, ...over }))).toEqual({ paused: true, reason })
  })

  it('keeps reading when CPU is under the headroom line', () => {
    const decision = nextReadCadence(input({ screenChanging: true, cpuPercent: 69 }))
    expect(decision.paused).toBe(false)
  })
})
