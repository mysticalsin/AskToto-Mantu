import { memo } from 'react'
import { PeekContent, usePeekView, type PeekBridges } from './peek/PeekContent'
import { peekAriaLabel, type PeekView } from './peek/peek-model'

/**
 * Auto-hide rest surface. Hide: invisible 1–8px hairline (cursor watch is the sensor).
 * Island: visible top-center peek capsule (hug-width OK) with the G52 read-only status row.
 * Right edge uses RightEdgeSidecar. A click reveals the overlay. History lives inside it.
 */
export const OverlayPeek = memo(function OverlayPeek({
  onReveal,
  stealth,
  rest = 'island',
  listening = 'off',
  bridges
}: {
  /** Reveal on hover/click/focus. Hide relies on main-process cursor watch, not this pad. */
  onReveal: () => void
  /** contentProtection is on — island peek keeps a contained multi-colour hint. */
  stealth: boolean
  /** `hide` is an invisible hairline. `island` is the always-visible peek. */
  rest?: 'hide' | 'island'
  /** App's listening chrome and degraded capture, shown only in the Island peek (Hide stays an 8×2 hairline). */
  listening?: 'off' | 'on' | 'degraded'
  /** Tests pass bridges; the app reads `window.toto`. */
  bridges?: PeekBridges
}): JSX.Element {
  if (rest === 'hide') {
    return (
      <div className="flex w-full justify-center">
        <button
          type="button"
          onClick={onReveal}
          onFocus={onReveal}
          title="Show Métis"
          aria-label="Show Métis"
          className="overlay-hide-target no-drag"
        />
      </div>
    )
  }
  return <IslandPeek onReveal={onReveal} stealth={stealth} listening={listening} bridges={bridges} />
})

function IslandPeek(props: {
  onReveal: () => void
  stealth: boolean
  listening: 'off' | 'on' | 'degraded'
  bridges?: PeekBridges
}): JSX.Element {
  const { view, reducedMotion } = usePeekView(props.listening !== 'off', props.listening === 'degraded', props.bridges)
  return (
    <OverlayPeekBody view={view} reducedMotion={reducedMotion} onReveal={props.onReveal} stealth={props.stealth} />
  )
}

/**
 * The Island capsule itself: one button labelled with the peek's full sentence. Hover, focus and click reveal the bar.
 */
export function OverlayPeekBody({
  view,
  reducedMotion,
  onReveal,
  stealth
}: {
  view: PeekView
  reducedMotion: boolean
  onReveal: () => void
  stealth: boolean
}): JSX.Element {
  const label = peekAriaLabel(view, Date.now())
  return (
    <div className="flex w-full justify-center">
      <button
        type="button"
        data-hug-width
        onPointerEnter={onReveal}
        onClick={onReveal}
        onFocus={onReveal}
        title={label}
        aria-label={label}
        className={['overlay-peek no-drag focus-ring', stealth ? 'overlay-peek--stealth' : ''].join(' ')}
      >
        {view.primary.kind === 'idle' && !view.quiet && view.pendingConfirms === 0 ? (
          <span className="overlay-peek__grip" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        ) : (
          <PeekContent view={view} reducedMotion={reducedMotion} />
        )}
      </button>
    </div>
  )
}
