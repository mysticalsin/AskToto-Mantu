/**
 * WebGL2 Dynamic Island Liquid Morph + Canvas 2D Métis HUD Renderer.
 *
 * Adapted from Dinggao Component 06 (MIT License; see ./DINGGAO-LICENSE.txt next to this file).
 * Customized for the Métis Island / Pill rest mode (`overlayLayout === 'island'`):
 * - Transparent outer backdrop (alpha = 0 outside the liquid silhouette & soft aura) so the
 *   floating pill sits cleanly over any desktop wallpaper or app window.
 * - Mantu / Métis purple obsidian liquid glass, lavender Fresnel specular rim, and purple/cyan
 *   harmonic 7-bar equalizer + detaching satellite orb.
 * - Driven by real Métis `PeekView` state (idle, listening, dictating, speaking, working,
 *   degraded, confirm, next meeting, quiet) and pauses cleanly at 0 fps when hidden or reduced-motion.
 */

import type { PeekView } from '../components/peek/peek-model'
import type { DeviceTier } from '@shared/perf-onboarding-compositor'
import { createFrameLoop, isLowVisuals, isUltraLowVisuals, orbFrameBudget } from './decorative-frame-loop'
import { subscribeOverlayHidden } from './orb-motion'

export type LiquidIslandTone = 'brand' | 'live' | 'working' | 'warn' | 'quiet'

export interface LiquidIslandVisualState {
  label: string
  tone: LiquidIslandTone
  /** 0.28 calm idle breathing .. 1.0 lively live audio */
  eqEnergy: number
  /** Speed multiplier for the 8s liquid-morph satellite choreography */
  morphSpeed: number
  /** Optional short badge inside detached satellite (e.g., pending confirmation count) */
  satelliteBadge: string | null
  /** Subtle stealth aurora rim accent when contentProtection is on */
  stealth: boolean
  /** True while actively recording / listening */
  recording?: boolean
  /** True while pointer hovers the pill (keeps satellite smoothly detached & ready to click) */
  hovered?: boolean
  /** True while pointer hovers specifically over the right satellite record circle */
  recordHovered?: boolean
}

const TWO_PI = Math.PI * 2
const DEFAULT_DURATION_S = 8.0
const MONO_FONT =
  "'JetBrains Mono', 'SF Mono', 'Cascadia Mono', Consolas, ui-monospace, SFMono-Regular, Menlo, monospace"

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** C2 continuous quintic smootherstep for authentic liquid surface tension. */
function smootherstep(t: number): number {
  const x = clamp(t, 0, 1)
  return x * x * x * (x * (x * 6 - 15) + 10)
}

function dampFactor(k: number, dt: number): number {
  return 1 - Math.exp(-k * Math.min(dt, 0.05))
}

/**
 * Exact Dinggao liquid-morph choreography over normalized phase in [0, 1):
 * 0.00..0.14 unified -> 0.14..0.28 pull out & snap -> 0.28..0.78 separated + subtle breathing
 * -> 0.78..0.92 slide back & fuse -> 0.92..1.00 unified.
 */
export function evalLiquidSplit(phase: number): number {
  const t = ((phase % 1) + 1) % 1
  if (t < 0.14) return 0
  if (t < 0.28) return smootherstep((t - 0.14) / 0.14)
  if (t < 0.78) {
    const u = (t - 0.28) / 0.5
    return 1.0 + 0.045 * Math.sin(u * Math.PI)
  }
  if (t < 0.92) return 1.0 - smootherstep((t - 0.78) / 0.14)
  return 0
}

/** The parts of the cycle where the satellite slides out and back (see evalLiquidSplit). */
const isSliding = (phase: number): boolean => (phase >= 0.14 && phase < 0.28) || (phase >= 0.78 && phase < 0.92)
/** A split this close to its target has arrived: what is left is under half a pixel. */
const SPLIT_SETTLED = 0.01

/** Resting-idle repaint gap (004 FR-015): ~15 fps on ultra-low, ~30 fps on low-end, uncapped (0) otherwise. */
export function liquidRestingIdleFrameMs(
  deviceTier?: DeviceTier,
  nav?: { hardwareConcurrency?: number; deviceMemory?: number }
): number {
  if (isUltraLowVisuals(deviceTier, nav)) return 66
  return isLowVisuals(deviceTier, nav) ? 33 : 0
}
/** Map live Métis PeekView state onto label, Métis colour tone, equalizer energy, and satellite badge. */
export function resolveLiquidIslandState(view: PeekView, stealth: boolean): LiquidIslandVisualState {
  const badge = view.pendingConfirms > 0 ? (view.pendingConfirms > 9 ? '9+' : String(view.pendingConfirms)) : null
  const p = view.primary

  if (p.kind === 'listening') {
    if (p.degraded) {
      return { label: 'MIC', tone: 'warn', eqEnergy: 0.38, morphSpeed: 0.9, satelliteBadge: badge, stealth }
    }
    return { label: 'LIVE', tone: 'live', eqEnergy: 1.0, morphSpeed: 1.15, satelliteBadge: badge, stealth }
  }
  if (p.kind === 'activity') {
    if (p.glyph === 'speaking') {
      return { label: 'TALK', tone: 'live', eqEnergy: 0.95, morphSpeed: 1.1, satelliteBadge: badge, stealth }
    }
    if (p.glyph === 'listening') {
      return { label: 'LIVE', tone: 'live', eqEnergy: 0.92, morphSpeed: 1.1, satelliteBadge: badge, stealth }
    }
    return { label: 'THINK', tone: 'working', eqEnergy: 0.72, morphSpeed: 1.05, satelliteBadge: badge, stealth }
  }
  if (p.kind === 'confirm') {
    return { label: 'WAIT', tone: 'warn', eqEnergy: 0.5, morphSpeed: 0.95, satelliteBadge: badge ?? '!', stealth }
  }
  if (p.kind === 'next') {
    const shortLabel = view.label
      ? view.label
          .replace(/^In\s+/i, '')
          .slice(0, 6)
          .toUpperCase()
      : 'NEXT'
    return {
      label: shortLabel || 'NEXT',
      tone: 'brand',
      eqEnergy: 0.42,
      morphSpeed: 0.95,
      satelliteBadge: badge,
      stealth
    }
  }
  if (view.quiet) {
    return { label: 'QUIET', tone: 'quiet', eqEnergy: 0.24, morphSpeed: 0.7, satelliteBadge: badge, stealth }
  }
  return { label: 'MÉTIS', tone: 'brand', eqEnergy: 0.52, morphSpeed: 1.0, satelliteBadge: badge, stealth }
}

interface TonePalette {
  auraRgb: [number, number, number]
  fresnelRgb: [number, number, number]
  dotCore: string
  dotGlow0: string
  dotGlow1: string
  dotGlow2: string
  barTop: string
  barMid: string
  barBot: string
  satRing: string
  satGlow0: string
  satGlow1: string
}

function paletteForTone(tone: LiquidIslandTone): TonePalette {
  if (tone === 'live') {
    // Mantu purple liquid glass + luminous Métis live-cyan (--color-listen-live #43d5dc) & lavender
    return {
      auraRgb: [0.36, 0.76, 0.92],
      fresnelRgb: [0.68, 0.88, 1.0],
      dotCore: 'rgba(67, 213, 220, 1)',
      dotGlow0: 'rgba(165, 243, 252, 0.95)',
      dotGlow1: 'rgba(67, 213, 220, 0.48)',
      dotGlow2: 'rgba(67, 213, 220, 0)',
      barTop: 'rgba(165, 243, 252, 0.96)',
      barMid: 'rgba(166, 77, 255, 0.96)',
      barBot: 'rgba(67, 213, 220, 0.92)',
      satRing: 'rgba(186, 230, 253, 0.84)',
      satGlow0: 'rgba(67, 213, 220, 0.42)',
      satGlow1: 'rgba(67, 213, 220, 0)'
    }
  }
  if (tone === 'warn') {
    // Mantu warning amber (--color-warn #fac775)
    return {
      auraRgb: [0.92, 0.68, 0.38],
      fresnelRgb: [0.98, 0.85, 0.64],
      dotCore: 'rgba(250, 199, 117, 1)',
      dotGlow0: 'rgba(254, 235, 200, 0.95)',
      dotGlow1: 'rgba(250, 199, 117, 0.46)',
      dotGlow2: 'rgba(250, 199, 117, 0)',
      barTop: 'rgba(254, 235, 200, 0.95)',
      barMid: 'rgba(250, 199, 117, 0.95)',
      barBot: 'rgba(166, 77, 255, 0.88)',
      satRing: 'rgba(250, 199, 117, 0.86)',
      satGlow0: 'rgba(250, 199, 117, 0.40)',
      satGlow1: 'rgba(250, 199, 117, 0)'
    }
  }
  if (tone === 'working') {
    // Bright Mantu violet + electric lavender
    return {
      auraRgb: [0.65, 0.3, 1.0],
      fresnelRgb: [0.85, 0.71, 1.0],
      dotCore: 'rgba(216, 180, 254, 1)',
      dotGlow0: 'rgba(243, 232, 255, 0.96)',
      dotGlow1: 'rgba(166, 77, 255, 0.52)',
      dotGlow2: 'rgba(127, 0, 218, 0)',
      barTop: 'rgba(243, 232, 255, 0.98)',
      barMid: 'rgba(179, 136, 240, 0.98)',
      barBot: 'rgba(127, 0, 218, 0.95)',
      satRing: 'rgba(233, 213, 255, 0.86)',
      satGlow0: 'rgba(166, 77, 255, 0.45)',
      satGlow1: 'rgba(127, 0, 218, 0)'
    }
  }
  if (tone === 'quiet') {
    // Subdued Mantu plum
    return {
      auraRgb: [0.5, 0.25, 0.82],
      fresnelRgb: [0.7, 0.56, 0.92],
      dotCore: 'rgba(179, 136, 240, 0.82)',
      dotGlow0: 'rgba(179, 136, 240, 0.65)',
      dotGlow1: 'rgba(127, 0, 218, 0.28)',
      dotGlow2: 'rgba(127, 0, 218, 0)',
      barTop: 'rgba(216, 180, 254, 0.72)',
      barMid: 'rgba(166, 77, 255, 0.68)',
      barBot: 'rgba(127, 0, 218, 0.65)',
      satRing: 'rgba(179, 136, 240, 0.64)',
      satGlow0: 'rgba(127, 0, 218, 0.26)',
      satGlow1: 'rgba(127, 0, 218, 0)'
    }
  }
  // Default Métis Brand Purple (#7f00da / #a64dff / #b388f0)
  return {
    auraRgb: [0.56, 0.16, 0.92],
    fresnelRgb: [0.78, 0.62, 0.98],
    dotCore: 'rgba(166, 77, 255, 1)',
    dotGlow0: 'rgba(233, 213, 255, 0.95)',
    dotGlow1: 'rgba(166, 77, 255, 0.50)',
    dotGlow2: 'rgba(127, 0, 218, 0)',
    barTop: 'rgba(233, 213, 255, 0.96)',
    barMid: 'rgba(166, 77, 255, 0.98)',
    barBot: 'rgba(127, 0, 218, 0.96)',
    satRing: 'rgba(216, 180, 254, 0.85)',
    satGlow0: 'rgba(166, 77, 255, 0.44)',
    satGlow1: 'rgba(127, 0, 218, 0)'
  }
}

const FULLSCREEN_VS = `#version 300 es
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`

const METIS_METABALL_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform vec2 u_mainCenter;
uniform vec2 u_mainHalf;
uniform vec2 u_satCenter;
uniform float u_satRadius;
uniform float u_smoothK;
uniform float u_scale;
uniform vec3 u_auraCol;
uniform vec3 u_fresnelCol;
uniform float u_stealth;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// Polynomial smooth minimum for authentic surface-tension liquid bridges
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 1e-4);
  return min(a, b) - h * h * k * 0.25;
}

float mapScene(vec2 px) {
  float dMain = sdRoundedBox(px - u_mainCenter, u_mainHalf, u_mainHalf.y);
  float dSat = length(px - u_satCenter) - u_satRadius;
  return smin(dMain, dSat, u_smoothK);
}

void main() {
  vec2 px = v_uv * u_res;
  float d = mapScene(px);

  // Tight, transparent outer rim halo hugging the liquid silhouette (zero opaque box!)
  float glowAlpha = exp(-max(d, 0.0) / (3.8 * u_scale)) * (0.28 + 0.14 * u_stealth);
  vec3 stealthAccent = mix(u_auraCol, vec3(0.28, 0.78, 0.96), clamp(v_uv.x, 0.0, 1.0) * u_stealth * 0.65);

  float aa = 1.05 * u_scale;
  float inside = 1.0 - smoothstep(-aa, aa, d);
  if (inside <= 0.001) {
    if (glowAlpha <= 0.003) {
      outColor = vec4(0.0, 0.0, 0.0, 0.0);
      return;
    }
    outColor = vec4(stealthAccent * glowAlpha, glowAlpha);
    return;
  }

  // Analytical-quality central-difference normal across the liquid neck
  float eps = 0.75 * u_scale;
  vec2 grad = normalize(vec2(
    mapScene(px + vec2(eps, 0.0)) - mapScene(px - vec2(eps, 0.0)),
    mapScene(px + vec2(0.0, eps)) - mapScene(px - vec2(0.0, eps))
  ) + vec2(1e-5));

  // Deep Mantu obsidian-violet glass interior (#11061e core -> #200d38 outer curvature)
  vec3 coreBody = vec3(0.067, 0.024, 0.118);
  vec3 rimBody = vec3(0.135, 0.055, 0.245);
  float innerDepth = clamp(-d / max(u_mainHalf.y * 0.92, 1.0), 0.0, 1.0);
  vec3 body = mix(rimBody, coreBody, smoothstep(0.0, 0.78, innerDepth));

  // Subtle top-left violet glass curvature sheen inside the island
  float topSheen = clamp((px.y - u_mainCenter.y) / max(u_mainHalf.y, 1.0), 0.0, 1.0);
  body += mix(vec3(0.28, 0.12, 0.48), u_fresnelCol, 0.35) * pow(topSheen, 2.0) * 0.19;

  // Crisp 1px specular Fresnel rim highlight in Mantu lavender (with stealth cyan tint when active)
  float rimLine = exp(-abs(d + 0.55 * u_scale) / (1.25 * u_scale));
  vec2 lightDir = normalize(vec2(-0.35, 0.93));
  float dirWeight = 0.48 + 0.52 * clamp(dot(grad, lightDir) * 0.5 + 0.5, 0.0, 1.0);
  vec3 fresnel = mix(u_fresnelCol, vec3(0.55, 0.85, 1.0), clamp(v_uv.x, 0.0, 1.0) * u_stealth * 0.45);
  body += fresnel * rimLine * (0.34 + 0.30 * dirWeight);

  // Premultiplied-friendly alpha blend against transparent outer glow
  float outA = clamp(inside + glowAlpha * (1.0 - inside), 0.0, 1.0);
  vec3 outRgb = mix(stealthAccent, body, inside);
  outColor = vec4(outRgb * outA, outA);
}
`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type)
  if (!s) return null
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s)
    return null
  }
  return s
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  if (!vs || !fs) return null
  const prog = gl.createProgram()
  if (!prog) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w * 0.5, h * 0.5)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

export interface LiquidIslandController {
  updateState(next: LiquidIslandVisualState): void
  setReducedMotion(reduced: boolean): void
  setPaused(paused: boolean): void
  resize(): void
  destroy(): void
}

export function createLiquidIslandRenderer(
  host: HTMLElement,
  glCanvas: HTMLCanvasElement,
  uiCanvas: HTMLCanvasElement,
  initialState: LiquidIslandVisualState,
  initialReducedMotion: boolean,
  isHidden: () => boolean
): LiquidIslandController {
  let state = initialState
  let reducedMotion = initialReducedMotion
  let paused = false
  let destroyed = false
  let phase = 0.24 // Start right as the liquid satellite pulls out so Tony sees the signature morph right away!
  let curSplit = evalLiquidSplit(phase)
  let lastMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  /** What the WebGL layer last drew. It has no time input, so an unchanged shape is not drawn again. */
  let drawnShape = ''
  const restingIdleFrameMs = liquidRestingIdleFrameMs()
  let width = 432
  let height = 68
  let lastDpr = Math.min(window.devicePixelRatio || 1, 2)
  let glLost = false

  function isRestingIdle(): boolean {
    return (
      !state.recording && !state.hovered && !state.recordHovered && (state.tone === 'brand' || state.tone === 'quiet')
    )
  }

  const lockedOpen = (): boolean => Boolean(state.hovered || state.recording)
  const splitTarget = (): number => (lockedOpen() ? 1.0 : evalLiquidSplit(phase))

  /** The frame rate the picture needs now: the full one while the shape moves, the calm one for the meter alone. */
  function fps(): number | null {
    const moving = Math.abs(curSplit - splitTarget()) > SPLIT_SETTLED || (!lockedOpen() && isSliding(phase))
    const resting = restingIdleFrameMs > 0 && isRestingIdle() ? 1000 / restingIdleFrameMs : null
    if (moving) return resting
    const calm = orbFrameBudget({ resting: false, calm: true, engaged: true })
    return resting === null ? calm : Math.min(resting, calm)
  }

  let gl: WebGL2RenderingContext | null = null
  try {
    gl = glCanvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power'
    })
  } catch {
    gl = null
  }
  const uiCtx = uiCanvas.getContext('2d')

  let program: WebGLProgram | null = null
  let vao: WebGLVertexArrayObject | null = null
  let uRes: WebGLUniformLocation | null = null
  let uMainCenter: WebGLUniformLocation | null = null
  let uMainHalf: WebGLUniformLocation | null = null
  let uSatCenter: WebGLUniformLocation | null = null
  let uSatRadius: WebGLUniformLocation | null = null
  let uSmoothK: WebGLUniformLocation | null = null
  let uScale: WebGLUniformLocation | null = null
  let uAuraCol: WebGLUniformLocation | null = null
  let uFresnelCol: WebGLUniformLocation | null = null
  let uStealth: WebGLUniformLocation | null = null

  function initGl(): void {
    if (!gl || glLost) return
    drawnShape = ''
    program = createProgram(gl, FULLSCREEN_VS, METIS_METABALL_FS)
    if (!program) return
    uRes = gl.getUniformLocation(program, 'u_res')
    uMainCenter = gl.getUniformLocation(program, 'u_mainCenter')
    uMainHalf = gl.getUniformLocation(program, 'u_mainHalf')
    uSatCenter = gl.getUniformLocation(program, 'u_satCenter')
    uSatRadius = gl.getUniformLocation(program, 'u_satRadius')
    uSmoothK = gl.getUniformLocation(program, 'u_smoothK')
    uScale = gl.getUniformLocation(program, 'u_scale')
    uAuraCol = gl.getUniformLocation(program, 'u_auraCol')
    uFresnelCol = gl.getUniformLocation(program, 'u_fresnelCol')
    uStealth = gl.getUniformLocation(program, 'u_stealth')
    vao = gl.createVertexArray()
    gl.disable(gl.DEPTH_TEST)
    gl.clearColor(0, 0, 0, 0)
  }

  initGl()

  function resize(): void {
    if (destroyed) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    lastDpr = dpr
    const rect = host.getBoundingClientRect()
    const cssW = rect.width > 10 ? rect.width : 216
    const cssH = rect.height > 10 ? rect.height : 34
    width = Math.max(2, Math.round(cssW * dpr))
    height = Math.max(2, Math.round(cssH * dpr))
    if (glCanvas.width !== width || glCanvas.height !== height) {
      glCanvas.width = width
      glCanvas.height = height
      drawnShape = '' // sizing a canvas clears it
    }
    if (uiCanvas.width !== width || uiCanvas.height !== height) {
      uiCanvas.width = width
      uiCanvas.height = height
    }
    if (gl && !glLost) gl.viewport(0, 0, width, height)
  }

  function renderFrame(dt: number, forceStatic = false): void {
    const liveDpr = Math.min(window.devicePixelRatio || 1, 2)
    if (liveDpr !== lastDpr) resize()
    const pal = paletteForTone(state.tone)
    const targetSplit = forceStatic ? 1.0 : splitTarget()
    curSplit = forceStatic ? targetSplit : lerp(curSplit, targetSplit, dampFactor(11.0, dt))
    const split = curSplit

    // Geometry tuned cleanly for 216x34 CSS capsule (exact horizontal symmetry: 39.5px margins when split,
    // 88px margins when unified, matching RECORD_SATELLITE_HIT_RATIO = 0.75 on both macOS and Windows).
    const sc = height / 68.0
    const cy = height * 0.5

    const mainHalfW = lerp(128, 144, clamp(split, 0, 1)) * sc
    const mainHalfH = 26.5 * sc
    const mainCenterX = width * 0.5 - split * 32.5 * sc

    const satRadius = lerp(16.0, 24.5, clamp(split, 0, 1)) * sc
    const satOffset = lerp(mainHalfW - satRadius - 4.0 * sc, mainHalfW + satRadius + 16.0 * sc, split)
    const satCenterX = mainCenterX + satOffset

    const bridgeActivity = Math.sin(clamp(split, 0, 1) * Math.PI)
    const smoothK = (14.0 + 18.0 * bridgeActivity) * sc

    const shape = [mainCenterX, mainHalfW, satCenterX, satRadius, smoothK].map((v) => v.toFixed(1)).join()
    const shapeKey = `${shape},${width},${height},${state.tone},${state.stealth}`
    if (gl && program && !glLost && shapeKey !== drawnShape) {
      drawnShape = shapeKey
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(program)
      gl.bindVertexArray(vao)
      gl.uniform2f(uRes, width, height)
      gl.uniform2f(uMainCenter, mainCenterX, cy)
      gl.uniform2f(uMainHalf, mainHalfW, mainHalfH)
      gl.uniform2f(uSatCenter, satCenterX, cy)
      gl.uniform1f(uSatRadius, satRadius)
      gl.uniform1f(uSmoothK, smoothK)
      gl.uniform1f(uScale, sc)
      gl.uniform3f(uAuraCol, pal.auraRgb[0], pal.auraRgb[1], pal.auraRgb[2])
      gl.uniform3f(uFresnelCol, pal.fresnelRgb[0], pal.fresnelRgb[1], pal.fresnelRgb[2])
      gl.uniform1f(uStealth, state.stealth ? 1.0 : 0.0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    if (!uiCtx) return
    uiCtx.clearRect(0, 0, width, height)

    // Canvas 2D fallback body if WebGL2 context is unavailable or lost (Windows RDP/GPU reset/software VM/jsdom)
    if (!gl || !program || glLost) {
      uiCtx.save()
      uiCtx.fillStyle = 'rgba(20, 7, 36, 0.96)'
      uiCtx.strokeStyle = 'rgba(179, 136, 240, 0.58)'
      uiCtx.lineWidth = 1.4 * sc
      drawRoundedRect(uiCtx, mainCenterX - mainHalfW, cy - mainHalfH, mainHalfW * 2, mainHalfH * 2, mainHalfH)
      uiCtx.fill()
      uiCtx.stroke()
      if (split > 0.3) {
        uiCtx.strokeStyle = state.recordHovered ? 'rgba(243, 232, 255, 0.9)' : 'rgba(179, 136, 240, 0.58)'
        uiCtx.beginPath()
        uiCtx.arc(satCenterX, cy, satRadius, 0, TWO_PI)
        uiCtx.fill()
        uiCtx.stroke()
      }
      uiCtx.restore()
    }

    // 1. Left pulsing status dot + tracked Métis/LIVE label
    const dotX = mainCenterX - mainHalfW + 25.0 * sc
    const pulse = forceStatic ? 0.65 : 0.5 + 0.5 * Math.sin(phase * TWO_PI * 3.0)
    const glowR = (10.5 + pulse * 4.2) * sc
    const dotGlow = uiCtx.createRadialGradient(dotX, cy, 0, dotX, cy, glowR)
    dotGlow.addColorStop(0, pal.dotGlow0)
    dotGlow.addColorStop(0.45, pal.dotGlow1)
    dotGlow.addColorStop(1, pal.dotGlow2)
    uiCtx.fillStyle = dotGlow
    uiCtx.beginPath()
    uiCtx.arc(dotX, cy, glowR, 0, TWO_PI)
    uiCtx.fill()

    uiCtx.fillStyle = pal.dotCore
    uiCtx.beginPath()
    uiCtx.arc(dotX, cy, 4.2 * sc, 0, TWO_PI)
    uiCtx.fill()

    const fontPx = Math.max(10, Math.round(14.5 * sc))
    uiCtx.font = `700 ${fontPx}px ${MONO_FONT}`
    uiCtx.fillStyle = 'rgba(248, 244, 255, 0.95)'
    uiCtx.textAlign = 'left'
    uiCtx.textBaseline = 'middle'
    uiCtx.fillText(state.label, dotX + 13.5 * sc, cy + 0.8 * sc)

    // 2. Right 7-bar symmetrical Métis harmonic equalizer
    const eqCenterX = mainCenterX + mainHalfW - 44.0 * sc
    const barCount = 7
    const barGap = 6.2 * sc
    const barW = 2.9 * sc
    const aLoop = phase * TWO_PI
    const energy = state.eqEnergy

    for (let i = 0; i < barCount; i++) {
      const relIdx = i - 3
      const env = 1.0 - Math.abs(relIdx) * 0.18
      const w1 = forceStatic ? 0.6 : 0.5 + 0.5 * Math.sin(aLoop * 4.0 + i * 0.85)
      const w2 = forceStatic ? 0.5 : 0.5 + 0.5 * Math.cos(aLoop * 6.0 - i * 1.15)
      const harmonic = 0.24 + 0.76 * (0.62 * w1 + 0.38 * w2)
      const hNorm = clamp(lerp(0.26, harmonic, energy) * env, 0.18, 1.0)
      const barH = (5.5 + hNorm * 22.0) * sc
      const bx = eqCenterX + relIdx * barGap - barW * 0.5
      const by = cy - barH * 0.5

      const barGrad = uiCtx.createLinearGradient(bx, by, bx, by + barH)
      barGrad.addColorStop(0, pal.barTop)
      barGrad.addColorStop(0.5, pal.barMid)
      barGrad.addColorStop(1, pal.barBot)
      uiCtx.fillStyle = barGrad
      drawRoundedRect(uiCtx, bx, by, barW, barH, barW * 0.5)
      uiCtx.fill()
    }

    // 3. Detached right liquid satellite circle: Métis concentric orbital ring (or pending badge)
    const satAlpha = clamp((split - 0.52) / 0.32, 0, 1)
    if (satAlpha > 0.01) {
      uiCtx.save()
      uiCtx.globalAlpha = satAlpha
      const ringGlow = uiCtx.createRadialGradient(satCenterX, cy, 0, satCenterX, cy, 18.0 * sc)
      ringGlow.addColorStop(0, pal.satGlow0)
      ringGlow.addColorStop(1, pal.satGlow1)
      uiCtx.fillStyle = ringGlow
      uiCtx.beginPath()
      uiCtx.arc(satCenterX, cy, 18.0 * sc, 0, TWO_PI)
      uiCtx.fill()

      if (state.satelliteBadge) {
        uiCtx.strokeStyle = pal.satRing
        uiCtx.lineWidth = 1.7 * sc
        uiCtx.beginPath()
        uiCtx.arc(satCenterX, cy, 11.2 * sc, 0, TWO_PI)
        uiCtx.stroke()

        uiCtx.font = `700 ${Math.max(9, Math.round(13 * sc))}px ${MONO_FONT}`
        uiCtx.fillStyle = 'rgba(255, 255, 255, 0.96)'
        uiCtx.textAlign = 'center'
        uiCtx.textBaseline = 'middle'
        uiCtx.fillText(state.satelliteBadge, satCenterX, cy + 0.8 * sc)
      } else if (state.recording) {
        // Active recording: glowing outer ring + crisp stop square inside satellite circle
        uiCtx.strokeStyle = state.recordHovered ? 'rgba(255, 255, 255, 0.96)' : pal.satRing
        uiCtx.lineWidth = (state.recordHovered ? 2.2 : 1.85) * sc
        uiCtx.beginPath()
        uiCtx.arc(satCenterX, cy, (state.recordHovered ? 10.6 : 9.8) * sc, 0, TWO_PI)
        uiCtx.stroke()

        const sq = (state.recordHovered ? 7.6 : 6.8) * sc
        uiCtx.fillStyle = 'rgba(240, 113, 122, 0.98)'
        drawRoundedRect(uiCtx, satCenterX - sq * 0.5, cy - sq * 0.5, sq, sq, 1.8 * sc)
        uiCtx.fill()
      } else {
        // Outer orbital record ring (brightens and gently lifts on hover to signal click-to-record)
        uiCtx.strokeStyle = state.recordHovered ? 'rgba(243, 232, 255, 0.98)' : pal.satRing
        uiCtx.lineWidth = (state.recordHovered ? 2.25 : 1.85) * sc
        uiCtx.beginPath()
        uiCtx.arc(satCenterX, cy, (state.recordHovered ? 10.6 : 9.6) * sc, 0, TWO_PI)
        uiCtx.stroke()

        // Inner glowing record core dot (shifts subtly toward luminous rose-violet on hover)
        uiCtx.fillStyle = state.recordHovered ? 'rgba(240, 113, 122, 0.96)' : pal.dotCore
        uiCtx.beginPath()
        uiCtx.arc(satCenterX, cy, (state.recordHovered ? 4.4 : 3.6) * sc, 0, TWO_PI)
        uiCtx.fill()
      }
      uiCtx.restore()
    }
  }

  const loop = createFrameLoop(tick, fps, {
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (handle) => window.cancelAnimationFrame(handle),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => performance.now()
  })

  function schedule(): void {
    if (destroyed || loop.running) return
    if (paused || reducedMotion || isHidden()) return
    lastMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
    loop.start()
  }

  function stopLoop(): void {
    loop.stop()
  }

  function tick(now: number): void {
    if (destroyed || paused || reducedMotion || isHidden()) return stopLoop()
    // Up to 200 ms, so the choreography keeps its speed at the slowest frame rate.
    const dt = clamp((now - lastMs) * 0.001, 0.001, 0.2)
    lastMs = now
    phase = (phase + (dt * state.morphSpeed) / DEFAULT_DURATION_S) % 1
    renderFrame(dt, false)
  }

  resize()
  renderFrame(0.016, reducedMotion)
  if (!reducedMotion && !isHidden()) {
    schedule()
  }

  const ro =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          resize()
          if (reducedMotion || paused) renderFrame(0.016, reducedMotion)
        })
      : null
  ro?.observe(host)

  const onVis = (): void => {
    if (isHidden()) {
      stopLoop()
    } else if (!reducedMotion && !paused) {
      drawnShape = ''
      renderFrame(0.016, false)
      schedule()
    }
  }
  document.addEventListener('visibilitychange', onVis)
  const unsubscribeOverlayHidden = subscribeOverlayHidden(onVis)

  const onContextLost = (e: Event): void => {
    e.preventDefault()
    glLost = true
    program = null
    vao = null
    renderFrame(0.016, reducedMotion)
  }
  const onContextRestored = (): void => {
    glLost = false
    initGl()
    resize()
    renderFrame(0.016, reducedMotion)
  }
  glCanvas.addEventListener('webglcontextlost', onContextLost)
  glCanvas.addEventListener('webglcontextrestored', onContextRestored)

  return {
    updateState(next: LiquidIslandVisualState): void {
      state = next
      if (reducedMotion || paused || isHidden()) {
        renderFrame(0.016, reducedMotion)
      } else {
        schedule()
      }
    },
    setReducedMotion(next: boolean): void {
      reducedMotion = next
      if (reducedMotion) {
        stopLoop()
        renderFrame(0.016, true)
      } else {
        schedule()
      }
    },
    setPaused(next: boolean): void {
      paused = next
      if (paused) stopLoop()
      else schedule()
    },
    resize,
    destroy(): void {
      destroyed = true
      stopLoop()
      ro?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      unsubscribeOverlayHidden()
      glCanvas.removeEventListener('webglcontextlost', onContextLost)
      glCanvas.removeEventListener('webglcontextrestored', onContextRestored)
      if (gl && !glLost) {
        if (vao) gl.deleteVertexArray(vao)
        if (program) gl.deleteProgram(program)
        vao = null
        program = null
        try {
          const detached = typeof Element === 'undefined' || !(glCanvas instanceof Element) || !glCanvas.isConnected
          if (detached) gl.getExtension('WEBGL_lose_context')?.loseContext()
        } catch {
          // Ignore environments without WEBGL_lose_context
        }
      }
    }
  }
}
