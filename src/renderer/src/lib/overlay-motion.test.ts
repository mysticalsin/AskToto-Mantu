import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { initialAutoHideState, isRevealed, reduceAutoHide } from './overlay-autohide'
import {
  OVERLAY_HIDE_MS,
  OVERLAY_PARK_FALLBACK_MS,
  OVERLAY_REVEAL_MS,
  overlayHideParkedClassName,
  overlayKeepsAskMounted,
  overlayShouldParkNow,
  overlayShowPeek,
  overlaySpringAfterHide,
  overlaySpringAfterReveal,
  overlaySpringClassName,
  CIRCLE_REST_COLLAPSE_MS,
  CIRCLE_REST_EXPAND_MS,
  circleRestSpringAfterCollapse,
  circleRestSpringAfterExpand,
  circleRestSpringClassName
} from './overlay-motion'

function motionCss(): string {
  return readFileSync(join(__dirname, '../styles/overlay-motion.css'), 'utf8').replace(/\r\n/g, '\n')
}

function keyframes(css: string, name: string): string {
  const start = css.indexOf(`@keyframes ${name} {`)
  if (start < 0) return ''
  const body = css.slice(start)
  const end = body.indexOf('\n}')
  return end < 0 ? '' : body.slice(0, end)
}

function ruleBlock(css: string, selector: string): string {
  const start = css.indexOf(selector)
  if (start < 0) return ''
  return css.slice(start, css.indexOf('}', start) + 1)
}

describe('overlay hide/reveal spring timings', () => {
  it('reveal is 320–380ms and hide is 280–340ms; park fallback is 400ms', () => {
    expect(OVERLAY_REVEAL_MS).toBeGreaterThanOrEqual(320)
    expect(OVERLAY_REVEAL_MS).toBeLessThanOrEqual(380)
    expect(OVERLAY_HIDE_MS).toBeGreaterThanOrEqual(280)
    expect(OVERLAY_HIDE_MS).toBeLessThanOrEqual(340)
    expect(OVERLAY_PARK_FALLBACK_MS).toBe(400)
    expect(OVERLAY_PARK_FALLBACK_MS).toBeGreaterThan(OVERLAY_HIDE_MS)
  })

  it('reduced-motion skips the spring and parks immediately; otherwise hide waits', () => {
    expect(overlaySpringAfterReveal(false)).toBe('in')
    expect(overlaySpringAfterReveal(true)).toBe('settled')
    expect(overlaySpringAfterHide(false)).toBe('out')
    expect(overlaySpringAfterHide(true)).toBe('rest')
    expect(overlayShouldParkNow('out', false)).toBe(true)
    expect(overlayShouldParkNow('in', false)).toBe(false)
    expect(overlayShouldParkNow('settled', true)).toBe(true)
  })

  it('shows the hide pad only when fully parked — bar stays mounted during the spring', () => {
    expect(overlayShowPeek(true, false, 'rest')).toBe(true)
    expect(overlayShowPeek(true, false, 'out')).toBe(false)
    expect(overlayShowPeek(true, false, 'in')).toBe(false)
    expect(overlayShowPeek(true, true, 'settled')).toBe(false)
    expect(overlayShowPeek(false, false, 'rest')).toBe(false)
    expect(overlayShowPeek(true, false, 'rest', true)).toBe(false)
    expect(overlaySpringClassName('in')).toMatch(/overlay-spring--in/)
    expect(overlaySpringClassName('out')).toMatch(/overlay-spring--out/)
    expect(overlaySpringClassName('in', 'right')).toMatch(/overlay-spring--edge-right/)
    expect(overlaySpringClassName('out', 'right')).toMatch(/overlay-spring--edge-right/)
    expect(overlaySpringClassName('settled', 'right')).toMatch(/overlay-spring--edge-right/)
  })

  it('a right-edge Hide dock rests closed when idle and unrevealed, even after a pointer-enter cleared the dismissal', () => {
    // Packaged smoke RE-HIDE-7: after Island -> Hide, a page mouse-enter cleared the dismissal without a
    // reveal; main had parked the window on the 4 px band, yet the drawer stayed rendered (drawer: true).
    expect(overlayShowPeek(true, false, 'rest', overlayKeepsAskMounted(true, true))).toBe(true)
    // Hide and Island agree on the right edge for every idle / revealed / spring combination.
    for (const idle of [true, false])
      for (const revealed of [true, false])
        for (const spring of ['rest', 'in', 'settled', 'out'] as const)
          expect(overlayShowPeek(idle, revealed, spring, overlayKeepsAskMounted(true, true))).toBe(
            overlayShowPeek(idle, revealed, spring, overlayKeepsAskMounted(true, false))
          )
    // Top-center Hide still keeps the Ask bar mounted: it never swaps to the peek.
    expect(overlayKeepsAskMounted(false, true)).toBe(true)
    expect(overlayShowPeek(true, false, 'rest', overlayKeepsAskMounted(false, true))).toBe(false)
    expect(overlayShowPeek(true, false, 'rest', overlayKeepsAskMounted(false, false))).toBe(true)
  })

  it('M2-0431: a parked Hide paints nothing, and only while it rests parked', () => {
    expect(overlayHideParkedClassName('rest', false, true)).toBe('overlay-spring--parked')
    expect(overlayHideParkedClassName('in', false, true)).toBe('')
    expect(overlayHideParkedClassName('out', false, true)).toBe('')
    expect(overlayHideParkedClassName('rest', true, true)).toBe('')
    expect(overlayHideParkedClassName('rest', false, false)).toBe('')
  })

  it("M2-0431: main's hotkey/tray reveal notification un-parks the page, and the pointer staying away keeps it painted", () => {
    // Main sends { hovering: true } after it restores a parked top-center Hide; the page maps it to a native reveal-now.
    let s = reduceAutoHide(initialAutoHideState(true), { type: 'reveal-now', native: true })
    expect(overlayHideParkedClassName('rest', isRevealed(s), true)).toBe('')
    // No pointer ever entered, so no page leave; a stray one does not end main's hold either.
    s = reduceAutoHide(s, { type: 'pointer-leave' })
    expect(isRevealed(s)).toBe(true)
    expect(overlayHideParkedClassName('rest', isRevealed(s), true)).toBe('')
  })

  it('M2-0431: the Hide/Island spring fades opacity (no hard cuts); reduced motion zeroes its duration', () => {
    const css = motionCss()
    const frame = (name: string, stop: 'from' | 'to'): string => {
      const body = css.slice(css.indexOf(`@keyframes ${name} {`))
      const at = body.indexOf(`${stop} {`)
      return body.slice(at, body.indexOf('}', at))
    }
    for (const name of ['overlay-spring-in', 'overlay-spring-in-right']) {
      expect(frame(name, 'from')).toMatch(/opacity: 0;/)
      expect(frame(name, 'to')).toMatch(/opacity: 1;/)
    }
    for (const name of ['overlay-spring-out', 'overlay-spring-out-right']) {
      expect(frame(name, 'from')).toMatch(/opacity: 1;/)
      expect(frame(name, 'to')).toMatch(/opacity: 0;/)
    }
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/animation-duration: 0ms !important;/)
  })

  it('Circle/Jarvis expand is a spring, not a hard cut; reduced-motion skips it', () => {
    expect(CIRCLE_REST_EXPAND_MS).toBeGreaterThanOrEqual(380)
    expect(CIRCLE_REST_EXPAND_MS).toBeLessThanOrEqual(380)
    expect(CIRCLE_REST_COLLAPSE_MS).toBeGreaterThanOrEqual(280)
    expect(CIRCLE_REST_COLLAPSE_MS).toBeLessThanOrEqual(380)
    expect(circleRestSpringAfterExpand(false)).toBe('expand')
    expect(circleRestSpringAfterExpand(true)).toBe('idle')
    expect(circleRestSpringAfterCollapse(false)).toBe('collapse')
    expect(circleRestSpringAfterCollapse(true)).toBe('idle')
    expect(circleRestSpringClassName('expand')).toMatch(/circle-rest-spring--expand/)
    expect(circleRestSpringClassName('collapse')).toMatch(/circle-rest-spring--collapse/)
    expect(circleRestSpringClassName('expand')).not.toMatch(/overlay-spring/)
    expect(circleRestSpringClassName('idle')).not.toMatch(/overlay-spring/)
  })

  it('UX-11: the bar spring is scale 0.92 with an 8px rise, and the preview is not', () => {
    const css = motionCss()
    const reveal = keyframes(css, 'overlay-spring-in')
    const hide = keyframes(css, 'overlay-spring-out')
    expect(reveal).toMatch(/opacity: 0;/)
    expect(reveal).toMatch(/transform: scale\(0\.92\) translateY\(-8px\);/)
    expect(reveal).toMatch(/opacity: 1;/)
    expect(reveal).toMatch(/transform: scale\(1\) translateY\(0\);/)
    expect(hide).toMatch(/transform: scale\(1\) translateY\(0\);/)
    expect(hide).toMatch(/opacity: 0;/)
    expect(hide).toMatch(/transform: scale\(0\.92\) translateY\(-8px\);/)
    expect(reveal).not.toMatch(/translateY\(-5px\)/)
    expect(hide).not.toMatch(/translateY\(-5px\)/)
    expect(css).toMatch(/\.overlay-spring--in \{\s*animation: overlay-spring-in 360ms var\(--ease-spring\) both;/)
    expect(css).toMatch(/\.overlay-spring--out \{\s*animation: overlay-spring-out 280ms var\(--ease-spring\) both;/)
    expect(keyframes(css, 'overlay-spring-in-right')).not.toMatch(/scale\(/)
    expect(keyframes(css, 'overlay-spring-out-right')).not.toMatch(/scale\(/)
    expect(keyframes(css, 'overlay-spring-in-right')).toMatch(/translateX\(10px\)/)
    const previewIn = keyframes(css, 'overlay-placement-preview-in')
    const previewOut = keyframes(css, 'overlay-placement-preview-out')
    expect(previewIn).toMatch(/opacity: 0;/)
    expect(previewIn).toMatch(/transform: translateY\(-5px\);/)
    expect(previewIn).not.toMatch(/scale\(/)
    expect(previewIn).not.toMatch(/translateY\(-8px\)/)
    expect(previewOut).toMatch(/opacity: 0;/)
    expect(previewOut).toMatch(/transform: translateY\(-5px\);/)
    expect(previewOut).not.toMatch(/scale\(/)
    const previewRule = ruleBlock(css, '.onboard-appearance-preview__bar.overlay-spring--in')
    expect(previewRule).toMatch(/animation-name: overlay-placement-preview-in;/)
    expect(previewRule).not.toMatch(/backdrop-filter/)
    expect(previewRule).not.toMatch(/scale\(/)
    const previewOutRule = ruleBlock(css, '.onboard-appearance-preview__bar.overlay-spring--out')
    expect(previewOutRule).toMatch(/animation-name: overlay-placement-preview-out;/)
    expect(previewOutRule).not.toMatch(/backdrop-filter/)
    expect(css.indexOf('animation: overlay-spring-in 360ms')).toBeLessThan(
      css.indexOf('animation-name: overlay-placement-preview-in')
    )
    const beforeSpring = css.slice(0, css.indexOf('.overlay-spring {'))
    expect(beforeSpring).not.toMatch(/scale\(/)
  })

  it('UX-11: circle expand is at most 380ms and the stylesheet matches the constant', () => {
    const css = motionCss()
    expect(CIRCLE_REST_EXPAND_MS).toBe(380)
    expect(CIRCLE_REST_EXPAND_MS).toBeLessThanOrEqual(380)
    expect(CIRCLE_REST_EXPAND_MS).toBeGreaterThanOrEqual(320)
    const expand = ruleBlock(css, '.circle-rest-spring--expand {')
    expect(expand).toContain(`circle-rest-expand ${CIRCLE_REST_EXPAND_MS}ms`)
    expect(expand).not.toMatch(/420ms/)
    const frames = keyframes(css, 'circle-rest-expand')
    expect(frames).toMatch(/scale\(0\.22\) translateY\(-6px\)/)
    expect(frames).toMatch(/scale\(1\.02\) translateY\(0\)/)
    expect(frames).toMatch(/scale\(1\) translateY\(0\)/)
    const collapse = ruleBlock(css, '.circle-rest-spring--collapse {')
    expect(collapse).toContain(`circle-rest-collapse ${CIRCLE_REST_COLLAPSE_MS}ms`)
    expect(css.slice(0, css.indexOf('@media (prefers-reduced-motion: reduce)'))).not.toMatch(/win32|darwin/)
  })

  it('UX-11: the spring clears backdrop-filter on the ask widget until it settles', () => {
    const css = motionCss()
    const block = ruleBlock(css, '.overlay-spring--in .aw-widget')
    expect(block).toMatch(/\.overlay-spring--out \.aw-widget/)
    expect(block).toMatch(/\.circle-rest-spring--expand \.aw-widget/)
    expect(block).toMatch(/\.circle-rest-spring--collapse \.aw-widget/)
    expect(block).toMatch(/-webkit-backdrop-filter: none;/)
    expect(block).toMatch(/\n {2}backdrop-filter: none;/)
    expect(block).not.toMatch(/settled/)
    expect(block).not.toMatch(/blur\(/)
    expect(css).not.toMatch(/\.overlay-spring--settled \.aw-widget/)
    expect(css).not.toMatch(/\.circle-rest-spring[^-][^{]*\.aw-widget/)
    const reducedAt = css.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(css.indexOf('.overlay-spring--in .aw-widget')).toBeGreaterThan(-1)
    expect(css.indexOf('.overlay-spring--in .aw-widget')).toBeLessThan(reducedAt)
    const ask = readFileSync(join(__dirname, '../styles/ask-widget.css'), 'utf8').replace(/\r\n/g, '\n')
    const widget = ruleBlock(ask, '.aw-widget {')
    expect(widget).toMatch(/-webkit-backdrop-filter: blur\(var\(--blur-panel\)\) saturate\(var\(--blur-saturate\)\);/)
    expect(widget).toMatch(/\n {2}backdrop-filter: blur\(var\(--blur-panel\)\) saturate\(var\(--blur-saturate\)\);/)
    const order = readFileSync(join(__dirname, '../styles.css'), 'utf8')
    expect(order.indexOf("styles/ask-widget.css")).toBeLessThan(order.indexOf("styles/overlay-motion.css"))
  })
})
