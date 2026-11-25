import { useEffect, useLayoutEffect, useRef } from 'react'
import { useWindowDrag } from '../lib/window-drag'
import { BAR_PILL_VISIBLE_PX, type OrbMood } from '../lib/bar-pill-orb'
import { resolveJarvisOrbState } from '../lib/jarvis-orb-state'
import { orbMotionScale, prefersReducedMotion, subscribeReducedMotion } from '../lib/orb-motion'
import type { JarvisOrbHandle } from '../lib/jarvis-orb'

/**
 * Jarvis circle. Real tonys-jarvis / jarvis2.0 particle cloud, sized to the 41 pill.
 * Not CSS rings. Not a gray box. Not a static Métis M.
 *
 * Three.js loads only when this orb mounts (dynamic import) — exclusive Act 1 must not
 * pay WebGL parse/compile before the lady+planet poster paints.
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
  // The drag hook owns the one click-versus-drag decision: it swallows the click that ends a real drag, so a
  // click that reaches onClick is always a click.
  const drag = useWindowDrag(undefined, { armOnControls: true, deadZonePx: 8 })

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    // Brand chrome: always animate on the live Bar. Windows "Show animations" off
    // maps to prefers-reduced-motion and was freezing the Jarvis pill to one frame;
    // OS reduce now slows the cloud instead (lib/orb-motion.ts), never freezes it.
    // Settings picker freezes the non-selected card (animate=false) so Circle+Jarvis
    // never run two live rAF/WebGL loops side by side.
    // Dynamic import keeps three.js out of the exclusive-onboarding first-paint chunk.
    void import('../lib/jarvis-orb').then(({ createJarvisOrb }) => {
      if (cancelled || !canvasRef.current) return
      const handle = createJarvisOrb(canvasRef.current, {
        reducedMotion: !animate,
        motionScale: orbMotionScale(prefersReducedMotion()),
        state: latestStateRef.current,
        hostPx: BAR_PILL_VISIBLE_PX
      })
      handleRef.current = handle
      handle?.setState(latestStateRef.current)
    })
    const unsubscribeReduced = subscribeReducedMotion((reduced) => {
      handleRef.current?.setMotionScale(orbMotionScale(reduced))
    })
    return () => {
      cancelled = true
      unsubscribeReduced()
      handleRef.current?.dispose()
      handleRef.current = null
    }
  }, [animate])

  useEffect(() => {
    handleRef.current?.setState(orbState)
  }, [orbState])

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
