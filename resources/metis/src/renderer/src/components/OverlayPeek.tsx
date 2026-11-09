import { memo, useState } from 'react'
import { PeekContent, usePeekView, type PeekBridges } from './peek/PeekContent'
import { peekAriaLabel, type PeekView } from './peek/peek-model'
import { totoMembers } from './voice/use-bridge-state'

type OpenHome = () => Promise<boolean>

/** The overlay's one Home capability (G51), or undefined where the bridge is missing (tests, an older preload). */
export function liveOpenHome(): OpenHome | undefined {
  const openHome = totoMembers().openHome
  return typeof openHome === 'function' ? (openHome as OpenHome) : undefined
}

/** A click that opens Home, and reveals the bar instead when main says Home cannot open yet (onboarding not done). */
export function openHomeOrReveal(openHome: OpenHome, onReveal: () => void): () => void {
  return () =>
    void openHome()
      .then((opened) => {
        if (!opened) onReveal()
      })
      .catch(onReveal)
}

/**
 * Auto-hide rest surface. Hide: invisible 1–8px hairline (cursor watch is the sensor).
 * Island: visible top-center peek capsule (hug-width OK) with the G52 read-only status row.
 * Right edge uses RightEdgeSidecar.
 */
export const OverlayPeek = memo(function OverlayPeek({
  onReveal,
  stealth,
  rest = 'island',
  listening = 'off',
  bridges,
  openHome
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
  /** Click on the Island peek opens Home (G51). Tests pass it; the app reads `window.toto.openHome`. */
  openHome?: OpenHome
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
    <IslandPeek onReveal={onReveal} stealth={stealth} listening={listening} bridges={bridges} openHome={openHome} />
  )
})

function IslandPeek(props: {
  onReveal: () => void
  stealth: boolean
  listening: 'off' | 'on' | 'degraded'
  bridges?: PeekBridges
  openHome?: OpenHome
}): JSX.Element {
  const { view, reducedMotion } = usePeekView(props.listening !== 'off', props.listening === 'degraded', props.bridges)
  const [bridge] = useState(() => props.openHome ?? liveOpenHome())
  const openHome = bridge ? openHomeOrReveal(bridge, props.onReveal) : undefined
  return (
    <OverlayPeekBody
      view={view}
      reducedMotion={reducedMotion}
      onReveal={props.onReveal}
      onOpenHome={openHome}
      stealth={props.stealth}
    />
  )
}

/**
 * The Island capsule itself: one button labelled with the peek's full sentence. Hover and focus reveal the bar; a
 * click opens Home when the Home bridge is there (G51), and otherwise reveals the bar as before.
 */
export function OverlayPeekBody({
  view,
  reducedMotion,
  onReveal,
  onOpenHome,
  stealth
}: {
  view: PeekView
  reducedMotion: boolean
  onReveal: () => void
  onOpenHome?: () => void
  stealth: boolean
}): JSX.Element {
  const label = peekAriaLabel(view, Date.now(), onOpenHome ? 'home' : 'show')
  return (
    <div className="flex w-full justify-center">
      <button
        type="button"
        data-hug-width
        onPointerEnter={onReveal}
        onClick={onOpenHome ?? onReveal}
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
