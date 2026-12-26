import { describe, expect, it, vi } from 'vitest'
import { evalLiquidSplit, liquidRestingIdleFrameMs, resolveLiquidIslandState } from './liquid-island-morph'
import { peekView } from '../components/peek/peek-model'
import { OverlayPeekBody } from '../components/OverlayPeek'
import { RECORD_SATELLITE_HIT_RATIO } from '../components/peek/LiquidIslandCanvas'
import {
  CURSOR_REVEAL_DWELL_MS,
  ISLAND_PILL_REVEAL_DWELL_MS,
  TOP_CENTER_REVEAL_DWELL_MS,
  cursorRevealDwellMs
} from '../../../main/island/cursor-watch'

const NOW = Date.UTC(2026, 11, 4, 15, 0, 0)

function idleView() {
  return peekView({
    activity: { now: NOW },
    listening: false,
    degraded: false,
    voice: null,
    quietPolicy: null,
    calendar: null,
    now: NOW
  })
}

describe('Liquid-Morph Métis Island state and choreography', () => {
  it('follows the 8-second unified -> split -> breathe -> merge cycle smoothly', () => {
    expect(evalLiquidSplit(0.0)).toBe(0)
    expect(evalLiquidSplit(0.1)).toBe(0)
    expect(evalLiquidSplit(0.21)).toBeGreaterThan(0.2)
    expect(evalLiquidSplit(0.21)).toBeLessThan(0.8)
    expect(evalLiquidSplit(0.53)).toBeGreaterThan(1.0)
    expect(evalLiquidSplit(0.95)).toBe(0)
  })

  it('maps idle, live listening, degraded capture, quiet, and confirmations to Métis brand tones', () => {
    const idle = resolveLiquidIslandState(idleView(), false)
    expect(idle.label).toBe('MÉTIS')
    expect(idle.tone).toBe('brand')
    expect(idle.satelliteBadge).toBeNull()

    const live = resolveLiquidIslandState(
      peekView({
        activity: { now: NOW },
        listening: true,
        degraded: false,
        voice: null,
        quietPolicy: null,
        calendar: null,
        now: NOW
      }),
      true
    )
    expect(live.label).toBe('LIVE')
    expect(live.tone).toBe('live')
    expect(live.eqEnergy).toBe(1)
    expect(live.stealth).toBe(true)

    const degraded = resolveLiquidIslandState(
      peekView({
        activity: { now: NOW },
        listening: true,
        degraded: true,
        voice: null,
        quietPolicy: null,
        calendar: null,
        now: NOW
      }),
      false
    )
    expect(degraded.label).toBe('MIC')
    expect(degraded.tone).toBe('warn')
  })

  it('gives top-center island pill a deliberate dwell while keeping hide (250ms) and right-edge (150ms) untouched', () => {
    expect(cursorRevealDwellMs('top-center', 'island')).toBe(ISLAND_PILL_REVEAL_DWELL_MS)
    expect(ISLAND_PILL_REVEAL_DWELL_MS).toBeGreaterThanOrEqual(1000)
    expect(cursorRevealDwellMs('top-center', 'hide')).toBe(TOP_CENTER_REVEAL_DWELL_MS)
    expect(cursorRevealDwellMs('top-center')).toBe(TOP_CENTER_REVEAL_DWELL_MS)
    expect(cursorRevealDwellMs('right-edge', 'island')).toBe(CURSOR_REVEAL_DWELL_MS)
  })

  it('routes right satellite click to onToggleListen without revealing via onFocus or onClick, and marks data-metis-meeting-start only when idle', () => {
    const onReveal = vi.fn()
    const onToggleListen = vi.fn()
    const el = OverlayPeekBody({
      view: idleView(),
      reducedMotion: false,
      onReveal,
      onToggleListen,
      stealth: false,
      recording: false
    })
    const btn = (el.props as { children: JSX.Element }).children
    const children = (btn.props as { children: Array<JSX.Element | null> }).children
    const recordHit = children.find((c) => c?.props?.className === 'overlay-peek__record-hit')
    expect(recordHit?.props['data-metis-meeting-start']).toBe('')

    const rect = { left: 100, width: 216 }
    const rightX = rect.left + Math.ceil(rect.width * RECORD_SATELLITE_HIT_RATIO) + 4
    const leftX = rect.left + 40
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()

    // Simulate pointer click sequence on right satellite: mousedown -> focus (not :focus-visible) -> click
    ;(btn.props as { onMouseDown: (e: unknown) => void }).onMouseDown({
      detail: 1,
      clientX: rightX,
      currentTarget: { getBoundingClientRect: () => rect },
      preventDefault
    })
    expect(preventDefault).toHaveBeenCalledTimes(1)

    ;(btn.props as { onFocus: (e: unknown) => void }).onFocus({
      currentTarget: { matches: () => false }
    })
    expect(onReveal).not.toHaveBeenCalled()

    ;(btn.props as { onClick: (e: unknown) => void }).onClick({
      detail: 1,
      clientX: rightX,
      currentTarget: { getBoundingClientRect: () => rect },
      stopPropagation
    })
    expect(onToggleListen).toHaveBeenCalledTimes(1)
    expect(onReveal).not.toHaveBeenCalled()

    // Left capsule click expands the full bar
    ;(btn.props as { onClick: (e: unknown) => void }).onClick({
      detail: 1,
      clientX: leftX,
      currentTarget: { getBoundingClientRect: () => rect },
      stopPropagation
    })
    expect(onReveal).toHaveBeenCalledTimes(1)

    // Keyboard focus (:focus-visible) expands the full bar
    ;(btn.props as { onFocus: (e: unknown) => void }).onFocus({
      currentTarget: { matches: (sel: string) => sel === ':focus-visible' }
    })
    expect(onReveal).toHaveBeenCalledTimes(2)

    // When actively recording, data-metis-meeting-start is omitted (parity with Bar.tsx)
    const liveEl = OverlayPeekBody({
      view: idleView(),
      reducedMotion: false,
      onReveal,
      onToggleListen,
      stealth: false,
      recording: true
    })
    const liveBtn = (liveEl.props as { children: JSX.Element }).children
    const liveHit = (liveBtn.props as { children: Array<JSX.Element | null> }).children.find(
      (c) => c?.props?.className === 'overlay-peek__record-hit'
    )
    expect(liveHit?.props['data-metis-meeting-start']).toBeUndefined()
  })
})

describe('liquid island resting cadence (004-US2-AS7)', () => {
  const fastNav = { hardwareConcurrency: 8, deviceMemory: 16 }

  it('004-US2-AS7: rests at ~30 fps on low-end, ~15 fps on ultra-low-end, uncapped otherwise', () => {
    expect(liquidRestingIdleFrameMs('low-end', fastNav)).toBe(33)
    expect(liquidRestingIdleFrameMs('ultra-low-end', fastNav)).toBe(66)
    expect(liquidRestingIdleFrameMs('mid-range', fastNav)).toBe(0)
    expect(liquidRestingIdleFrameMs('high-end', fastNav)).toBe(0)
    expect(liquidRestingIdleFrameMs('mid-range', { hardwareConcurrency: 2 })).toBe(66)
  })
})
