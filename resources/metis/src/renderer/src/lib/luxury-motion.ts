/**
 * Shared luxury motion primitives: weighted spring physics, overscroll rubber-band resistance,
 * warm tooltip group timing (first 240ms, subsequent instant), and instant theme-switch lock.
 */

export const LUXURY_MOTION = {
  enterMs: 300,
  pressMs: 150,
  errorShakeMs: 360,
  directionMs: 280,
  tooltipFirstDelayMs: 240,
  tooltipWarmWindowMs: 420,
  /** Weighted, low-bounce luxury spring defaults. */
  spring: { stiffness: 280, damping: 28, mass: 1 },
  /** Non-uniform human stagger offsets (ms). */
  staggerMs: [0, 24, 52, 84, 120] as const
} as const

export interface SpringConfig {
  stiffness?: number
  damping?: number
  mass?: number
  restDelta?: number
  restVelocity?: number
}

export interface SpringState {
  value: number
  velocity: number
}

/** Advances a 1D weighted spring by `dtSec` seconds toward `target` (semi-implicit Euler). */
export function stepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: SpringConfig = {}
): { state: SpringState; settled: boolean } {
  const stiffness = config.stiffness ?? LUXURY_MOTION.spring.stiffness
  const damping = config.damping ?? LUXURY_MOTION.spring.damping
  const mass = config.mass ?? LUXURY_MOTION.spring.mass
  const restDelta = config.restDelta ?? 0.25
  const restVelocity = config.restVelocity ?? 0.5
  const dt = Math.min(Math.max(dtSec, 0), 0.05)

  const displacement = state.value - target
  const springForce = -stiffness * displacement
  const dampingForce = -damping * state.velocity
  const accel = (springForce + dampingForce) / mass
  const velocity = state.velocity + accel * dt
  const value = state.value + velocity * dt

  const settled = Math.abs(target - value) <= restDelta && Math.abs(velocity) <= restVelocity
  return settled
    ? { state: { value: target, velocity: 0 }, settled: true }
    : { state: { value, velocity }, settled: false }
}

/**
 * Progressive boundary resistance (rubber-band curve) when pulling past a list, sheet, or carousel edge.
 * Small pulls track near 1:1; deeper pulls resist smoothly and asymptotically approach `dimension`.
 */
export function applyRubberBand(overscrollPx: number, dimension = 180, factor = 0.55): number {
  if (!Number.isFinite(overscrollPx) || overscrollPx === 0) return 0
  const dim = Math.max(1, dimension)
  const abs = Math.abs(overscrollPx)
  const resisted = (abs * factor * dim) / (dim + abs * factor)
  return overscrollPx < 0 ? -resisted : resisted
}

/**
 * Runs a flick/drag release animation handing pointer velocity into a weighted spring.
 * Respects `prefers-reduced-motion: reduce` by settling immediately. Returns a cancel handle.
 */
export function animateSpringRelease(opts: {
  from: number
  to: number
  velocity: number
  config?: SpringConfig
  onUpdate: (value: number) => void
  onComplete?: () => void
}): () => void {
  const reduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced || typeof requestAnimationFrame !== 'function') {
    opts.onUpdate(opts.to)
    opts.onComplete?.()
    return () => {}
  }
  let raf = 0
  let cancelled = false
  let cur: SpringState = { value: opts.from, velocity: opts.velocity }
  let last = typeof performance !== 'undefined' ? performance.now() : Date.now()

  const tick = (now: number): void => {
    if (cancelled) return
    const dt = (now - last) / 1000
    last = now
    const next = stepSpring(cur, opts.to, dt, opts.config)
    cur = next.state
    opts.onUpdate(cur.value)
    if (next.settled) {
      opts.onComplete?.()
      return
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => {
    cancelled = true
    if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
  }
}

/**
 * Shared tooltip warm-group timing:
 * - First tooltip waits `firstDelayMs` (240ms) before showing.
 * - While any tooltip is open, or within `warmWindowMs` (420ms) of closing, the next tooltip opens instantly (0ms).
 */
export interface TooltipGroupController {
  enter(): number
  opened(): void
  leave(): void
  reset(): void
}

export function createTooltipGroup(
  firstDelayMs = LUXURY_MOTION.tooltipFirstDelayMs,
  warmWindowMs = LUXURY_MOTION.tooltipWarmWindowMs,
  now: () => number = () => Date.now()
): TooltipGroupController {
  let openCount = 0
  let lastClosedAt = -Infinity
  return {
    enter(): number {
      if (openCount > 0 || now() - lastClosedAt <= warmWindowMs) return 0
      return firstDelayMs
    },
    opened(): void {
      openCount += 1
    },
    leave(): void {
      if (openCount > 0) openCount -= 1
      lastClosedAt = now()
    },
    reset(): void {
      openCount = 0
      lastClosedAt = -Infinity
    }
  }
}

export const sharedTooltipGroup = createTooltipGroup()

/**
 * Temporarily disables CSS transitions across the document during an intentional theme or mode switch
 * (`.theme-switching * { transition: none !important; }`), re-enabling on the next paint frame.
 */
export function withInstantThemeSwitch(apply: () => void, doc?: Document): void {
  const root = (doc ?? (typeof document !== 'undefined' ? document : undefined))?.documentElement
  if (!root) {
    apply()
    return
  }
  root.classList.add('theme-switching')
  try {
    apply()
  } finally {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => root.classList.remove('theme-switching'))
      })
    } else {
      root.classList.remove('theme-switching')
    }
  }
}

/** Non-uniform stagger delay in ms for item `index` (feels human, never robotic). */
export function staggerDelayMs(index: number): number {
  if (index <= 0) return 0
  const table = LUXURY_MOTION.staggerMs
  if (index < table.length) return table[index]
  return table[table.length - 1] + (index - table.length + 1) * 32
}
