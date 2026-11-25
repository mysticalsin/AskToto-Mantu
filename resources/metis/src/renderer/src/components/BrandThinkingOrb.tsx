import { useEffect, useRef, type CanvasHTMLAttributes } from 'react'
import { MODE_DRAWS, resolvePreset, type OrbState, type OrbTheme } from 'thinking-orbs'
import { ORB_STATE } from '../lib/bar-pill-orb'
import { createFrameLoop, orbFrameBudget } from '../lib/decorative-frame-loop'
import { currentDevicePixelRatio, orbBackingDpr, sizeOrbCanvas, subscribeDevicePixelRatio } from '../lib/orb-backing'
import {
  createOrbLoopController,
  orbClockSeconds,
  prefersReducedMotion,
  subscribeReducedMotion
} from '../lib/orb-motion'

/**
 * Jakub thinking-orb for the Métis Bar / Settings Circle.
 * Always animates: Windows Show animations off maps to OS reduce media query
 * and the stock ThinkingOrb freezes to one frame — that killed the product identity.
 * OS reduce slows the clock instead (lib/orb-motion.ts): gentle, never frozen.
 * Pauses only when the overlay is hidden (document or main's overlay signal) or the host is off-screen.
 * Focus and input idleness change the cadence (lib/decorative-frame-loop.ts), never stop it: round-7 QA
 * found the resting Circle frozen by the decorative idle gate.
 * The backing store follows lib/orb-backing.ts with the caller's floor, the same rule as the first frame,
 * and is re-sized when the window moves to a display with another pixel ratio.
 */
export function BrandThinkingOrb({
  state = 'solving',
  size = 64,
  theme = 'dark',
  speed = 1,
  animate = true,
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
    const rate = presetSpeed * speed
    let reduced = prefersReducedMotion()
    const paint = (t: number): void => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, size, size)
      draw(ctx, size, t, dark, opts)
    }
    const paintNow = (): void => paint(orbClockSeconds(performance.now(), rate, reduced))
    // The resting orb paints at 60 fps with the user's focus or pointer and 30 fps otherwise.
    // Every other state runs at the 60 fps cap.
    const resting = state === ORB_STATE.idle
    let engaged = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    let pointerInside = false
    const loop = createFrameLoop(paintNow, () => orbFrameBudget({ resting, engaged: engaged || pointerInside }))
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
    paintNow()
    const unsubscribeDpr = subscribeDevicePixelRatio((next) => {
      dpr = orbBackingDpr(next, minDpr)
      sizeOrbCanvas(canvas, size, dpr)
      paintNow()
    })
    if (!animate) {
      return unsubscribeDpr
    }
    // No IntersectionObserver: treat the canvas as on screen. With one, wait for its first report.
    let onScreen = typeof IntersectionObserver === 'undefined'
    const controller = createOrbLoopController(loop, {
      animate,
      documentHidden: () => document.visibilityState === 'hidden',
      onScreen: () => onScreen
    })
    syncLoop = controller.sync
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry.isIntersecting
            syncLoop()
          })
        : null
    io?.observe(canvas)
    const onVis = (): void => syncLoop()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointerover', onPointerOver)
    document.addEventListener('pointerout', onPointerOut)
    const unsubscribeReduced = subscribeReducedMotion((next) => {
      reduced = next
      paintNow()
    })
    syncLoop()
    return () => {
      controller.dispose()
      loop.stop()
      unsubscribeDpr()
      unsubscribeReduced()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointerout', onPointerOut)
    }
  }, [state, size, dark, speed, animate, minDpr])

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
