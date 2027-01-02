import { useEffect, useRef, type CanvasHTMLAttributes } from 'react'
import { MODE_DRAWS, resolvePreset, type OrbState, type OrbTheme } from 'thinking-orbs'
import { ORB_STATE, shouldAnimateOrb } from '../lib/bar-pill-orb'
import { createFrameLoop, orbFrameBudget } from '../lib/decorative-frame-loop'
import { currentDevicePixelRatio, orbBackingDpr, sizeOrbCanvas, subscribeDevicePixelRatio } from '../lib/orb-backing'
import { PACKAGE_REDUCED_POSE_T } from '../lib/orb-first-frame'
import {
  createDeferredPaint,
  createOrbClock,
  createOrbLoopController,
  overlayHidden,
  prefersReducedMotion,
  restingOrbRate,
  subscribeReducedMotion
} from '../lib/orb-motion'

/**
 * Jakub thinking-orb for the Métis Bar / Settings Circle.
 * The frame loop runs only when `animate` is true and `shouldAnimateOrb` is true.
 * Reduced motion paints the package still frame (t = 0.6) and stops the clock.
 * macOS and Windows share that path. Flipping the query off starts the loop again.
 * Picker cards with `animate={false}` stay on one frame even when motion is allowed.
 * Pauses when the overlay is hidden or the host is off-screen.
 * Focus and pointer change the cadence (lib/decorative-frame-loop.ts) while motion is allowed.
 * Round-7 QA: the decorative idle gate froze the resting Circle, so idleness never stops it.
 * The backing store follows lib/orb-backing.ts with the caller's floor, the same rule as the first frame,
 * and is re-sized when the window moves to a display with another pixel ratio.
 * One-off repaints (mount, state, pixel ratio, reduced motion) wait while the overlay is hidden and run once
 * on show.
 */
export function BrandThinkingOrb({
  state = 'solving',
  size = 64,
  theme = 'dark',
  speed = 1,
  animate = true,
  calm = state === 'listening',
  idle,
  minDpr = 1,
  className,
  ...rest
}: {
  state?: OrbState
  size?: 64 | 20
  theme?: OrbTheme
  speed?: number
  /** Settings picker: only the selected card keeps a live rAF. */
  animate?: boolean
  /** Waiting, not producing: the calm frame rate instead of the full one. */
  calm?: boolean
  /** Defaults to the resting `solving` state. AgentStatus draws `solving` while an answer is in flight. */
  idle?: boolean
  /** Backing-store floor. The Bar Circle passes BAR_PILL_BACKING_DPR, as its first frame does. */
  minDpr?: number
  className?: string
} & Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'style'>): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const dark = theme !== 'light'

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let dpr = orbBackingDpr(currentDevicePixelRatio(), minDpr)
    sizeOrbCanvas(canvas, size, dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const { mode, speed: presetSpeed, opts } = resolvePreset(state, size)
    const draw = MODE_DRAWS[mode]
    const resting = idle ?? state === ORB_STATE.idle
    const rate = restingOrbRate(presetSpeed * speed, resting)
    // The still pose does not use this clock. Reduced motion stops the loop, so resume stays at full rate.
    const clock = createOrbClock(rate, false, performance.now())
    let moving = shouldAnimateOrb(prefersReducedMotion())
    const paint = (t: number): void => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, size, size)
      draw(ctx, size, t, dark, opts)
    }
    const paintNow = (): void => {
      paint(moving ? clock.seconds(performance.now()) : PACKAGE_REDUCED_POSE_T)
    }
    const surfaceHidden = (): boolean => document.visibilityState === 'hidden' || overlayHidden()
    const deferred = createDeferredPaint(paintNow, surfaceHidden)
    // Resting and waiting paint slowly, answering at full rate. Reduced motion never reaches this budget.
    let engaged = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    let pointerInside = false
    const loop = createFrameLoop(paintNow, () => orbFrameBudget({ resting, calm, engaged: engaged || pointerInside }))
    // Assigned once the loop controller exists.
    let syncLoop = (): void => {}
    const onFocus = (): void => {
      engaged = true
      syncLoop()
    }
    const onBlur = (): void => {
      engaged = false
      syncLoop()
    }
    const onPointerOver = (): void => {
      pointerInside = true
      syncLoop()
    }
    const onPointerOut = (event: PointerEvent): void => {
      if (!event.relatedTarget) pointerInside = false
      syncLoop()
    }
    deferred.request()
    const unsubscribeDpr = subscribeDevicePixelRatio((next) => {
      dpr = orbBackingDpr(next, minDpr)
      sizeOrbCanvas(canvas, size, dpr)
      deferred.request()
    })
    if (!animate) {
      return () => {
        unsubscribeDpr()
        deferred.dispose()
      }
    }
    // No IntersectionObserver: treat the canvas as on screen. With one, wait for its first report.
    let onScreen = typeof IntersectionObserver === 'undefined'
    const policy = {
      animate: moving,
      documentHidden: () => document.visibilityState === 'hidden',
      onScreen: () => onScreen
    }
    const controller = createOrbLoopController(loop, policy)
    syncLoop = controller.sync
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry.isIntersecting
            syncLoop()
          })
        : null
    io?.observe(canvas)
    const onVis = (): void => {
      syncLoop()
      deferred.flush()
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointerover', onPointerOver)
    document.addEventListener('pointerout', onPointerOut)
    const unsubscribeReduced = subscribeReducedMotion((next) => {
      moving = shouldAnimateOrb(next)
      policy.animate = moving
      if (!policy.animate) {
        loop.stop()
        deferred.request()
      } else {
        syncLoop()
      }
    })
    syncLoop()
    return () => {
      controller.dispose()
      loop.stop()
      deferred.dispose()
      unsubscribeDpr()
      unsubscribeReduced()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointerout', onPointerOut)
    }
  }, [state, size, dark, speed, animate, calm, idle, minDpr])

  return (
    <canvas
      ref={ref}
      className={className}
      role="img"
      style={{ width: size, height: size, display: 'block' }}
      {...rest}
    />
  )
}
