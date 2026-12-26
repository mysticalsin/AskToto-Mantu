import { memo, type FocusEvent, type MouseEvent } from 'react'
import { LiquidIslandCanvas, RECORD_SATELLITE_HIT_RATIO } from './peek/LiquidIslandCanvas'
import { PeekContent, usePeekView, type PeekBridges } from './peek/PeekContent'
import { peekAriaLabel, type PeekView } from './peek/peek-model'

/**
 * Auto-hide rest surface. Hide: invisible 1–8px hairline (cursor watch is the sensor).
 * Island: visible top-center liquid-morph capsule (hug-width OK). Click the left capsule to open Métis,
 * or click the detached right satellite circle to start/stop recording directly without expanding the bar.
 * Right edge uses RightEdgeSidecar.
 */
export const OverlayPeek = memo(function OverlayPeek({
  onReveal,
  onToggleListen,
  stealth,
  rest = 'island',
  listening = 'off',
  bridges
}: {
  /** Reveal on click/focus or deliberate hover dwell. Hide relies on main-process cursor watch, not this pad. */
  onReveal: () => void
  /** Start/stop recording directly when clicking the detached liquid satellite circle in Island mode. */
  onToggleListen?: () => void
  /** contentProtection is on — island peek keeps a contained multi-colour hint. */
  stealth: boolean
  /** `hide` is an invisible hairline. `island` is the always-visible liquid-morph pill. */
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
  return (
    <IslandPeek
      onReveal={onReveal}
      onToggleListen={onToggleListen}
      stealth={stealth}
      listening={listening}
      bridges={bridges}
    />
  )
})

function IslandPeek(props: {
  onReveal: () => void
  onToggleListen?: () => void
  stealth: boolean
  listening: 'off' | 'on' | 'degraded'
  bridges?: PeekBridges
}): JSX.Element {
  const { view, reducedMotion } = usePeekView(props.listening !== 'off', props.listening === 'degraded', props.bridges)
  return (
    <OverlayPeekBody
      view={view}
      reducedMotion={reducedMotion}
      onReveal={props.onReveal}
      onToggleListen={props.onToggleListen}
      stealth={props.stealth}
      recording={props.listening !== 'off'}
    />
  )
}

/**
 * The Island capsule itself: one hook-free button labelled with the peek's full sentence.
 * Hover smoothly keeps the liquid satellite circle open so you can click it to start/stop recording;
 * clicking the main capsule reveals the full bar immediately.
 */
export function OverlayPeekBody({
  view,
  reducedMotion,
  onReveal,
  onToggleListen,
  stealth,
  recording = false
}: {
  view: PeekView
  reducedMotion: boolean
  onReveal: () => void
  onToggleListen?: () => void
  stealth: boolean
  recording?: boolean
}): JSX.Element {
  const label = peekAriaLabel(view, Date.now())
  const isRecording = recording || view.primary.kind === 'listening'

  const isSatellitePointerHit = (e: MouseEvent<HTMLButtonElement> | undefined): boolean => {
    if (!onToggleListen || !e || !e.currentTarget) return false
    const isPointer = typeof e.detail === 'number' ? e.detail > 0 : e.clientX > 0
    if (!isPointer) return false
    const rect = e.currentTarget.getBoundingClientRect()
    return rect.width > 0 && (e.clientX - rect.left) / rect.width >= RECORD_SATELLITE_HIT_RATIO
  }

  const handleMouseDown = (e: MouseEvent<HTMLButtonElement>): void => {
    // Prevent mousedown focus from firing before click when aiming at the satellite record circle.
    if (isSatellitePointerHit(e)) {
      e.preventDefault()
    }
  }

  const handleFocus = (e: FocusEvent<HTMLButtonElement>): void => {
    // Only keyboard focus (:focus-visible) should expand the bar; pointer clicks route through handleClick.
    if (!e?.currentTarget || typeof e.currentTarget.matches !== 'function' || e.currentTarget.matches(':focus-visible')) {
      onReveal()
    }
  }

  const handleClick = (e?: MouseEvent<HTMLButtonElement>): void => {
    // Pointer click on the detached right satellite circle toggles recording directly without expanding the bar.
    if (isSatellitePointerHit(e)) {
      e?.stopPropagation()
      onToggleListen?.()
      return
    }
    onReveal()
  }

  return (
    <div className="flex w-full justify-center">
      <button
        type="button"
        data-hug-width
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onFocus={handleFocus}
        title={label}
        aria-label={label}
        className={['overlay-peek no-drag focus-ring', stealth ? 'overlay-peek--stealth' : ''].join(' ')}
      >
        <LiquidIslandCanvas
          view={view}
          reducedMotion={reducedMotion}
          stealth={stealth}
          recording={isRecording}
          canToggleRecord={Boolean(onToggleListen)}
          baseTitle={label}
        />
        {onToggleListen ? (
          <span
            aria-hidden="true"
            className="overlay-peek__record-hit"
            data-metis-meeting-start={!isRecording ? '' : undefined}
          />
        ) : null}
        <span className="overlay-peek__sr" aria-hidden="true">
          {view.primary.kind === 'idle' && !view.quiet && view.pendingConfirms === 0 ? (
            <span className="overlay-peek__grip">
              <span />
              <span />
              <span />
            </span>
          ) : (
            <PeekContent view={view} reducedMotion={reducedMotion} />
          )}
        </span>
      </button>
    </div>
  )
}
