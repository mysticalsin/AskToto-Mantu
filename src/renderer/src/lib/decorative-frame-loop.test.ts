import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FRAME_SLACK_MS,
  ORB_FPS_MAX,
  REST_ORB_FPS_AMBIENT,
  REST_ORB_FPS_ENGAGED,
  REST_ORB_FPS_IDLE,
  CALM_ORB_FPS,
  TIMER_LEAD_MS,
  createFrameLoop,
  frameDue,
  frameWaitMs,
  isLowVisuals,
  isUltraLowVisuals,
  jarvisLoopFps,
  orbFrameBudget,
  readIdleOrbSources,
  type FrameLoopDeps
} from './decorative-frame-loop'

/** A display at `hz` with a deterministic clock: vsyncs and timers fire in time order. */
function fakeDisplay(hz: number) {
  const vsync = 1000 / hz
  let now = 0
  let nextId = 1
  const frames = new Map<number, (time: number) => void>()
  const timers = new Map<number, { at: number; callback: () => void }>()
  const stats = { frameRequests: 0, timers: 0 }
  const deps: FrameLoopDeps = {
    requestFrame: (callback) => {
      stats.frameRequests += 1
      const id = nextId++
      frames.set(id, callback)
      return id
    },
    cancelFrame: (id) => {
      frames.delete(id)
    },
    setTimer: (callback, ms) => {
      stats.timers += 1
      const id = nextId++
      timers.set(id, { at: now + ms, callback })
      return id
    },
    clearTimer: (id) => {
      timers.delete(id as number)
    },
    now: () => now
  }
  /** Advance to `until` ms, firing timers at their time and pending frames at each vsync boundary. */
  const run = (until: number): void => {
    for (;;) {
      const nextVsync = (Math.floor(now / vsync + 1e-9) + 1) * vsync
      const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (due && due[1].at <= nextVsync && due[1].at <= until) {
        now = Math.max(now, due[1].at)
        timers.delete(due[0])
        due[1].callback()
        continue
      }
      if (nextVsync > until) break
      now = nextVsync
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, callback] of pending) callback(now)
    }
    now = until
  }
  return { deps, run, stats, pendingFrames: () => frames.size, pendingTimers: () => timers.size }
}

describe('orbFrameBudget', () => {
  it('paints a visible resting orb slowly, and at 120 fps with the idle-cadence kill switch on', () => {
    expect(REST_ORB_FPS_IDLE).toBe(15)
    expect(REST_ORB_FPS_ENGAGED).toBe(120)
    expect(REST_ORB_FPS_AMBIENT).toBe(120)
    expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false })).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false })).toBe(REST_ORB_FPS_IDLE)
    const on = { envValue: '1' }
    expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, on)).toBe(REST_ORB_FPS_ENGAGED)
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false }, on)).toBe(REST_ORB_FPS_AMBIENT)
  })

  it('runs every active orb state at native 120 Hz ProMotion ceiling', () => {
    expect(ORB_FPS_MAX).toBe(120)
    expect(orbFrameBudget({ resting: false, engaged: true, lowSpecHardware: false })).toBe(ORB_FPS_MAX)
    expect(orbFrameBudget({ resting: false, engaged: false, lowSpecHardware: false })).toBe(ORB_FPS_MAX)
  })

  it('no orb state or focus combination ever gets a 0 fps budget', () => {
    for (const resting of [true, false]) {
      for (const engaged of [true, false]) {
        const fps = orbFrameBudget({ resting, engaged, lowSpecHardware: false })
        expect(fps).not.toBeNull()
        expect(fps as number).toBeGreaterThan(0)
        expect(fps as number).toBeLessThanOrEqual(120)
      }
    }
  })

  it('an unfocused resting orb on a 120 Hz panel sleeps on a timer between its slow frames', () => {
    const display = fakeDisplay(120)
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false }),
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints).toBeGreaterThanOrEqual(10)
    expect(paints).toBeLessThanOrEqual(16)
    expect(display.stats.frameRequests).toBeLessThanOrEqual(paints + 2)
  })
})

describe('frameDue / frameWaitMs', () => {
  it('lets a frame that is up to half a 120 Hz vsync early count as on time', () => {
    expect(frameDue(1000 / 30 - FRAME_SLACK_MS, 0, 30)).toBe(true)
    expect(frameDue(1000 / 30 - FRAME_SLACK_MS - 1, 0, 30)).toBe(false)
    expect(frameDue(1, 0, null)).toBe(true)
  })

  it('sleeps until just before the next budgeted frame, and never for a wait a vsync would cover', () => {
    expect(frameWaitMs(0, 0, 30)).toBeCloseTo(1000 / 30 - FRAME_SLACK_MS - TIMER_LEAD_MS)
    expect(frameWaitMs(0, 0, null)).toBe(0)
    expect(frameWaitMs(18, 0, 30)).toBe(0)
  })
})

describe('createFrameLoop', () => {
  it('uncapped (null budget) paints on every vsync, as the orb always did', () => {
    const display = fakeDisplay(120)
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => null,
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints.length).toBeGreaterThanOrEqual(119)
    expect(display.stats.timers).toBe(0)
  })

  it('a 0 fps budget does not ask for a frame or a timer', () => {
    const display = fakeDisplay(120)
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => 0,
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints).toBe(0)
    expect(display.stats.frameRequests).toBe(0)
    expect(display.stats.timers).toBe(0)
    expect(loop.running).toBe(true)
    loop.stop()
    expect(loop.running).toBe(false)
  })

  it('a 30 fps budget on a 120 Hz panel paints ~30 times a second and does not wake for skipped vsyncs', () => {
    const display = fakeDisplay(120)
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => 30,
      display.deps
    )
    loop.start()
    display.run(10_000)
    expect(paints.length).toBeGreaterThanOrEqual(290)
    expect(paints.length).toBeLessThanOrEqual(301)
    // One rAF per painted frame (plus at most the very first), not 120 per second.
    expect(display.stats.frameRequests).toBeLessThanOrEqual(paints.length + 2)
  })

  it('a 60 fps budget on a 60 Hz display is every vsync, with no timers (identical to uncapped there)', () => {
    const display = fakeDisplay(60)
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => 60,
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints.length).toBeGreaterThanOrEqual(59)
    expect(display.stats.timers).toBe(0)
  })

  it('a 60 fps budget on a 120 Hz panel paints every other vsync', () => {
    const display = fakeDisplay(120)
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => 60,
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints.length).toBeGreaterThanOrEqual(58)
    expect(paints.length).toBeLessThanOrEqual(61)
  })

  it('picks up a budget change at the next frame without a restart', () => {
    const display = fakeDisplay(120)
    let budget: number | null = 30
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => budget,
      display.deps
    )
    loop.start()
    display.run(1000)
    const ambient = paints.length
    budget = null
    display.run(2000)
    expect(ambient).toBeLessThanOrEqual(31)
    expect(paints.length - ambient).toBeGreaterThanOrEqual(110)
  })

  it('stop cancels both the pending frame and the pending timer, so nothing runs while stopped', () => {
    const display = fakeDisplay(120)
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => 30,
      display.deps
    )
    loop.start()
    display.run(100)
    loop.stop()
    expect(loop.running).toBe(false)
    expect(display.pendingFrames()).toBe(0)
    expect(display.pendingTimers()).toBe(0)
    const stoppedAt = paints
    display.run(2000)
    expect(paints).toBe(stoppedAt)
    loop.start()
    loop.start()
    display.run(3000)
    expect(paints - stoppedAt).toBeLessThanOrEqual(31)
  })
})

describe('smooth 120 fps visible orb cadence across 60 Hz and 120 Hz displays', () => {
  it('focused and unfocused answering orbs both run at 120 fps', () => {
    expect(orbFrameBudget({ resting: false, engaged: true, lowSpecHardware: false })).toBe(ORB_FPS_MAX)
    expect(orbFrameBudget({ resting: false, engaged: false, lowSpecHardware: false })).toBe(ORB_FPS_MAX)
  })

  it('a focused answering loop on a 60 Hz panel paints every vsync with zero timers', () => {
    const display = fakeDisplay(60)
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => orbFrameBudget({ resting: false, engaged: true, lowSpecHardware: false }),
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints).toBeGreaterThanOrEqual(59)
    expect(paints).toBeLessThanOrEqual(61)
    expect(display.stats.timers).toBe(0)
  })

  it('a focused answering loop on a 120 Hz ProMotion panel paints every vsync at 120 fps with zero timers', () => {
    const display = fakeDisplay(120)
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => orbFrameBudget({ resting: false, engaged: true, lowSpecHardware: false }),
      display.deps
    )
    loop.start()
    display.run(1000)
    expect(paints).toBeGreaterThanOrEqual(118)
    expect(paints).toBeLessThanOrEqual(121)
    expect(display.stats.timers).toBe(0)
  })

  it('leaving rest for an answer speeds the running loop up without a restart', () => {
    const display = fakeDisplay(120)
    let resting = true
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => orbFrameBudget({ resting, engaged: true, lowSpecHardware: false }),
      display.deps
    )
    loop.start()
    display.run(1000)
    const idlePaints = paints
    resting = false
    display.run(2000)
    expect(idlePaints).toBeLessThanOrEqual(16)
    expect(paints - idlePaints).toBeGreaterThanOrEqual(108)
    expect(paints - idlePaints).toBeLessThanOrEqual(121)
  })

  it('only a set kill switch restores the fast resting cadence across every source', () => {
    expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, {})).toBe(REST_ORB_FPS_IDLE)
    expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, { bridged: false })).toBe(
      REST_ORB_FPS_IDLE
    )
    expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, { bridged: true })).toBe(
      REST_ORB_FPS_ENGAGED
    )
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false }, { bridged: true })).toBe(
      REST_ORB_FPS_AMBIENT
    )
    expect(
      orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, { argv: ['--metis-perf-idle-orb-off'] })
    ).toBe(120)
    for (const envValue of [undefined, '', '0', 'true', 'yes', ' 1', '1\n', 'off']) {
      expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false }, { envValue })).toBe(
        REST_ORB_FPS_IDLE
      )
    }
    expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false }, { envValue: '1' })).toBe(
      REST_ORB_FPS_AMBIENT
    )
  })

  it('readIdleOrbSources reads METIS_PERF_IDLE_ORB_OFF from process when present', () => {
    vi.stubEnv('METIS_PERF_IDLE_ORB_OFF', '1')
    try {
      expect(readIdleOrbSources().envValue).toBe('1')
      expect(orbFrameBudget({ resting: true, engaged: true, lowSpecHardware: false })).toBe(REST_ORB_FPS_ENGAGED)
      vi.stubEnv('METIS_PERF_IDLE_ORB_OFF', '0')
      expect(readIdleOrbSources().envValue).toBe('0')
      expect(orbFrameBudget({ resting: true, engaged: false, lowSpecHardware: false })).toBe(REST_ORB_FPS_IDLE)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('Jarvis cloud rests slowly, waits calmly and runs at 120 fps while thinking or speaking', () => {
    expect(jarvisLoopFps('idle', undefined, false)).toBe(REST_ORB_FPS_IDLE)
    expect(jarvisLoopFps('listening', undefined, false)).toBe(CALM_ORB_FPS)
    for (const state of ['thinking', 'speaking', '', 'IDLE']) {
      expect(jarvisLoopFps(state, undefined, false)).toBe(ORB_FPS_MAX)
    }
    expect(jarvisLoopFps('idle', { envValue: '1' }, false)).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('listening', { envValue: '1' }, false)).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('idle', { bridged: true }, false)).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('idle', { argv: ['--metis-perf-idle-orb-off'] }, false)).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('idle', { envValue: 'true' }, false)).toBe(REST_ORB_FPS_IDLE)
  })
})

describe('device tier cadence (004-US2-AS1)', () => {
  const off = {} // no kill switch
  const lowHw = { lowSpecHardware: false } // tier alone decides, not the navigator

  it('004-US2-AS1: low-end rests at <= 8 fps focused or not, and caps active at 60 fps', () => {
    for (const engaged of [true, false]) {
      expect(orbFrameBudget({ resting: true, engaged, deviceTier: 'low-end', ...lowHw }, off)).toBe(8)
    }
    expect(orbFrameBudget({ resting: false, engaged: true, deviceTier: 'low-end' }, off)).toBe(60)
    expect(orbFrameBudget({ resting: false, engaged: false, deviceTier: 'low-end' }, off)).toBe(60)
  })

  it('004-US2-AS1: ultra-low-end rests at 6 fps unfocused and 8 focused, caps active at 60 fps', () => {
    expect(orbFrameBudget({ resting: true, engaged: false, deviceTier: 'ultra-low-end' }, off)).toBe(6)
    expect(orbFrameBudget({ resting: true, engaged: true, deviceTier: 'ultra-low-end' }, off)).toBe(8)
    expect(orbFrameBudget({ resting: false, engaged: true, deviceTier: 'ultra-low-end' }, off)).toBe(60)
  })

  it('004-US2-AS1: mid-range and high-end rest at the standard cadence', () => {
    for (const deviceTier of ['mid-range', 'high-end'] as const) {
      expect(orbFrameBudget({ resting: true, engaged: true, deviceTier, ...lowHw }, off)).toBe(REST_ORB_FPS_IDLE)
      expect(orbFrameBudget({ resting: true, engaged: false, deviceTier, ...lowHw }, off)).toBe(REST_ORB_FPS_IDLE)
      expect(orbFrameBudget({ resting: false, engaged: true, deviceTier }, off)).toBe(ORB_FPS_MAX)
    }
  })

  it('004-US2-AS1: the idle-orb kill switch still wins on resting cadence for a low tier', () => {
    expect(orbFrameBudget({ resting: true, engaged: true, deviceTier: 'low-end' }, { bridged: true })).toBe(
      REST_ORB_FPS_ENGAGED
    )
    expect(orbFrameBudget({ resting: true, engaged: false, deviceTier: 'low-end' }, { bridged: true })).toBe(
      REST_ORB_FPS_AMBIENT
    )
    expect(jarvisLoopFps('idle', { bridged: true }, undefined, 'low-end')).toBe(ORB_FPS_MAX)
  })

  it('004-US2-AS1: the tier bridged on window.metisPerf is used when none is passed (navigator verdict pinned roomy)', () => {
    const host = globalThis as typeof globalThis & { metisPerf?: { deviceTier?: string } }
    try {
      host.metisPerf = { deviceTier: 'low-end' }
      expect(orbFrameBudget({ resting: true, engaged: false, ...lowHw }, off)).toBe(8)
      expect(orbFrameBudget({ resting: false, engaged: false, lowSpecHardware: false }, off)).toBe(60)
      host.metisPerf = { deviceTier: 'mid-range' }
      expect(orbFrameBudget({ resting: true, engaged: false, ...lowHw }, off)).toBe(REST_ORB_FPS_IDLE)
      host.metisPerf = { deviceTier: 'not-a-tier' }
      expect(orbFrameBudget({ resting: true, engaged: false, ...lowHw }, off)).toBe(REST_ORB_FPS_IDLE)
    } finally {
      delete host.metisPerf
    }
  })

  it('004-US2-AS1: jarvis idles at 8 fps on low-end, 6 on ultra-low-end, waits at 10, 60 when active', () => {
    // lowSpecHardware false pins the navigator verdict so the host machine cannot change the result.
    expect(jarvisLoopFps('idle', off, false, 'low-end')).toBe(8)
    expect(jarvisLoopFps('idle', off, undefined, 'ultra-low-end')).toBe(6)
    expect(jarvisLoopFps('listening', off, false, 'low-end')).toBe(10)
    expect(jarvisLoopFps('listening', off, undefined, 'ultra-low-end')).toBe(10)
    expect(jarvisLoopFps('thinking', off, false, 'low-end')).toBe(60)
    expect(jarvisLoopFps('speaking', off, undefined, 'ultra-low-end')).toBe(60)
    expect(jarvisLoopFps('idle', off, false, 'mid-range')).toBe(REST_ORB_FPS_IDLE)
    expect(jarvisLoopFps('listening', off, false, 'high-end')).toBe(CALM_ORB_FPS)
  })

  describe('a bridged tier never lifts the navigator ultra-low verdict', () => {
    /** A fresh module read under a stubbed navigator (the ultra-low verdict is cached per module). */
    async function withNavigator(nav: { hardwareConcurrency: number; deviceMemory: number }) {
      vi.resetModules()
      vi.stubGlobal('navigator', nav)
      return import('./decorative-frame-loop')
    }
    const ultraNav = { hardwareConcurrency: 4, deviceMemory: 4 } // e.g. a 6 GB laptop: deviceMemory rounds down to 4
    const roomyNav = { hardwareConcurrency: 8, deviceMemory: 8 }

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.resetModules()
    })

    it('004-US2-AS1: bridged low-end with a navigator-ultra machine gets the ultra cadence', async () => {
      const loop = await withNavigator(ultraNav)
      expect(loop.orbFrameBudget({ resting: true, engaged: false, deviceTier: 'low-end' }, off)).toBe(6)
      expect(loop.orbFrameBudget({ resting: true, engaged: true, deviceTier: 'low-end' }, off)).toBe(8)
      expect(loop.jarvisLoopFps('idle', off, undefined, 'low-end')).toBe(6)
    })

    it('004-US2-AS1: bridged mid-range with a navigator-ultra machine gets the ultra cadence', async () => {
      const loop = await withNavigator(ultraNav)
      expect(loop.orbFrameBudget({ resting: true, engaged: false, deviceTier: 'mid-range' }, off)).toBe(6)
      expect(loop.jarvisLoopFps('idle', off, undefined, 'mid-range')).toBe(6)
    })

    it('004-US2-AS1: bridged ultra-low-end is ultra even when the navigator looks roomy', async () => {
      const loop = await withNavigator(roomyNav)
      expect(loop.orbFrameBudget({ resting: true, engaged: false, deviceTier: 'ultra-low-end' }, off)).toBe(6)
      expect(loop.jarvisLoopFps('idle', off, undefined, 'ultra-low-end')).toBe(6)
    })

    it('004-US2-AS1: bridged low-end with a roomy navigator keeps the low-end 8 fps cap', async () => {
      const loop = await withNavigator(roomyNav)
      expect(loop.orbFrameBudget({ resting: true, engaged: false, deviceTier: 'low-end' }, off)).toBe(8)
      expect(loop.jarvisLoopFps('idle', off, undefined, 'low-end')).toBe(8)
    })
  })
})

describe('tier-aware visuals (004-US2-AS7)', () => {
  // A 4-core / 8 GB Windows laptop passes the navigator check, so main's tier has to decide.
  const fastNav = { hardwareConcurrency: 8, deviceMemory: 16 }

  it('004-US2-AS7: a low tier from main marks visuals low even when navigator reports a fast machine', () => {
    expect(isLowVisuals('low-end', fastNav)).toBe(true)
    expect(isLowVisuals('ultra-low-end', fastNav)).toBe(true)
    expect(isUltraLowVisuals('low-end', fastNav)).toBe(false)
    expect(isUltraLowVisuals('ultra-low-end', fastNav)).toBe(true)
  })

  it('004-US2-AS7: mid-range and high-end stay full quality', () => {
    for (const tier of ['mid-range', 'high-end'] as const) {
      expect(isLowVisuals(tier, fastNav)).toBe(false)
      expect(isUltraLowVisuals(tier, fastNav)).toBe(false)
    }
  })

  it('004-US2-AS7: the navigator heuristic still marks a 2-core / 4 GB machine ultra-low, whatever the tier', () => {
    const slowNav = { hardwareConcurrency: 2, deviceMemory: 4 }
    expect(isUltraLowVisuals('mid-range', slowNav)).toBe(true)
    expect(isLowVisuals('mid-range', slowNav)).toBe(true)
  })
})
