/**
 * Frame budget for the orbs. Full rate only while Métis is answering or working; a calm rate while it only waits
 * (listening, loading); a slow rate at rest. Every composited frame of the transparent overlay costs GPU-process
 * CPU whatever it paints, so the frame count is what has to fall (docs/design/IDLE-MOTION.md).
 *
 * Hidden, parked, off-screen, reduced-motion, and unselected picker orbs are stopped at 0 fps
 * (0 rAF, 0 timers) by `createOrbLoopController` in `orb-motion.ts`.
 *
 * Below 60 fps the loop sleeps on a timer between budgeted frames instead of waking for skipped vsyncs, then
 * hands back to requestAnimationFrame so painting stays vsync-aligned.
 */

import { IDLE_ORB_OFF_ENV, idleOrbCadenceOff, type IdleOrbSources } from '@shared/perf-idle-orb'
import { isLowDeviceTier, readBridgedDeviceTier, type DeviceTier } from '@shared/perf-onboarding-compositor'

/** Resting cadence with the idle-cadence kill switch on (METIS_PERF_IDLE_ORB_OFF), overlay focused. */
export const REST_ORB_FPS_ENGAGED = 120
/** Resting cadence with the kill switch on, user working in another app. */
export const REST_ORB_FPS_AMBIENT = 120
/** Visible resting orb (Bar Circle, Sparkle/Jarvis, Glass, selected Settings preview). Slow, never frozen. */
export const REST_ORB_FPS_IDLE = 15
/** Resting orb on 2-core / <= 4 GB laptops, unfocused. */
export const REST_ORB_FPS_ULTRA_LOW = 6
/** Resting orb on <= 4 GB laptops, focused. */
export const REST_ORB_FPS_LOW_FOCUSED = 8
/** Resting orb on low-end and ultra-low-end devices (004 FR-001). */
export const REST_ORB_FPS_LOW_TIER = 8
/** Waiting orb (listening, loading): alive, but nothing is being produced. A meeting stays here for an hour. */
export const CALM_ORB_FPS = 20
/** Waiting orb on low-end and ultra-low-end devices. */
export const CALM_ORB_FPS_LOW_TIER = 10
/** Active orb cadence ceiling on low-end and ultra-low-end devices (004 FR-001). */
export const ORB_FPS_LOW_TIER_ACTIVE = 60
/** Ceiling for every orb state (native 120 Hz ProMotion vsync). */
export const ORB_FPS_MAX = 120

let cachedLowSpecOrb: boolean | null = null
/** True only in a browser/renderer reporting <= 2 logical cores or <= 4 GB deviceMemory. */
export function isUltraLowSpecOrbHardware(nav?: { hardwareConcurrency?: number; deviceMemory?: number }): boolean {
  if (nav) {
    const cores = nav.hardwareConcurrency
    const mem = nav.deviceMemory
    return (
      (typeof cores === 'number' && Number.isFinite(cores) && cores > 0 && cores <= 2) ||
      (typeof mem === 'number' && Number.isFinite(mem) && mem > 0 && mem <= 4)
    )
  }
  if (cachedLowSpecOrb !== null) return cachedLowSpecOrb
  const hostNav =
    typeof navigator !== 'undefined'
      ? (navigator as { hardwareConcurrency?: number; deviceMemory?: number })
      : undefined
  cachedLowSpecOrb = hostNav ? isUltraLowSpecOrbHardware(hostNav) : false
  return cachedLowSpecOrb
}
/** A frame that arrives up to this early still counts as on time (quarter of a 120 Hz vsync). */
export const FRAME_SLACK_MS = 2
/** The timer wakes just before the frame is due, so the rAF it hands to lands on the first due vsync. */
export const TIMER_LEAD_MS = 1
/** Sleeps shorter than one 60 Hz vsync go straight to requestAnimationFrame: a timer would not save a wakeup. */
export const MIN_TIMER_WAIT_MS = 17

/** Page and process sources for the kill switch. Tests pass a source object and skip this read. */
export function readIdleOrbSources(): IdleOrbSources {
  const host = globalThis as {
    process?: { env?: Record<string, string | undefined>; argv?: readonly string[] }
    metisPerf?: { idleOrbOff?: boolean }
  }
  return {
    envValue: host.process?.env?.[IDLE_ORB_OFF_ENV],
    argv: host.process?.argv,
    bridged: host.metisPerf?.idleOrbOff === true
  }
}

/** Frames per second for a visible orb. Hidden and reduced-motion orbs stop via createOrbLoopController. */
export function orbFrameBudget(
  input: { resting: boolean; engaged: boolean; calm?: boolean; lowSpecHardware?: boolean; deviceTier?: DeviceTier },
  sources?: IdleOrbSources
): number {
  const lowTier = isLowDeviceTier(input.deviceTier ?? readBridgedDeviceTier())
  if (!input.resting && !input.calm) return lowTier ? ORB_FPS_LOW_TIER_ACTIVE : ORB_FPS_MAX
  const live = sources ?? readIdleOrbSources()
  if (idleOrbCadenceOff(live)) {
    if (!input.resting) return lowTier ? ORB_FPS_LOW_TIER_ACTIVE : ORB_FPS_MAX
    return input.engaged ? REST_ORB_FPS_ENGAGED : REST_ORB_FPS_AMBIENT
  }
  if (!input.resting) {
    return lowTier || (input.lowSpecHardware ?? isUltraLowVisuals(input.deviceTier))
      ? CALM_ORB_FPS_LOW_TIER
      : CALM_ORB_FPS
  }
  const lowSpec = input.lowSpecHardware ?? isUltraLowVisuals(input.deviceTier)
  if (lowSpec) return input.engaged ? REST_ORB_FPS_LOW_FOCUSED : REST_ORB_FPS_ULTRA_LOW
  if (lowTier) return REST_ORB_FPS_LOW_TIER
  return REST_ORB_FPS_IDLE
}

type NavHint = { hardwareConcurrency?: number; deviceMemory?: number }

/**
 * Ultra-low when main says so or the `navigator` heuristic does: no machine runs faster than before 004.
 * `nav` replaces the host navigator in tests.
 */
export function isUltraLowVisuals(deviceTier?: DeviceTier, nav?: NavHint): boolean {
  return (deviceTier ?? readBridgedDeviceTier()) === 'ultra-low-end' || isUltraLowSpecOrbHardware(nav)
}

/**
 * Low-end or ultra-low by main's tier, or ultra-low by the `navigator` heuristic (004 FR-015). A 4-core / 8 GB
 * Windows laptop passes the navigator check, so only the tier catches it.
 */
export function isLowVisuals(deviceTier?: DeviceTier, nav?: NavHint): boolean {
  return isLowDeviceTier(deviceTier ?? readBridgedDeviceTier()) || isUltraLowSpecOrbHardware(nav)
}

/**
 * Jarvis frame budget: the same three rates as `orbFrameBudget`. `thinking` and `speaking` run at the ceiling;
 * hidden, off-screen, reduced-motion, and unselected preview orbs are stopped by createOrbLoopController.
 */
export function jarvisLoopFps(
  state: string,
  sources?: IdleOrbSources,
  lowSpecHardware?: boolean,
  deviceTier?: DeviceTier
): number {
  const lowTier = isLowDeviceTier(deviceTier ?? readBridgedDeviceTier())
  const full = lowTier ? ORB_FPS_LOW_TIER_ACTIVE : ORB_FPS_MAX
  if (state !== 'idle' && state !== 'listening') return full
  const live = sources ?? readIdleOrbSources()
  if (idleOrbCadenceOff(live)) return state === 'idle' ? ORB_FPS_MAX : full
  const lowSpec = lowSpecHardware ?? isUltraLowVisuals(deviceTier)
  if (state === 'listening') return lowSpec || lowTier ? CALM_ORB_FPS_LOW_TIER : CALM_ORB_FPS
  if (lowSpec) return REST_ORB_FPS_ULTRA_LOW
  if (lowTier) return REST_ORB_FPS_LOW_TIER
  return REST_ORB_FPS_IDLE
}

/** True when a frame at `now` is due under `fps` (null: every frame is due; 0: none are). */
export function frameDue(now: number, lastPaintAt: number, fps: number | null): boolean {
  if (fps == null) return true
  if (fps <= 0) return false
  return now - lastPaintAt >= 1000 / fps - FRAME_SLACK_MS
}

/**
 * Milliseconds to sleep before asking for the next animation frame; 0 means ask now.
 * Non-positive fps never sleeps into a frame.
 */
export function frameWaitMs(now: number, lastPaintAt: number, fps: number | null): number {
  if (fps == null) return 0
  if (fps <= 0) return 0
  const wait = lastPaintAt + 1000 / fps - FRAME_SLACK_MS - TIMER_LEAD_MS - now
  return wait >= MIN_TIMER_WAIT_MS ? wait : 0
}

export type FrameLoopDeps = {
  requestFrame: (callback: (time: number) => void) => number
  cancelFrame: (handle: number) => void
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  now: () => number
}

export type FrameLoop = { start: () => void; stop: () => void; readonly running: boolean }

const browserDeps = (): FrameLoopDeps => ({
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => performance.now()
})

/**
 * A paint loop that honours `fps()` on every frame. `fps` is read each time, so a state or focus change takes
 * effect at the next frame without restarting the loop. `paint` receives the rAF timestamp.
 */
export function createFrameLoop(
  paint: (time: number) => void,
  fps: () => number | null,
  deps: FrameLoopDeps = browserDeps()
): FrameLoop {
  let running = false
  let frame = 0
  let timer: unknown = null
  let lastPaintAt = Number.NEGATIVE_INFINITY

  const schedule = (): void => {
    const budget = fps()
    // 0 fps is a hard stop: no rAF and no timer, so the GPU process is not asked to composite.
    if (budget !== null && budget <= 0) return
    const wait = frameWaitMs(deps.now(), lastPaintAt, budget)
    if (wait > 0) {
      timer = deps.setTimer(() => {
        timer = null
        if (running) frame = deps.requestFrame(onFrame)
      }, wait)
    } else frame = deps.requestFrame(onFrame)
  }
  const onFrame = (time: number): void => {
    frame = 0
    if (!running) return
    if (frameDue(time, lastPaintAt, fps())) {
      lastPaintAt = time
      paint(time)
    }
    if (running) schedule()
  }

  return {
    start() {
      if (running) return
      running = true
      schedule()
    },
    stop() {
      running = false
      if (frame) deps.cancelFrame(frame)
      frame = 0
      if (timer !== null) deps.clearTimer(timer)
      timer = null
    },
    get running() {
      return running
    }
  }
}
