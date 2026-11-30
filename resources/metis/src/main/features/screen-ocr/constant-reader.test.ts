import { describe, expect, it } from 'vitest'
import {
  CACHE_FRESH_MS,
  HASH_INTERVAL_MS,
  RESTART_BASE_MS,
  RESTART_MAX_MS,
  appExcluded,
  createConstantReader,
  pauseReason,
  readIntervalMs,
  regionPlan,
  shouldReadRegion,
  type ReaderSignals
} from './constant-reader'

function signals(over: Partial<ReaderSignals> = {}): ReaderSignals {
  return {
    locked: false,
    asleep: false,
    hidden: false,
    screenContextOn: true,
    permission: 'granted',
    excluded: false,
    privateWindow: false,
    batterySaver: false,
    listenHeadroomLow: false,
    cpuPercent: 0,
    screenChanging: false,
    ...over
  }
}

describe('constant reader policy', () => {
  it('pauses for lock, sleep, hide, screen-off, exclusion, private windows, and permission', () => {
    expect(pauseReason(signals({ locked: true }))).toBe('locked')
    expect(pauseReason(signals({ asleep: true }))).toBe('asleep')
    expect(pauseReason(signals({ hidden: true }))).toBe('hidden')
    expect(pauseReason(signals({ screenContextOn: false }))).toBe('screen-off')
    expect(pauseReason(signals({ excluded: true }))).toBe('excluded-app')
    expect(pauseReason(signals({ privateWindow: true }))).toBe('private-window')
    expect(pauseReason(signals({ permission: 'revoked' }))).toBe('permission-revoked')
    expect(pauseReason(signals({ batterySaver: true }))).toBe('battery-saver')
    expect(pauseReason(signals({ listenHeadroomLow: true }))).toBe('listen-headroom')
    expect(pauseReason(signals({ cpuPercent: 70 }))).toBe('cpu')
    expect(pauseReason(signals({ cpuPercent: Number.NaN }))).toBeNull()
    expect(pauseReason(signals())).toBeNull()
  })

  it('waits longer when the screen is still, and never uses a zero delay', () => {
    expect(readIntervalMs(signals({ screenChanging: true }))).toBe(1_000)
    expect(readIntervalMs(signals())).toBe(HASH_INTERVAL_MS)
    expect(readIntervalMs(signals({ hidden: true }))).toBeGreaterThan(0)
    expect(readIntervalMs(signals())).toBeGreaterThanOrEqual(6_000)
  })

  it('treats our own apps as excluded and leaves other apps alone', () => {
    expect(appExcluded('com.mantu.asktoto')).toBe(true)
    expect(appExcluded('com.mantu.asktoto.qa')).toBe(true)
    expect(appExcluded('com.example.notes')).toBe(false)
    expect(appExcluded('com.example.notes', ['com.example.notes'])).toBe(true)
    expect(appExcluded('')).toBe(false)
  })

  it('reuses an unchanged frame, crops a small change, and reads a wide change in full', () => {
    expect(regionPlan(0)).toBe('reuse')
    expect(regionPlan(3)).toBe('crop')
    expect(regionPlan(9)).toBe('full')
    expect(regionPlan(Number.NaN)).toBe('full')
    expect(shouldReadRegion('reuse', true)).toBe(false)
    expect(shouldReadRegion('reuse', false)).toBe(true)
    expect(shouldReadRegion('crop', true)).toBe(true)
  })
})

describe('constant reader cache and restart', () => {
  it('serves a fresh cache instantly and keeps a stale line with its timestamp', () => {
    let clock = 5_000
    const reader = createConstantReader({ now: () => clock })
    expect(reader.serve(clock)).toBeNull()
    reader.remember({ text: 'board notes', capturedAt: 4_000, engine: 'rust' })
    const fresh = reader.serve(5_000)
    expect(fresh).toMatchObject({ text: 'board notes', capturedAt: 4_000, fresh: true, engine: 'rust' })
    const stale = reader.serve(4_000 + CACHE_FRESH_MS + 1)
    expect(stale?.fresh).toBe(false)
    expect(stale?.text).toBe('board notes')
    expect(stale?.capturedAt).toBe(4_000)
    reader.clear()
    expect(reader.serve(clock)).toBeNull()
  })

  it('keeps the last good text across a crash and spaces the restart', () => {
    let clock = 10_000
    const reader = createConstantReader({ now: () => clock })
    reader.remember({ text: 'kept', capturedAt: 9_000, engine: 'system' })
    const first = reader.noteCrash(clock)
    expect(first).toEqual({ retryInMs: RESTART_BASE_MS, attempt: 1 })
    expect(reader.canAttempt(clock)).toBe(false)
    expect(reader.serve(clock)?.text).toBe('kept')
    expect(reader.serve(clock)?.capturedAt).toBe(9_000)
    expect(reader.settingsState()).toBe('restarting')
    clock = 10_000 + RESTART_BASE_MS
    expect(reader.canAttempt(clock)).toBe(true)
    const second = reader.noteHang(clock)
    expect(second.attempt).toBe(2)
    expect(second.retryInMs).toBe(RESTART_BASE_MS * 2)
    reader.noteRecovered()
    expect(reader.canAttempt(clock)).toBe(true)
    expect(reader.noteCrash(clock).attempt).toBe(1)
  })

  it('caps the restart wait and names a revoked permission', () => {
    let clock = 0
    const reader = createConstantReader({ now: () => clock })
    reader.markRunning(true)
    let delay = 0
    for (let i = 0; i < 12; i++) {
      delay = reader.noteCrash(clock).retryInMs
      clock += delay
    }
    expect(delay).toBe(RESTART_MAX_MS)
    reader.noteRecovered()
    reader.notePermissionRevoked()
    expect(reader.settingsState(signals())).toBe('permission-revoked')
    reader.notePermissionRestored()
    expect(reader.settingsState(signals({ hidden: true }))).toBe('paused')
    reader.markRunning(false)
    expect(reader.settingsState()).toBe('off')
  })

  it('serves the cache well inside the instant-capture budget', () => {
    const reader = createConstantReader({ now: () => 5_000 })
    reader.remember({ text: 'board', capturedAt: 4_500, engine: 'rust' })
    const samples: number[] = []
    for (let i = 0; i < 20; i++) {
      const start = performance.now()
      const served = reader.serve(5_000)
      samples.push(performance.now() - start)
      expect(served?.fresh).toBe(true)
    }
    const sorted = [...samples].sort((a, b) => a - b)
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]
    expect(p95).toBeLessThan(100)
  })
})
