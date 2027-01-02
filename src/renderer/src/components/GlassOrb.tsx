import { useEffect, useRef, useState } from 'react'
import type { GlassOrbTint } from '@shared/dictation-options'
import { useWindowDrag } from '../lib/window-drag'
import {
  BAR_PILL_BACKING_DPR,
  BAR_PILL_VISIBLE_PX,
  ORB_STATE,
  orbIsProducing,
  resolveBarOrbState,
  shouldAnimateOrb,
  type OrbMood
} from '../lib/bar-pill-orb'
import { createFrameLoop, isUltraLowVisuals, orbFrameBudget } from '../lib/decorative-frame-loop'
import { createGlassOrbWebGL2, parseCssColorToRgb, type GlassOrbShaderPalette } from '../lib/glass-orb-shader'
import { currentDevicePixelRatio, orbBackingDpr, sizeOrbCanvas, subscribeDevicePixelRatio } from '../lib/orb-backing'
import { PACKAGE_REDUCED_POSE_T } from '../lib/orb-first-frame'
import {
  createDeferredPaint,
  createOrbClock,
  createOrbLoopController,
  overlayHidden,
  prefersReducedMotion,
  subscribeReducedMotion
} from '../lib/orb-motion'

export interface GlassOrbPaletteTokens {
  readonly shell: string
  readonly core: string
  readonly rim: string
  readonly caustic: string
  readonly specular: string
  readonly ring: string
  readonly lockRing: string
}

const VALID_TINTS = new Set<GlassOrbTint>(['clear', 'violet', 'blue', 'mint', 'amber', 'pink', 'graphite'])

export function glassOrbPaletteTokens(tint: GlassOrbTint): GlassOrbPaletteTokens {
  const safe: GlassOrbTint = VALID_TINTS.has(tint) ? tint : 'violet'
  return {
    shell: '--color-glass-orb-shell',
    core: `--color-glass-orb-${safe}-core`,
    rim: `--color-glass-orb-${safe}-rim`,
    caustic: `--color-glass-orb-${safe}-caustic`,
    specular: '--color-glass-orb-specular',
    ring: '--color-glass-orb-ring',
    lockRing: '--color-glass-orb-lock-ring'
  }
}

/** 0 rings when idle, 1 ring when holding to listen, 2 rings when hands-free locked. */
export function glassOrbRingCount(listening: boolean, handsFree: boolean): 0 | 1 | 2 {
  if (!listening) return 0
  return handsFree ? 2 : 1
}

function readToken(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  return style?.getPropertyValue(name)?.trim() || fallback
}

function resolvePalette(tint: GlassOrbTint): GlassOrbPaletteTokens {
  const names = glassOrbPaletteTokens(tint)
  const cs =
    typeof document !== 'undefined' && typeof getComputedStyle === 'function'
      ? getComputedStyle(document.documentElement)
      : null
  return {
    shell: readToken(cs, names.shell, 'rgba(12, 8, 22, 0.72)'),
    core: readToken(cs, names.core, 'rgba(147, 51, 234, 0.82)'),
    rim: readToken(cs, names.rim, 'rgba(192, 132, 252, 0.86)'),
    caustic: readToken(cs, names.caustic, 'rgba(233, 213, 255, 0.92)'),
    specular: readToken(cs, names.specular, 'rgba(255, 255, 255, 0.88)'),
    ring: readToken(cs, names.ring, 'rgba(255, 255, 255, 0.54)'),
    lockRing: readToken(cs, names.lockRing, 'rgba(179, 136, 240, 0.86)')
  }
}

function resolveShaderPalette(palette: GlassOrbPaletteTokens): GlassOrbShaderPalette {
  return {
    shell: parseCssColorToRgb(palette.shell, [0.05, 0.03, 0.09]),
    core: parseCssColorToRgb(palette.core, [0.58, 0.2, 0.92]),
    rim: parseCssColorToRgb(palette.rim, [0.75, 0.52, 0.99]),
    caustic: parseCssColorToRgb(palette.caustic, [0.91, 0.84, 1.0]),
    specular: parseCssColorToRgb(palette.specular, [1, 1, 1]),
    ring: parseCssColorToRgb(palette.ring, [1, 1, 1]),
    lockRing: parseCssColorToRgb(palette.lockRing, [0.7, 0.53, 0.94])
  }
}

function drawGlassSphere(
  ctx: CanvasRenderingContext2D,
  size: number,
  t: number,
  palette: GlassOrbPaletteTokens,
  opts: { energy: number; rings: 0 | 1 | 2; idleOpacity: number; active: boolean }
): void {
  const cx = size / 2
  const cy = size / 2
  const pad = opts.rings === 2 ? 4.5 : opts.rings === 1 ? 3 : 1.5
  const r = Math.max(6, size / 2 - pad)
  const energy = Math.min(1, Math.max(0, opts.energy))
  const pulse = 1 + (opts.active ? 0.045 * Math.sin(t * 3.1) + energy * 0.06 : 0.018 * Math.sin(t * 1.4))
  const radius = Math.min(size / 2 - 1, r * pulse)

  ctx.clearRect(0, 0, size, size)
  ctx.save()
  const baseAlpha = opts.active ? 1 : Math.min(1, Math.max(0.35, opts.idleOpacity))
  ctx.globalAlpha = baseAlpha

  if (opts.rings >= 1) {
    ctx.beginPath()
    ctx.arc(cx, cy, Math.min(size / 2 - 1, radius + 1.8), 0, Math.PI * 2)
    ctx.strokeStyle = palette.ring
    ctx.lineWidth = 1.1
    ctx.stroke()
  }
  if (opts.rings === 2) {
    ctx.beginPath()
    ctx.arc(cx, cy, Math.min(size / 2 - 0.6, radius + 3.6), 0, Math.PI * 2)
    ctx.strokeStyle = palette.lockRing
    ctx.lineWidth = 1.15
    ctx.stroke()
  }

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.clip()

  const shellGrad = ctx.createRadialGradient(
    cx - radius * 0.25,
    cy - radius * 0.3,
    radius * 0.12,
    cx,
    cy,
    radius * 1.05
  )
  shellGrad.addColorStop(0, palette.core)
  shellGrad.addColorStop(0.62, palette.shell)
  shellGrad.addColorStop(1, palette.shell)
  ctx.fillStyle = shellGrad
  ctx.fillRect(0, 0, size, size)

  const lobeSpread = radius * (0.28 + energy * 0.18)
  for (let i = 0; i < 3; i++) {
    const angle = t * (0.85 + i * 0.25) + (i * Math.PI * 2) / 3
    const lx = cx + Math.cos(angle) * lobeSpread
    const ly = cy + Math.sin(angle * 1.15) * lobeSpread * 0.88
    const lr = radius * (0.58 + energy * 0.22)
    const lobeGrad = ctx.createRadialGradient(lx, ly, lr * 0.08, lx, ly, lr)
    lobeGrad.addColorStop(0, i === 0 ? palette.caustic : palette.rim)
    lobeGrad.addColorStop(0.55, palette.core)
    lobeGrad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.globalCompositeOperation = 'screen'
    ctx.globalAlpha = baseAlpha * ((opts.active ? 0.62 : 0.42) + energy * 0.2)
    ctx.fillStyle = lobeGrad
    ctx.beginPath()
    ctx.arc(lx, ly, lr, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.globalCompositeOperation = 'screen'
  ctx.globalAlpha = baseAlpha * (0.46 + energy * 0.22)
  const bounceX = cx + radius * 0.28
  const bounceY = cy + radius * 0.36
  const bounceGrad = ctx.createRadialGradient(bounceX, bounceY, 0, bounceX, bounceY, radius * 0.56)
  bounceGrad.addColorStop(0, palette.caustic)
  bounceGrad.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = bounceGrad
  ctx.beginPath()
  ctx.arc(bounceX, bounceY, radius * 0.56, 0, Math.PI * 2)
  ctx.fill()

  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = baseAlpha * 0.78
  const specX = cx - radius * 0.32
  const specY = cy - radius * 0.36
  const specGrad = ctx.createRadialGradient(specX, specY, 0, specX, specY, radius * 0.44)
  specGrad.addColorStop(0, palette.specular)
  specGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.22)')
  specGrad.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = specGrad
  ctx.beginPath()
  ctx.ellipse(specX, specY, radius * 0.42, radius * 0.26, -Math.PI / 5, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  const rimGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius)
  rimGrad.addColorStop(0, palette.specular)
  rimGrad.addColorStop(0.5, palette.rim)
  rimGrad.addColorStop(1, palette.caustic)
  ctx.beginPath()
  ctx.arc(cx, cy, radius - 0.5, 0, Math.PI * 2)
  ctx.strokeStyle = rimGrad
  ctx.lineWidth = 1.25
  ctx.stroke()
  ctx.restore()
}

/**
 * Refractive liquid-glass sphere orb for Bar rest (`overlayOrbStyle: 'glass'`) and settings previews.
 * Strictly governed by createFrameLoop + orbFrameBudget + createOrbLoopController + createDeferredPaint
 * + subscribeReducedMotion (0% idle CPU when hidden or reduced-motion).
 */
export function GlassOrb({
  onActivate,
  title,
  ariaLabel,
  enableDrag = false,
  hugWidth = false,
  orbMood = 'idle',
  listening = false,
  handsFree = false,
  level = 0,
  tint = 'violet',
  sizePx = BAR_PILL_VISIBLE_PX,
  idleOpacity = 0.85,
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
  handsFree?: boolean
  level?: number
  tint?: GlassOrbTint
  sizePx?: number
  idleOpacity?: number
  preview?: boolean
  animate?: boolean
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [use2dFallback, setUse2dFallback] = useState(false)
  const levelRef = useRef(level)
  levelRef.current = level
  const drag = useWindowDrag(undefined, { armOnControls: true, deadZonePx: 8 })
  const orbState = resolveBarOrbState({ mood: orbMood, listening })
  const rings = glassOrbRingCount(listening, handsFree)
  const active = listening || orbMood !== 'idle'
  const calm = orbState !== ORB_STATE.idle && !orbIsProducing(orbMood)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const minDpr = BAR_PILL_BACKING_DPR
    let dpr = orbBackingDpr(currentDevicePixelRatio(), minDpr)
    sizeOrbCanvas(canvas, sizePx, dpr)
    let webgl = use2dFallback || isUltraLowVisuals() ? null : createGlassOrbWebGL2(canvas)
    let ctx = webgl ? null : canvas.getContext('2d')
    if (!webgl && !ctx) {
      // Canvas locked to WebGL2 after shader compile/link failure: remount a fresh 2D canvas.
      if (!use2dFallback) setUse2dFallback(true)
      return
    }
    webgl?.resize(canvas.width, canvas.height)
    const palette = resolvePalette(tint)
    const shaderPalette = resolveShaderPalette(palette)
    const clock = createOrbClock(active ? 1.45 : 0.85, false, performance.now())
    let moving = shouldAnimateOrb(prefersReducedMotion())
    const paintNow = (): void => {
      const t = moving ? clock.seconds(performance.now()) : PACKAGE_REDUCED_POSE_T
      const energy = listening ? Math.max(0.18, levelRef.current) : active ? 0.35 : 0.08
      const opacity = active ? 1 : Math.min(1, Math.max(0.35, idleOpacity))
      if (webgl) {
        webgl.render({ time: t, energy, rings, opacity, active, palette: shaderPalette })
        return
      }
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawGlassSphere(ctx, sizePx, t, palette, { energy, rings, idleOpacity, active })
    }
    const surfaceHidden = (): boolean => document.visibilityState === 'hidden' || overlayHidden()
    const deferred = createDeferredPaint(paintNow, surfaceHidden)
    const onContextLost = (event: Event): void => {
      event.preventDefault()
      webgl?.dispose()
      webgl = null
      ctx = ctx ?? canvas.getContext('2d')
      if (ctx) {
        deferred.request()
      } else {
        // HTML canvas permanently locks to WebGL2 once acquired; remount a fresh 2D canvas for drawGlassSphere.
        setUse2dFallback(true)
      }
    }
    const onContextRestored = (): void => {
      if (use2dFallback) return
      webgl = createGlassOrbWebGL2(canvas)
      if (webgl) {
        ctx = null
        webgl.resize(canvas.width, canvas.height)
      } else {
        ctx = ctx ?? canvas.getContext('2d')
        if (!ctx) setUse2dFallback(true)
      }
      deferred.request()
    }
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)
    const resting = orbState === ORB_STATE.idle
    let engaged = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    let pointerInside = false
    const loop = createFrameLoop(paintNow, () => orbFrameBudget({ resting, calm, engaged: engaged || pointerInside }))
    let syncLoop = (): void => {}
    const onFocus = (): void => {
      engaged = true
      syncLoop()
    }
    const onBlur = (): void => {
      engaged = false
      syncLoop()
    }
    const onPointerOver = (): void => {
      pointerInside = true
      syncLoop()
    }
    const onPointerOut = (event: PointerEvent): void => {
      if (!event.relatedTarget) pointerInside = false
      syncLoop()
    }
    deferred.request()
    const unsubscribeDpr = subscribeDevicePixelRatio((next) => {
      dpr = orbBackingDpr(next, minDpr)
      sizeOrbCanvas(canvas, sizePx, dpr)
      webgl?.resize(canvas.width, canvas.height)
      deferred.request()
    })
    if (!animate) {
      return () => {
        canvas.removeEventListener('webglcontextlost', onContextLost)
        canvas.removeEventListener('webglcontextrestored', onContextRestored)
        unsubscribeDpr()
        deferred.dispose()
        webgl?.dispose()
      }
    }
    let onScreen = typeof IntersectionObserver === 'undefined'
    const policy = {
      animate: moving,
      documentHidden: () => document.visibilityState === 'hidden',
      onScreen: () => onScreen
    }
    const controller = createOrbLoopController(loop, policy)
    syncLoop = controller.sync
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            onScreen = entry.isIntersecting
            syncLoop()
          })
        : null
    io?.observe(canvas)
    const onVis = (): void => {
      syncLoop()
      deferred.flush()
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointerover', onPointerOver)
    document.addEventListener('pointerout', onPointerOut)
    const unsubscribeReduced = subscribeReducedMotion((next) => {
      moving = shouldAnimateOrb(next)
      policy.animate = moving
      if (!policy.animate) {
        loop.stop()
        deferred.request()
      } else {
        syncLoop()
      }
    })
    syncLoop()
    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      controller.dispose()
      loop.stop()
      deferred.dispose()
      unsubscribeDpr()
      unsubscribeReduced()
      io?.disconnect()
      webgl?.dispose()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointerout', onPointerOut)
    }
  }, [orbState, listening, active, calm, rings, tint, sizePx, idleOpacity, animate, use2dFallback])

  const orb = (
    <span className="glass-orb" style={{ width: sizePx, height: sizePx }} aria-hidden="true">
      <canvas
        key={use2dFallback ? '2d' : 'webgl2'}
        ref={canvasRef}
        className="glass-orb__canvas"
        width={sizePx * BAR_PILL_BACKING_DPR}
        height={sizePx * BAR_PILL_BACKING_DPR}
        style={{ width: sizePx, height: sizePx }}
      />
    </span>
  )

  if (preview) {
    return (
      <span
        className="aw-orb aw-orb--glass no-drag"
        data-bar-pill-orb
        data-orb-preview
        data-orb-style="glass"
        data-orb-engine="liquid-glass"
        data-orb-diagram-engine="liquid-glass"
        data-orb-state={orbState}
        data-orb-tint={tint}
        data-orb-rings={rings}
        data-orb-visible={sizePx}
        style={{ width: sizePx, height: sizePx }}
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
      data-orb-style="glass"
      data-orb-engine="liquid-glass"
      data-orb-state={orbState}
      data-orb-tint={tint}
      data-orb-rings={rings}
      data-orb-visible={sizePx}
      title={title}
      aria-label={ariaLabel}
      onClick={onActivate}
      className="aw-orb aw-orb--glass no-drag focus-ring"
    >
      {orb}
    </button>
  )
}
