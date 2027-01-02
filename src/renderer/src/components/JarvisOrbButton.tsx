import { useLayoutEffect, useRef } from 'react'
import { BrandThinkingOrb } from './BrandThinkingOrb'
import { useWindowDrag } from '../lib/window-drag'
import { paintOrbFirstFrame } from '../lib/orb-first-frame'
import { overlayHidden } from '../lib/orb-motion'
import {
  BAR_ORB_SPEED,
  BAR_ORB_THEME,
  BAR_PILL_BACKING_DPR,
  BAR_PILL_BACKING_PX,
  BAR_PILL_SIZE_PX,
  BAR_PILL_VISIBLE_PX,
  ORB_STATE,
  orbIsProducing,
  resolveBarOrbState,
  shouldShowOrbRecDot,
  type OrbMood
} from '../lib/bar-pill-orb'

/**
 * Thinking-orb circle. Package canvas stays 64 (avatar) with 2x backing.
 * Visible host is 41. Never a muddy 1x CSS downscale. Never a stadium pill.
 */
export function JarvisOrbButton({
  onActivate,
  orbMood = 'idle',
  listening = false,
  title,
  ariaLabel,
  enableDrag = false,
  hugWidth = false,
  preview = false,
  animate = true
}: {
  onActivate: () => void
  orbMood?: OrbMood
  listening?: boolean
  title: string
  ariaLabel: string
  enableDrag?: boolean
  hugWidth?: boolean
  /** Settings card: same ThinkingOrb as Bar, not a button, not the 22px CSS disc. */
  preview?: boolean
  /** Settings picker: freeze non-selected card to one frame. */
  animate?: boolean
}): JSX.Element {
  const hostRef = useRef<HTMLSpanElement>(null)
  const orbState = resolveBarOrbState({ mood: orbMood, listening })
  const showRec = shouldShowOrbRecDot(listening)

  // The drag hook owns the one click-versus-drag decision: it swallows the click that ends a real drag, so a
  // click that reaches onClick is always a click.
  const drag = useWindowDrag(undefined, { armOnControls: true, deadZonePx: 8 })

  useLayoutEffect(() => {
    const canvas = hostRef.current?.querySelector('canvas')
    // Behind a hidden overlay the Circle's deferred paint draws this pose on show instead.
    if (!canvas || overlayHidden()) return
    paintOrbFirstFrame(canvas, orbState, BAR_PILL_SIZE_PX, true, BAR_PILL_BACKING_DPR, 'brand')
  }, [orbState])

  const orb = (
    <>
      <span
        ref={hostRef}
        className={preview ? 'overlay-orb-diagram__jakub-host aw-orb__host' : 'aw-orb__host'}
        aria-hidden="true"
      >
        <BrandThinkingOrb
          state={orbState}
          size={BAR_PILL_SIZE_PX}
          theme={BAR_ORB_THEME}
          speed={BAR_ORB_SPEED}
          animate={animate}
          // Listening and connecting only wait. `solving` is the resting state and has its own, slower rate.
          calm={orbState !== ORB_STATE.idle && !orbIsProducing(orbMood)}
          minDpr={BAR_PILL_BACKING_DPR}
          className="aw-orb__canvas"
          aria-hidden="true"
          aria-label=""
        />
      </span>
      {showRec ? <span className="aw-orb__rec rec-dot" data-orb-rec aria-hidden="true" /> : null}
    </>
  )

  if (preview) {
    return (
      <span
        className="overlay-orb-diagram__jakub--live aw-orb no-drag"
        data-bar-pill-orb
        data-orb-preview
        data-orb-diagram-engine="thinking-orbs"
        data-orb-mood={orbMood}
        data-orb-state={orbState}
        data-orb-visible={BAR_PILL_VISIBLE_PX}
        data-orb-backing={BAR_PILL_BACKING_PX}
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
      data-orb-mood={orbMood}
      data-orb-state={orbState}
      data-orb-visible={BAR_PILL_VISIBLE_PX}
      data-orb-backing={BAR_PILL_BACKING_PX}
      data-orb-listening={listening || undefined}
      title={title}
      aria-label={ariaLabel}
      onClick={onActivate}
      className="aw-orb no-drag focus-ring"
    >
      {orb}
    </button>
  )
}
