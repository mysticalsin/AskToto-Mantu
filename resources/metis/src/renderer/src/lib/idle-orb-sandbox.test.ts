import { afterEach, describe, expect, it, vi } from 'vitest'
import { idleOrbCadenceOff } from '@shared/perf-idle-orb'
import {
  ORB_FPS_MAX,
  REST_ORB_FPS_AMBIENT,
  REST_ORB_FPS_ENGAGED,
  REST_ORB_FPS_IDLE,
  jarvisLoopFps,
  orbFrameBudget,
  readIdleOrbSources
} from './decorative-frame-loop'

/**
 * The overlay page has no Node `process`. `readIdleOrbSources()` reads
 * `window.metisPerf`, set by the preload when main forwarded exact env `1`.
 */
type PerfHost = typeof globalThis & {
  process?: NodeJS.Process
  metisPerf?: { idleOrbOff?: boolean }
}

const host = globalThis as PerfHost
const savedProcess = host.process

describe('sandboxed idle-orb bridge and 120 fps visible cadence', () => {
  afterEach(() => {
    host.process = savedProcess
    delete host.metisPerf
    vi.unstubAllEnvs()
  })

  it('reads window.metisPerf when process is absent and keeps visible resting orbs at 120 fps', () => {
    vi.stubEnv('METIS_PERF_IDLE_ORB_OFF', '1')
    host.process = undefined
    delete host.metisPerf
    expect(readIdleOrbSources()).toEqual({ envValue: undefined, argv: undefined, bridged: false })
    expect(idleOrbCadenceOff(readIdleOrbSources())).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(120)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(120)

    host.metisPerf = { idleOrbOff: true }
    expect(readIdleOrbSources()).toEqual({ envValue: undefined, argv: undefined, bridged: true })
    expect(idleOrbCadenceOff(readIdleOrbSources())).toBe(true)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_ENGAGED)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_AMBIENT)
    expect(REST_ORB_FPS_IDLE).toBe(120)
    expect(REST_ORB_FPS_ENGAGED).toBe(120)
    expect(REST_ORB_FPS_AMBIENT).toBe(120)
  })

  it('ignores a missing bridge, false, and a bridge that is then removed', () => {
    host.process = undefined
    delete host.metisPerf
    expect(readIdleOrbSources().bridged).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = {}
    expect(readIdleOrbSources().bridged).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = { idleOrbOff: false }
    expect(readIdleOrbSources().bridged).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = { idleOrbOff: 1 as unknown as boolean }
    expect(readIdleOrbSources().bridged).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    delete host.metisPerf
    expect(readIdleOrbSources().bridged).toBe(false)
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: false, engaged: false })).toBe(ORB_FPS_MAX)
  })

  it('keeps the idle Jarvis cloud at 120 fps with and without the bridge when process is absent', () => {
    host.process = undefined
    delete host.metisPerf
    expect(jarvisLoopFps('idle')).toBe(120)
    expect(jarvisLoopFps('idle')).toBe(REST_ORB_FPS_IDLE)
    expect(jarvisLoopFps('listening')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('thinking')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('speaking')).toBe(ORB_FPS_MAX)
    host.metisPerf = { idleOrbOff: true }
    expect(jarvisLoopFps('idle')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('speaking')).toBe(ORB_FPS_MAX)
  })
})
