import { useEffect, useRef } from 'react'
import {
  createLiquidIslandRenderer,
  resolveLiquidIslandState,
  type LiquidIslandController,
  type LiquidIslandVisualState
} from '../../lib/liquid-island-morph'
import { overlayHidden } from '../../lib/orb-motion'
import type { PeekView } from './peek-model'

/** Right ~25% of the 216px liquid island hosts the centered detached satellite record circle + liquid neck. */
export const RECORD_SATELLITE_HIT_RATIO = 0.75

/**
 * Stacked WebGL2 metaball + Canvas 2D HUD for the Métis Liquid-Morph Island (`overlayLayout: 'island'`).
 * Zero hex literals; all colours come from `liquid-island-morph.ts` in Mantu / Métis purple palette.
 * Tracks pointer hover directly on the parent pill button (zero React re-renders on mousemove) so the
 * satellite circle smoothly glides open on hover and highlights as a direct record/stop button.
 */
export function LiquidIslandCanvas({
  view,
  reducedMotion,
  stealth,
  recording = false,
  canToggleRecord = false,
  baseTitle = 'Show Métis.'
}: {
  view: PeekView
  reducedMotion: boolean
  stealth: boolean
  recording?: boolean
  canToggleRecord?: boolean
  baseTitle?: string
}): JSX.Element {
  const hostRef = useRef<HTMLSpanElement | null>(null)
  const glRef = useRef<HTMLCanvasElement | null>(null)
  const uiRef = useRef<HTMLCanvasElement | null>(null)
  const ctrlRef = useRef<LiquidIslandController | null>(null)
  const hoverZoneRef = useRef<'none' | 'pill' | 'record'>('none')

  const baseState: LiquidIslandVisualState = {
    ...resolveLiquidIslandState(view, stealth),
    recording
  }
  const latestBaseRef = useRef(baseState)
  latestBaseRef.current = baseState
  const latestCanToggleRef = useRef(canToggleRecord)
  latestCanToggleRef.current = canToggleRecord
  const latestTitleRef = useRef(baseTitle)
  latestTitleRef.current = baseTitle

  useEffect(() => {
    const host = hostRef.current
    const glCanvas = glRef.current
    const uiCanvas = uiRef.current
    if (!host || !glCanvas || !uiCanvas) return
    const ctrl = createLiquidIslandRenderer(
      host,
      glCanvas,
      uiCanvas,
      { ...latestBaseRef.current, hovered: false, recordHovered: false },
      reducedMotion,
      () => document.visibilityState === 'hidden' || overlayHidden()
    )
    ctrlRef.current = ctrl

    const btn = host.closest('button')
    const syncZone = (zone: 'none' | 'pill' | 'record'): void => {
      if (hoverZoneRef.current === zone) return
      hoverZoneRef.current = zone
      ctrl.updateState({
        ...latestBaseRef.current,
        hovered: zone !== 'none',
        recordHovered: zone === 'record'
      })
      if (btn) {
        btn.title =
          zone === 'record' && latestCanToggleRef.current
            ? latestBaseRef.current.recording
              ? 'Stop recording'
              : 'Start recording'
            : latestTitleRef.current
      }
    }

    const onMove = (e: PointerEvent): void => {
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      if (rect.width <= 0) return
      const relX = (e.clientX - rect.left) / rect.width
      syncZone(relX >= RECORD_SATELLITE_HIT_RATIO ? 'record' : 'pill')
    }
    const onLeave = (): void => syncZone('none')

    btn?.addEventListener('pointerenter', onMove)
    btn?.addEventListener('pointermove', onMove)
    btn?.addEventListener('pointerleave', onLeave)
    window.addEventListener('blur', onLeave)

    return () => {
      btn?.removeEventListener('pointerenter', onMove)
      btn?.removeEventListener('pointermove', onMove)
      btn?.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('blur', onLeave)
      ctrl.destroy()
      ctrlRef.current = null
    }
    // Mount once per Island appearance; subsequent updates flow through updateState/setReducedMotion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    ctrlRef.current?.updateState({
      ...latestBaseRef.current,
      hovered: hoverZoneRef.current !== 'none',
      recordHovered: hoverZoneRef.current === 'record'
    })
    const btn = hostRef.current?.closest('button')
    if (btn && hoverZoneRef.current === 'record' && latestCanToggleRef.current) {
      btn.title = latestBaseRef.current.recording ? 'Stop recording' : 'Start recording'
    }
  }, [
    baseState.label,
    baseState.tone,
    baseState.eqEnergy,
    baseState.morphSpeed,
    baseState.satelliteBadge,
    baseState.stealth,
    baseState.recording
  ])

  useEffect(() => {
    ctrlRef.current?.setReducedMotion(reducedMotion)
  }, [reducedMotion])

  return (
    <span
      ref={hostRef}
      className="overlay-peek__liquid"
      data-liquid-island="true"
      data-liquid-tone={baseState.tone}
      data-liquid-label={baseState.label}
      aria-hidden="true"
    >
      <canvas ref={glRef} className="overlay-peek__canvas" />
      <canvas ref={uiRef} className="overlay-peek__canvas" />
    </span>
  )
}
