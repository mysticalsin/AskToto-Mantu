import { MODE_DRAWS, resolvePreset, type OrbSize, type OrbState } from 'thinking-orbs'
import { ORB_STATE } from './bar-pill-orb'
import { currentDevicePixelRatio, orbBackingDpr, sizeOrbCanvas } from './orb-backing'
import { orbClockSeconds, prefersReducedMotion, restingOrbRate } from './orb-motion'

/** thinking-orbs' own reduced-motion pose (its ThinkingOrb draws t = 0.6 and stops). */
export const PACKAGE_REDUCED_POSE_T = 0.6

/**
 * Whose live loop takes over after the first frame:
 * - `package`: stock ThinkingOrb (AgentStatus). Under OS reduce it holds its
 *   static pose, so the first frame matches it.
 * - `brand`: BrandThinkingOrb (Bar Circle, Settings Circle card). Under OS reduce
 *   it holds the same static pose. The live loop is stopped, not slowed.
 */
export type OrbFirstFrameClock = 'package' | 'brand'

/**
 * Paint one orb frame through the package engine before the browser's first
 * paint. thinking-orbs draws in useEffect (after paint), which would leave a
 * blank canvas beside the caption for a frame. We do not rewrite their renderer.
 * The pose is on the same clock as the loop that takes over (`clock`), so the handoff never jumps.
 */
export function paintOrbFirstFrame(
  canvas: HTMLCanvasElement,
  state: OrbState,
  size: OrbSize,
  dark: boolean,
  minDpr = 1,
  clock: OrbFirstFrameClock = 'package'
): void {
  // Same backing rule as the live loop (lib/orb-backing.ts), so the handoff never re-sizes the canvas.
  const dpr = orbBackingDpr(currentDevicePixelRatio(), minDpr)
  sizeOrbCanvas(canvas, size, dpr)
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const { mode, speed, opts } = resolvePreset(state, size)
  const draw = MODE_DRAWS[mode]
  if (!draw) return
  const reduced = prefersReducedMotion()
  const packageStill = reduced
  const rate = restingOrbRate(speed, clock === 'brand' && state === ORB_STATE.idle)
  const t = packageStill ? PACKAGE_REDUCED_POSE_T : orbClockSeconds(performance.now(), rate, reduced)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, size, size)
  draw(ctx, size, t, dark, opts)
}
