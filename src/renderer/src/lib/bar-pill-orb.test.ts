import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CIRCLE_REST_HOST_PX } from '@shared/overlay-orb'
import { paintOrbFirstFrame } from './orb-first-frame'
import {
  BAR_ORB_SPEED,
  BAR_ORB_THEME,
  BAR_MARK_SIZE_PX,
  BAR_PILL_BACKING_DPR,
  BAR_PILL_BACKING_PX,
  BAR_PILL_FROM_VISIBLE_PX,
  BAR_PILL_HEIGHT_PX,
  BAR_PILL_SIZE_PX,
  BAR_PILL_VISIBLE_PX,
  BAR_PILL_WIDTH_PX,
  barOrbBackingDpr,
  ORB_MOODS,
  ORB_STATE,
  isFixedCircle,
  orbAspectRatio,
  orbBoxForMood,
  orbHostPaintsText,
  resolveBarOrbState,
  resolveOrbMood,
  shouldAnimateOrb,
  shouldRunOrbRaf,
  shouldShowOrbRecDot
} from './bar-pill-orb'

describe('bar pill thinking-orb circle', () => {
  it('is a fixed circle: equal width and height, never a stadium', () => {
    expect(BAR_PILL_SIZE_PX).toBe(64)
    expect(BAR_PILL_FROM_VISIBLE_PX).toBe(51)
    expect(BAR_PILL_VISIBLE_PX).toBe(41)
    expect(BAR_PILL_VISIBLE_PX).toBe(CIRCLE_REST_HOST_PX)
    expect(BAR_PILL_VISIBLE_PX).toBe(Math.round(BAR_PILL_FROM_VISIBLE_PX * 0.8))
    expect(BAR_PILL_BACKING_DPR).toBe(2)
    expect(BAR_PILL_BACKING_PX).toBe(128)
    expect(barOrbBackingDpr(1)).toBe(2)
    expect(barOrbBackingDpr(2)).toBe(2)
    expect(BAR_PILL_WIDTH_PX).toBe(BAR_PILL_HEIGHT_PX)
    expect(BAR_PILL_WIDTH_PX).toBe(BAR_PILL_VISIBLE_PX)
    expect(isFixedCircle(BAR_PILL_WIDTH_PX, BAR_PILL_HEIGHT_PX)).toBe(true)
    expect(orbAspectRatio()).toBe(1)
    expect(BAR_MARK_SIZE_PX).toBe(30)
    expect(shouldShowOrbRecDot(true)).toBe(false)
    expect(shouldShowOrbRecDot(false)).toBe(false)
  })

  it('aspect ratio is 1 and bounding box is constant on every mood', () => {
    const rest = orbBoxForMood('idle')
    for (const mood of ORB_MOODS) {
      const box = orbBoxForMood(mood)
      expect(box.width).toBe(box.height)
      expect(box).toEqual(rest)
      expect(orbAspectRatio(box.width, box.height)).toBe(1)
    }
  })

  it('locks playground pixels: idle solving, listen listening, think working', () => {
    // orbs.jakubantalik.com 64px 1.00x — Tony Mac-show: solving is the rest circle.
    expect(resolveBarOrbState({ mood: 'idle' })).toBe('solving')
    expect(resolveBarOrbState({ mood: 'idle', listening: true })).toBe('listening')
    expect(resolveBarOrbState({ mood: 'thinking' })).toBe('working')
    expect(BAR_PILL_SIZE_PX).toBe(64)
    expect(BAR_ORB_THEME).toBe('dark')
    expect(BAR_ORB_SPEED).toBe(1)
  })

  it('maps moods to Jakub thinking-orb states, monochrome dark', () => {
    expect(ORB_STATE.idle).toBe('solving')
    expect(ORB_STATE.thinking).toBe('working')
    expect(ORB_STATE.factcheck).toBe('searching')
    expect(ORB_STATE.connecting).toBe('connecting')
    expect(BAR_ORB_THEME).toBe('dark')
    expect(resolveBarOrbState({ mood: 'idle' })).toBe('solving')
    expect(resolveBarOrbState({ mood: 'thinking' })).toBe('working')
    expect(resolveBarOrbState({ mood: 'factcheck' })).toBe('searching')
    expect(resolveBarOrbState({ mood: 'connecting' })).toBe('connecting')
    expect(resolveBarOrbState({ mood: 'idle', listening: true })).toBe('listening')
    expect(resolveBarOrbState({ mood: 'thinking', listening: true })).toBe('listening')
    expect(resolveBarOrbState({ mood: 'connecting', listening: true })).toBe('connecting')
  })

  it('resolves orbMood with connecting > factcheck > thinking > idle', () => {
    expect(resolveOrbMood({})).toBe('idle')
    expect(resolveOrbMood({ thinking: true })).toBe('thinking')
    expect(resolveOrbMood({ factcheck: true })).toBe('factcheck')
    expect(resolveOrbMood({ connecting: true })).toBe('connecting')
    expect(resolveOrbMood({ thinking: true, factcheck: true })).toBe('factcheck')
    expect(resolveOrbMood({ connecting: true, factcheck: true, thinking: true })).toBe('connecting')
  })

  it('listening does not change the visible circle and does not add a rec-dot', () => {
    expect(orbBoxForMood('idle')).toEqual({ width: BAR_PILL_VISIBLE_PX, height: BAR_PILL_VISIBLE_PX })
    expect(shouldShowOrbRecDot(true)).toBe(false)
    expect(resolveBarOrbState({ mood: 'idle', listening: true })).toBe('listening')
  })

  it('orb rAF runs on a visible Bar circle and is off on Hide, Island, or a hidden document', () => {
    for (const minimized of [false, true]) {
      expect(
        shouldRunOrbRaf({ minimized, barLayout: true, reducedMotion: false, documentHidden: false })
      ).toBe(true)
      expect(
        shouldRunOrbRaf({ minimized, barLayout: false, reducedMotion: false, documentHidden: false })
      ).toBe(false)
      expect(
        shouldRunOrbRaf({ minimized, barLayout: true, reducedMotion: false, documentHidden: true })
      ).toBe(false)
      expect(
        shouldRunOrbRaf({ minimized, barLayout: false, reducedMotion: false, documentHidden: true })
      ).toBe(false)
    }
  })

  it('stops the orb clock whenever reduced motion is on, including a visible Bar', () => {
    for (const minimized of [false, true]) {
      for (const barLayout of [false, true]) {
        for (const documentHidden of [false, true]) {
          expect(shouldRunOrbRaf({ minimized, barLayout, reducedMotion: true, documentHidden })).toBe(false)
        }
      }
    }
  })

  it('holds the package static frame under reduced motion and animates otherwise', () => {
    expect(shouldAnimateOrb(true)).toBe(false)
    expect(shouldAnimateOrb(false)).toBe(true)
    const visibleBar = { minimized: false, barLayout: true, documentHidden: false }
    expect(shouldRunOrbRaf({ ...visibleBar, reducedMotion: true })).toBe(shouldAnimateOrb(true))
    expect(shouldRunOrbRaf({ ...visibleBar, reducedMotion: false })).toBe(shouldAnimateOrb(false))
  })

  it('does not restart the rainbow under reduced motion, and keeps an opacity-only rec-dot pulse', () => {
    const css = readFileSync(join(__dirname, '../styles/overlay-motion.css'), 'utf8').replace(/\r\n/g, '\n')
    const start = css.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(start).toBeGreaterThanOrEqual(0)
    const block = css.slice(start)
    expect(block).toMatch(/animation-duration:\s*0ms\s*!important/)
    expect(block).not.toMatch(/rainbow/)
    expect(block).not.toMatch(/1\.6s/)
    const pulseAt = css.indexOf('@keyframes asktoto-loading-pulse')
    const pulse = css.slice(pulseAt, start)
    expect(pulse).toMatch(/opacity:\s*1;/)
    expect(pulse).toMatch(/opacity:\s*0\.4;/)
    expect(pulse).not.toMatch(/transform|scale/)
    const recAt = block.indexOf('.rec-dot {')
    expect(recAt).toBeGreaterThan(block.indexOf('animation-duration: 0ms !important'))
    const recRule = block.slice(recAt, block.indexOf('}', recAt) + 1)
    expect(recRule).toMatch(/animation:\s*asktoto-loading-pulse 1\.4s ease-in-out infinite !important;/)
    expect(recRule).toMatch(/animation-duration:\s*1\.4s\s*!important;/)
    expect(recRule).not.toMatch(/transform|scale/)
    expect(block).not.toMatch(/\.rec-dot::before/)
  })

  it('the package static frame still paints when reduced motion is reported', () => {
    const matchMedia = (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent() {
        return false
      },
      onchange: null
    })
    // @ts-expect-error test stub
    globalThis.matchMedia = matchMedia
    const canvas = {
      width: BAR_PILL_SIZE_PX,
      height: BAR_PILL_SIZE_PX,
      getContext: () => null
    } as unknown as HTMLCanvasElement
    expect(() => {
      paintOrbFirstFrame(canvas, 'solving', BAR_PILL_SIZE_PX, true)
      paintOrbFirstFrame(canvas, 'listening', BAR_PILL_SIZE_PX, true)
      paintOrbFirstFrame(canvas, 'working', BAR_PILL_SIZE_PX, true)
    }).not.toThrow()
  })

  it('does not paint playground captions on the orb host', () => {
    expect(orbHostPaintsText('<span class="aw-orb__host"><canvas></canvas></span>')).toBe(false)
    expect(orbHostPaintsText('<span class="aw-orb__host">Solving…</span>')).toBe(true)
    expect(orbHostPaintsText('<button data-bar-pill-orb aria-label="Solving…"><canvas></canvas></button>')).toBe(
      false
    )
    expect(orbHostPaintsText('<button data-bar-pill-orb><span>Solving</span></button>')).toBe(true)
  })
})
