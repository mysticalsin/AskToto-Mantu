import { useEffect, useLayoutEffect, useRef } from 'react'
import { useWindowDrag } from '../lib/window-drag'
import { BAR_PILL_VISIBLE_PX, shouldAnimateOrb, type OrbMood } from '../lib/bar-pill-orb'
import { resolveJarvisOrbState } from '../lib/jarvis-orb-state'
import { orbIsProducing } from '../lib/bar-pill-orb'
import { prefersReducedMotion, subscribeReducedMotion } from '../lib/orb-motion'
import type { JarvisOrbHandle } from '../lib/jarvis-orb'

/**
 * Jarvis circle. Real tonys-jarvis / jarvis2.0 particle cloud, sized to the 41 pill.
 * Not CSS rings. Not a gray box. Not a static Métis M.
 *
 * Three.js loads only when this orb mounts (dynamic import). Exclusive Act 1 must not
 * pay WebGL parse/compile before the lady+planet poster paints.
 *
 * Reduced motion, on macOS and Windows, passes reducedMotion so the engine paints one
 * frame and does not run its loop. Flipping the query off mounts the loop again.
 * An unselected picker card stays frozen even when reduced motion is off.
 * A motion scale of 0 is never passed: the engine would treat it as full speed.
 */
export function ObsidianOrb({
  onActivate,
  title,
  ariaLabel,
  enableDrag = false,
  hugWidth = false,
  orbMood = 'idle',
  listening = false,
  preview = false,
  animate = true
}: {
  onActivate: () => void
  title: string
  ariaLabel: string
  enableDrag?: boolean
  hugWidth?: boolean
  orbMood?: OrbMood
  listening?: boolean
  /** Settings card: same particle orb as Bar, not a button. */
  preview?: boolean
  /** Settings picker: freeze non-selected card (no second WebGL rAF). */
  animate?: boolean
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const handleRef = useRef<JarvisOrbHandle | null>(null)
  const orbState = resolveJarvisOrbState({ mood: orbMood, listening })
  const latestStateRef = useRef(orbState)
  latestStateRef.current = orbState
  const producing = orbIsProducing(orbMood)
  const latestProducingRef = useRef(producing)
  latestProducingRef.current = producing
  // The drag hook owns the one click-versus-drag decision: it swallows the click that ends a real drag, so a
  // click that reaches onClick is always a click.
  const drag = useWindowDrag(undefined, { armOnControls: true, deadZonePx: 8 })

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    let held: boolean | null = null
    let createOrb: typeof import('../lib/jarvis-orb').createJarvisOrb | null = null

    const mountOrb = (reduced: boolean): void => {
      const target = canvasRef.current
      if (cancelled || !createOrb || !target) return
      const still = !animate || !shouldAnimateOrb(reduced)
      if (still === held && handleRef.current) return
      // reducedMotion is fixed at creation, so a query flip mounts again.
      // three r143 dispose keeps the canvas context; the next renderer reuses it.
      handleRef.current?.dispose()
      handleRef.current = null
      const handle = createOrb(target, {
        reducedMotion: still,
        state: latestStateRef.current,
        hostPx: BAR_PILL_VISIBLE_PX,
        onContextRestored: () => {
          if (cancelled) return
          held = null
          mountOrb(prefersReducedMotion())
        }
      })
      handleRef.current = handle
      held = still
      handle?.setState(latestStateRef.current, latestProducingRef.current)
    }

    // Dynamic import keeps three.js out of the exclusive-onboarding first-paint chunk.
    void import('../lib/jarvis-orb').then(({ createJarvisOrb }) => {
      if (cancelled || !canvasRef.current) return
      createOrb = createJarvisOrb
      mountOrb(prefersReducedMotion())
    })
    const unsubscribeReduced = subscribeReducedMotion((reduced) => {
      mountOrb(reduced)
    })
    return () => {
      cancelled = true
      unsubscribeReduced()
      handleRef.current?.dispose()
      handleRef.current = null
    }
  }, [animate])

  useEffect(() => {
    handleRef.current?.setState(orbState, producing)
  }, [orbState, producing])

  const orb = (
    <span className="obsidian-orb" aria-hidden="true">
      <canvas
        ref={canvasRef}
        className="obsidian-orb__canvas"
        width={BAR_PILL_VISIBLE_PX * 2}
        height={BAR_PILL_VISIBLE_PX * 2}
      />
    </span>
  )

  if (preview) {
    return (
      <span
        className="aw-orb aw-orb--obsidian no-drag"
        data-bar-pill-orb
        data-orb-preview
        data-orb-style="obsidian"
        data-orb-engine="jarvis-particles"
        data-orb-diagram-engine="jarvis-particles"
        data-orb-state={orbState}
        data-orb-visible={BAR_PILL_VISIBLE_PX}
        aria-hidden="true"
      >
        {orb}
      </span>
    )
  }

  return (
    <button
      {...(enableDrag ? drag : {})}
      type="button"
      data-hug-width={hugWidth || undefined}
      data-bar-pill-orb
      data-orb-style="obsidian"
      data-orb-engine="jarvis-particles"
      data-orb-state={orbState}
      data-orb-visible={BAR_PILL_VISIBLE_PX}
      title={title}
      aria-label={ariaLabel}
      onClick={onActivate}
      className="aw-orb aw-orb--obsidian no-drag focus-ring"
    >
      {orb}
    </button>
  )
}
