import { describe, expect, it } from 'vitest'
import {
  CHANGING_INTERVAL_MS,
  createCpuSample,
  IDLE_INTERVAL_MS,
  nextReadCadence,
  type ReadCadenceInput
} from './read-cadence'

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

describe('createCpuSample', () => {
  /** Two cores whose counters move by the given busy and idle milliseconds. */
  function machine() {
    let busy = 0
    let idle = 0
    let at = 0
    const core = () => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } })
    return {
      sample: createCpuSample(
        () => [core(), core()],
        () => at
      ),
      run(ms: number, busyMs: number) {
        at += ms
        busy += busyMs
        idle += ms - busyMs
      }
    }
  }

  it('reports the busy share of the whole machine, whatever this process used', () => {
    const m = machine()
    expect(m.sample()).toBe(0)
    m.run(10_000, 9_000)
    expect(m.sample()).toBe(90)
    m.run(10_000, 1_000)
    expect(m.sample()).toBe(10)
  })

  it('keeps the last share when two looks are too close to measure', () => {
    const m = machine()
    m.sample()
    m.run(10_000, 6_000)
    expect(m.sample()).toBe(60)
    m.run(100, 100)
    expect(m.sample()).toBe(60)
  })
})
