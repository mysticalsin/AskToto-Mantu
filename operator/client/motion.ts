/**
 * Motion helpers operator/client/motion-bind.ts calls. Vanilla `motion/mini` (WAAPI-backed,
 * no JS animation engine), so the bundle only pays for `animate()` itself.
 * `prefers-reduced-motion: reduce` collapses every animation below to an instant state set.
 * `reduceMotion()` follows the OS preference, read at load and again on change, so callers
 * do not re-query matchMedia themselves.
 *
 * Easing values mirror operator/src/spa/css.ts's `--ease-spring` and `--ease-color` tokens
 * as cubic-bezier point arrays, the shape motion/mini's `easing` option accepts.
 */
import { animate } from 'motion/mini'

/** cubic-bezier(.23,1,.32,1) -- transform/layout, 200-350ms (css.ts --ease-spring). */
const EASE_SPRING: [number, number, number, number] = [0.23, 1, 0.32, 1]
/** cubic-bezier(.32,.72,0,1) -- colour, 150ms (css.ts --ease-color). */
const EASE_COLOR: [number, number, number, number] = [0.32, 0.72, 0, 1]

let reduced = false

function readReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

try {
  reduced = readReducedMotion()
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
  const onChange = (): void => {
    reduced = mq.matches
  }
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange)
} catch {
  /* no matchMedia (non-browser test context): stay with the default, motion enabled */
}

/** OS/browser reduced-motion preference, re-read on change. */
export function reduceMotion(): boolean {
  return reduced
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

/**
 * Count-up on a KPI numeral, 800ms, meant for first render only (plan 3.5: "the numbers are
 * the page"). Drives the element's text content directly with rAF rather than motion/mini,
 * since animating displayed digits is not a CSS-animatable property. Reduced motion: the final
 * value is set instantly, no interpolation.
 */
export function countUp(
  el: HTMLElement,
  to: number,
  opts: { duration?: number; format?: (n: number) => string; from?: number } = {}
): void {
  const format = opts.format ?? ((n: number) => Math.round(n).toLocaleString('en-US'))
  const from = opts.from ?? 0
  if (reduceMotion()) {
    el.textContent = format(to)
    return
  }
  const duration = opts.duration ?? 800
  const start = performance.now()
  function tick(now: number): void {
    const elapsed = now - start
    const progress = duration <= 0 ? 1 : Math.min(1, elapsed / duration)
    const value = from + (to - from) * easeOutCubic(progress)
    el.textContent = format(value)
    if (progress < 1) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/**
 * Value flash: an --accent-soft wash that fades out over 600ms (plan 3.5), for any number that
 * changed during a live refresh. Reduced motion: no-op -- the new value is already visible as
 * text, the wash itself carries no information beyond emphasis.
 */
export function flash(el: HTMLElement): void {
  if (reduceMotion()) return
  animate(
    el,
    { backgroundColor: ['color-mix(in srgb, var(--accent-soft) 100%, transparent)', 'transparent'] },
    { duration: 0.6, ease: EASE_COLOR }
  )
}

/**
 * Stagger-in: 40ms per row by default (plan 3.5), for rows that arrive from a live refresh or a
 * "load older" page. Some sections name a different cadence (plan 6.10b: connector rows stagger
 * in 30ms) -- pass `ms` for those, added after the fact so every existing call keeps its 40ms
 * default unchanged. Reduced motion: every row's opacity is set to 1 instantly, no delay, no
 * transform -- a batch still "arrives" but without motion.
 */
export function staggerIn(els: ArrayLike<HTMLElement>, ms = 40): void {
  const list = Array.from(els)
  if (reduceMotion()) {
    for (const el of list) el.style.opacity = '1'
    return
  }
  list.forEach((el, i) => {
    animate(
      el,
      { opacity: [0, 1], transform: ['translateY(4px)', 'translateY(0)'] },
      { duration: 0.3, delay: (i * ms) / 1000, ease: EASE_SPRING }
    )
  })
}

let beaconKeyframesInstalled = false

/** One `<style>` tag, installed once, for the infinite beacon halo (plan 3.5: "the only
 *  infinite loops on the page"). Kept out of css.ts because it is purely a motion detail, not a
 *  layout or token rule, and only ever needed once a beacon actually renders. */
function ensureBeaconKeyframes(): void {
  if (beaconKeyframesInstalled) return
  beaconKeyframesInstalled = true
  const style = document.createElement('style')
  style.textContent =
    '@keyframes metis-beacon-halo{0%{box-shadow:0 0 0 0 color-mix(in srgb, var(--live) 55%, transparent)}100%{box-shadow:0 0 0 14px color-mix(in srgb, var(--live) 0%, transparent)}}'
  document.head.appendChild(style)
}

/**
 * Beacon pulse: a 2.4s halo on live seats on the map and the rail's live dot (plan 3.5). The
 * only motion allowed to loop forever. Reduced motion: the beacon stays a plain, static dot --
 * still "live", just not animated.
 */
export function beacon(el: HTMLElement): void {
  if (reduceMotion()) return
  ensureBeaconKeyframes()
  el.style.animation = 'metis-beacon-halo 2.4s cubic-bezier(0.32, 0.72, 0, 1) infinite'
}

/**
 * Grow a bar from its baseline via `transform: scale{X,Y}` (plan 3.5b: mini bars, full-row
 * table bars, usage bars). Orientation is inferred from the element's own box: taller than wide
 * grows from the bottom (scaleY), wider than tall grows from the left (scaleX) -- callers never
 * need to say which axis their bar uses. `delay` is in ms, matching the per-bar stagger the plan
 * asks for (e.g. 20ms per mini bar). Reduced motion: the bar is shown at full size, no growth.
 * Accepts an SVG element too (visitorsBars()' `<rect>` bars): `transform` and
 * `getBoundingClientRect()` work the same way there.
 */
export function growBar(el: HTMLElement | SVGElement, ms = 400, delay = 0): void {
  if (reduceMotion()) {
    el.style.transform = 'none'
    return
  }
  const rect = el.getBoundingClientRect()
  const vertical = rect.height >= rect.width
  el.style.transformOrigin = vertical ? 'bottom' : 'left'
  const axis = vertical ? 'scaleY' : 'scaleX'
  animate(el, { transform: [`${axis}(0)`, `${axis}(1)`] }, { duration: ms / 1000, delay: delay / 1000, ease: EASE_SPRING })
}

/**
 * Pop: scale(.8) to scale(1) with a fade-in, spring easing (plan 3.5b: delta chips, tier
 * badges, city dots). One-shot entrance, not a loop. Reduced motion: the element is shown at
 * full scale and opacity instantly.
 */
export function pop(el: HTMLElement): void {
  if (reduceMotion()) {
    el.style.opacity = '1'
    el.style.transform = 'none'
    return
  }
  animate(el, { transform: ['scale(0.8)', 'scale(1)'], opacity: [0, 1] }, { duration: 0.28, ease: EASE_SPRING })
}
