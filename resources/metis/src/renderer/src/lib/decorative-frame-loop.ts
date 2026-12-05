/**
 * Frame budget for the orbs (C30 idle CPU, MF-104).
 *
 * The installed 2.12.0 soak measured ~35% of one core with no meeting. Profiling the idle overlay over CDP
 * attributed it to two sources: the thinking-orb canvas loop painting on every vsync (120 per second on a
 * ProMotion panel) and the stealth rim's opacity breathe making the compositor produce a frame on every vsync.
 * Each overlay frame costs about 2.7 ms of CPU (GPU process plus renderer), because the whole transparent
 * window is recomposited, so the cost scales with frames per second, not with how much of the orb changes.
 * A parked QA bar (overlay up, focused, not listening) painted the resting orb at 60 fps and measured 17% CPU.
 * 60 frames times 2.7 ms is about 16% of one core, which is that sample.
 *
 * The Circle's motion is a function of wall-clock time, so painting fewer frames keeps its path and only
 * lowers the cadence. Active states (listening, thinking, working) stay at 60 fps. A resting orb paints at
 * 2 fps, under the 1% idle budget (2 times 2.7 ms is 5.4 ms, and 1% of a core is 10 ms per second).
 * `METIS_PERF_IDLE_ORB_OFF=1` restores the previous resting rates: 60 fps with focus or the pointer, 30 without.
 *
 * Round 7 (owner: "the orbs don't seem to have the animations"): a 0 fps budget froze the Circle on one frame.
 * The idle budget stays above 0. Pausing the loop entirely still belongs to hidden / off-screen only.
 *
 * Between budgeted frames the loop sleeps on a timer instead of waking for every vsync just to skip it, which
 * alone cost about 4% of a core at 120 Hz. The timer only hands back to requestAnimationFrame, so painting
 * stays vsync-aligned, and timers freeze with rAF when the page is hidden.
 */

import { IDLE_ORB_OFF_ENV, idleOrbCadenceOff, type IdleOrbSources } from '@shared/perf-idle-orb'

/** Resting orb cadence while the overlay has the user's focus or pointer, behind the kill switch. */
export const REST_ORB_FPS_ENGAGED = 60
/**
 * Resting orb while the user is in another app, behind the kill switch. Never 0; a 0 budget froze the
 * resting Circle (round-7 QA).
 */
export const REST_ORB_FPS_AMBIENT = 30
/**
 * Parked resting orb (overlay up, not listening). Two frames a second stays under the 1% idle budget at
 * the measured 2.7 ms per frame, and stays above 0 so the Circle is not frozen.
 */
export const REST_ORB_FPS_IDLE = 2
/** Resting orb cadence on 2-core / <= 4 GB laptops: bounded to at most 15 fps (2 fps on parked idle). */
export const REST_ORB_FPS_ULTRA_LOW = Math.min(15, REST_ORB_FPS_IDLE)
/** Ceiling for every orb state. A 120 Hz panel paints every other vsync. */
export const ORB_FPS_MAX = 60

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
/** A frame that arrives up to this early still counts as on time (half a 120 Hz vsync). */
export const FRAME_SLACK_MS = 4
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

/** Frames per second for an orb. Resting uses the idle budget unless the kill switch restores 60/30. */
export function orbFrameBudget(
  input: { resting: boolean; engaged: boolean; lowSpecHardware?: boolean },
  sources?: IdleOrbSources
): number {
  if (!input.resting) return ORB_FPS_MAX
  const live = sources ?? readIdleOrbSources()
  if (idleOrbCadenceOff(live)) return input.engaged ? REST_ORB_FPS_ENGAGED : REST_ORB_FPS_AMBIENT
  const lowSpec = input.lowSpecHardware ?? isUltraLowSpecOrbHardware()
  if (lowSpec && !input.engaged) return REST_ORB_FPS_ULTRA_LOW
  return REST_ORB_FPS_IDLE
}

/**
 * Jarvis frame budget. Listen, think and speak stay at 60 fps because that cloud integrates per frame.
 * Idle uses the resting budget so a parked obsidian bar does not composite at 60 fps. The kill switch
 * restores a 60 fps idle cloud.
 */
export function jarvisLoopFps(state: string, sources?: IdleOrbSources, lowSpecHardware?: boolean): number {
  if (state !== 'idle') return ORB_FPS_MAX
  const live = sources ?? readIdleOrbSources()
  if (idleOrbCadenceOff(live)) return ORB_FPS_MAX
  if (lowSpecHardware ?? isUltraLowSpecOrbHardware()) return REST_ORB_FPS_ULTRA_LOW
  return REST_ORB_FPS_IDLE
}

/** True when a frame at `now` is due under `fps` (null: every frame is due; 0: none are). */
export function frameDue(now: number, lastPaintAt: number, fps: number | null): boolean {
  if (fps == null) return true
  if (fps <= 0) return false
  return now - lastPaintAt >= 1000 / fps - FRAME_SLACK_MS
}

/** Milliseconds to sleep before asking for the next animation frame; 0 means ask now. Non-positive fps never sleeps into a frame. */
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
