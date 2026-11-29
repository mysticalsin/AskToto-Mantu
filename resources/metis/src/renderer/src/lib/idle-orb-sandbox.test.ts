import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORB_FPS_MAX,
  REST_ORB_FPS_AMBIENT,
  REST_ORB_FPS_ENGAGED,
  REST_ORB_FPS_IDLE,
  jarvisLoopFps,
  orbFrameBudget
} from './decorative-frame-loop'

/**
 * The overlay page has no Node `process`. The only production kill switch is
 * `window.metisPerf`, set by the preload when main forwarded exact env `1`.
 */
type PerfHost = typeof globalThis & {
  process?: NodeJS.Process
  metisPerf?: { idleOrbOff?: boolean }
}

const host = globalThis as PerfHost
const savedProcess = host.process

describe('sandboxed idle-orb kill switch', () => {
  afterEach(() => {
    host.process = savedProcess
    delete host.metisPerf
    vi.unstubAllEnvs()
  })

  it('reads window.metisPerf when process is absent', () => {
    vi.stubEnv('METIS_PERF_IDLE_ORB_OFF', '1')
    host.process = undefined
    delete host.metisPerf
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_IDLE)

    host.metisPerf = { idleOrbOff: true }
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_ENGAGED)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_AMBIENT)
    expect(REST_ORB_FPS_ENGAGED).toBe(60)
    expect(REST_ORB_FPS_AMBIENT).toBe(30)
  })

  it('ignores a missing bridge, false, and a bridge that is then removed', () => {
    host.process = undefined
    delete host.metisPerf
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = {}
    expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = { idleOrbOff: false }
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    host.metisPerf = { idleOrbOff: 1 as unknown as boolean }
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    delete host.metisPerf
    expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: false, engaged: false })).toBe(ORB_FPS_MAX)
  })

  it('keeps the idle Jarvis cloud on the same bridge when process is absent', () => {
    host.process = undefined
    delete host.metisPerf
    expect(jarvisLoopFps('idle')).toBe(REST_ORB_FPS_IDLE)
    expect(jarvisLoopFps('listening')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('thinking')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('speaking')).toBe(ORB_FPS_MAX)
    host.metisPerf = { idleOrbOff: true }
    expect(jarvisLoopFps('idle')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('speaking')).toBe(ORB_FPS_MAX)
  })
})
