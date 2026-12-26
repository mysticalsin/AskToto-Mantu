/**
 * Jarvis particle orb. Port of tonys-jarvis / jarvis2.0 `frontend/src/orb.ts`
 * (floating cloud + connection lines + electrons along those lines).
 *
 * Fullscreen orb.ts sizes the renderer to window.innerWidth/innerHeight.
 * This mount is the Jarvis Settings pill / Bar rest when style is `obsidian`:
 * 41 host, never fullscreen. Particle count and point size scale with hostPx
 * so the 41 pill is a clean sphere, not 2000 sparkles cropped from orb.ts.
 * DPR is at least 2. Soft disc sprites, not square pixels. No gray box. No Métis M.
 */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Clock,
  Color,
  DataTexture,
  LineBasicMaterial,
  LinearFilter,
  LineSegments,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  WebGLRenderer
} from 'three'

export const JARVIS_ORB_COLOR = 0x4ca8e8
const COLOR_IDLE = new Color(JARVIS_ORB_COLOR)
const COLOR_THINKING = new Color(0x6ec4ff)
const COLOR_SPEAKING = new Color(0x5ab8f0)

export const JARVIS_DT_DEFAULT_S = 1 / 60
export const JARVIS_DT_MIN_S = 0.001
/** Wide enough for the 6 fps resting cadence; a longer gap is a pause, not motion to catch up on. */
export const JARVIS_DT_MAX_S = 0.2
/** Largest 60 Hz step the spring integration takes at once (50 ms). Slow frames are cut into these. */
const JARVIS_SUBSTEP_MAX = 3

/** Clamp elapsed frame delta to prevent integration spikes after pauses or hidden tabs. */
export function jarvisFrameDt(clockAt: number, lastClockAt: number | null): number {
  if (lastClockAt === null) return JARVIS_DT_DEFAULT_S
  return Math.min(Math.max(clockAt - lastClockAt, JARVIS_DT_MIN_S), JARVIS_DT_MAX_S)
}

/** Frame-rate-independent exponential smoothing factor equivalent to `k` per 60 Hz frame. */
export function jarvisLerpAlpha(k: number, step: number): number {
  return 1 - Math.pow(1 - k, step)
}

/** Frame-rate-independent multiplicative damping equivalent to `factor` per 60 Hz frame. */
export function jarvisDampFactor(factor: number, step: number): number {
  return Math.pow(factor, step)
}
import { JARVIS_ORB_STATES, isJarvisOrbState, resolveJarvisOrbState, type JarvisOrbState } from './jarvis-orb-state'
import {
  JARVIS_COSMIC_PALETTE,
  JARVIS_HOME_MIN_RATIO,
  JARVIS_INNER_FLOOR_RATIO,
  buildJarvisHomeRatios,
  buildJarvisParticleColors,
  stepJarvisParticles,
  updateJarvisParticleColors
} from './jarvis-orb-physics'
export {
  JARVIS_COSMIC_PALETTE,
  JARVIS_HOME_MIN_RATIO,
  JARVIS_INNER_FLOOR_RATIO,
  buildJarvisHomeRatios,
  buildJarvisParticleColors,
  stepJarvisParticles,
  updateJarvisParticleColors
}
import { JARVIS_CORE_FRAG, JARVIS_CORE_VERT, JARVIS_PARTICLE_FRAG, JARVIS_PARTICLE_VERT } from './jarvis-orb-shaders'
import { createFrameLoop, isLowVisuals, jarvisLoopFps } from './decorative-frame-loop'
import { subscribeDevicePixelRatio } from './orb-backing'
import { createOrbLoopController } from './orb-motion'
export { JARVIS_ORB_STATES, isJarvisOrbState, resolveJarvisOrbState, type JarvisOrbState }

/** orb.ts fullscreen count. The 41 pill must thin this. Never crop 2000 into 41px. */
export const JARVIS_PARTICLE_COUNT = 2000
/** Tony lock: pill intensity = 800 (615e5fa). 220 was a regression that looked washed out. */
export const JARVIS_PILL_PARTICLE_COUNT = 800
export const JARVIS_ELECTRON_COUNT = 3
export const JARVIS_MAX_LINES = 8000
export const JARVIS_CLOUD_SEED_RADIUS = 25
export const JARVIS_CAMERA_Z = 80
export const JARVIS_PILL_CAMERA_Z = 52
export const JARVIS_LINE_DISTANCE = 8
export const JARVIS_HOST_PX = 41
/** orb.ts was tuned on a ~viewport canvas. Scale count and points from this. */
export const JARVIS_SIZE_REF_PX = 900
export const JARVIS_PILL_HOST_PX = 48
export const JARVIS_MIN_DPR = 2

export interface JarvisStateTarget {
  radius: number
  speed: number
  bright: number
  size: number
  lineAmount: number
  electronRate: number
}

/** Idle / listen / think / speak targets from orb.ts. */
export const JARVIS_STATE_TARGET: Record<JarvisOrbState, JarvisStateTarget> = {
  idle: { radius: 28, speed: 0.2, bright: 0.5, size: 0.35, lineAmount: 0.15, electronRate: 0 },
  listening: { radius: 22, speed: 0.3, bright: 0.65, size: 0.4, lineAmount: 0.4, electronRate: 0 },
  thinking: { radius: 16, speed: 0.5, bright: 0.7, size: 0.3, lineAmount: 1, electronRate: 0.015 },
  speaking: { radius: 18, speed: 0.2, bright: 0.7, size: 0.4, lineAmount: 0.8, electronRate: 0 }
}

/** orb.ts seed: random spherical cloud, not a fibonacci cage. */
export function seedJarvisCloud(count: number, radius: number): { pos: Float32Array; phase: Float32Array } {
  const pos = new Float32Array(count * 3)
  const phase = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const theta = Math.random() * Math.PI * 2
    const phi = Math.acos(2 * Math.random() - 1)
    const r = Math.pow(Math.random(), 0.5) * radius
    pos[i * 3] = r * Math.sin(phi) * Math.cos(theta)
    pos[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta)
    pos[i * 3 + 2] = r * Math.cos(phi)
    phase[i] = Math.random() * 1000
  }
  return { pos, phase }
}

/** Thin the cloud with host size. 41 → 800 (intense). Never keep orb.ts 2000 on the pill. */
export function jarvisParticleCountForHost(hostPx: number): number {
  const h = Math.max(1, hostPx)
  if (h >= JARVIS_SIZE_REF_PX) return JARVIS_PARTICLE_COUNT
  const scaled = Math.round(JARVIS_PARTICLE_COUNT * (h / JARVIS_SIZE_REF_PX) * 2.4)
  return Math.min(JARVIS_PARTICLE_COUNT, Math.max(JARVIS_PILL_PARTICLE_COUNT, scaled))
}

export function jarvisCameraZForHost(hostPx: number): number {
  if (hostPx <= JARVIS_PILL_HOST_PX) return JARVIS_PILL_CAMERA_Z
  if (hostPx <= 96) return 68
  return JARVIS_CAMERA_Z
}

/** Vertical half-height of the 45° view at z=0. Sphere radius must meet this to fill. */
export function jarvisVisibleHalfHeight(cameraZ: number, fovDeg = 45): number {
  return cameraZ * Math.tan((fovDeg * Math.PI) / 360)
}

/**
 * Idle 28 already fills at pill Z. Thinking's fullscreen 16 would sit as a marble
 * in the 41 clip. Keep idle/thinking a dense full sphere on the pill.
 */
export function jarvisStateRadiusForHost(state: JarvisOrbState, hostPx: number): number {
  const base = JARVIS_STATE_TARGET[state].radius
  if (hostPx <= JARVIS_PILL_HOST_PX) return Math.max(26, base)
  return base
}

/** True when the cloud diameter covers the host (not a corner marble). */
export function jarvisCloudFillsHost(input: { hostPx: number; cameraZ: number; radius: number }): boolean {
  if (input.hostPx <= 0 || input.cameraZ <= 0 || input.radius <= 0) return false
  return input.radius >= jarvisVisibleHalfHeight(input.cameraZ) * 0.92
}

export function jarvisSizeAttenuationForHost(hostPx: number): boolean {
  return hostPx > 96
}

/** Soft pixel size on the pill. Tiny 1px dots read as sparkle noise. */
export function jarvisPointSizeForHost(baseSize: number, hostPx: number): number {
  if (hostPx <= JARVIS_PILL_HOST_PX) return Math.min(3.8, Math.max(2.4, baseSize * 7.2))
  if (hostPx <= 96) return Math.min(3.4, Math.max(2.0, baseSize * 5.6))
  return baseSize * (JARVIS_SIZE_REF_PX / Math.max(1, hostPx))
}

export const JARVIS_LOW_SPEC_MAX_DPR = 1.25

/** Never muddy 1x on standard hardware; cap at 1.25 on low and ultra-low tiers (004 FR-015). Retina stays 2-3. */
export function jarvisPixelRatio(dpr?: number, lowSpec = isLowVisuals()): number {
  const n =
    dpr && dpr > 0 ? dpr : typeof window !== 'undefined' ? window.devicePixelRatio || JARVIS_MIN_DPR : JARVIS_MIN_DPR
  if (lowSpec) return Math.min(JARVIS_LOW_SPEC_MAX_DPR, Math.max(1, n))
  return Math.min(3, Math.max(JARVIS_MIN_DPR, n))
}

export function jarvisLineStepForCount(count: number, lowSpec = isLowVisuals()): number {
  const base = count <= 320 ? Math.max(2, Math.floor(count / 90)) : Math.max(1, Math.floor(count / 600))
  return lowSpec ? Math.max(4, base) : base
}

function cssBoxSize(el: { clientWidth?: number; clientHeight?: number } | null | undefined): number {
  const w = el?.clientWidth ?? 0
  const h = el?.clientHeight ?? 0
  if (w > 0 && h > 0) return Math.max(1, Math.round(Math.min(w, h)))
  return 0
}

/**
 * CSS host, not the 2x backing attribute. width=82 on a 41 pill must stay 41.
 * Prefer the 41 `.obsidian-orb` parent. A 0×0 pre-layout canvas or a 64
 * `.aw-orb canvas` rule must not size the WebGL viewport — that packs the
 * sphere into the bottom-right of the clip.
 */
export function hostCssSize(canvas: HTMLCanvasElement): number {
  const fromHost = cssBoxSize(canvas.parentElement)
  if (fromHost > 0) return fromHost <= 64 ? JARVIS_HOST_PX : fromHost
  const fromCanvas = cssBoxSize(canvas)
  if (fromCanvas > 0) {
    if (fromCanvas > JARVIS_HOST_PX && fromCanvas <= 64) return JARVIS_HOST_PX
    return fromCanvas
  }
  const attr = Math.min(canvas.width || 0, canvas.height || 0)
  if (attr >= JARVIS_HOST_PX * 2) return JARVIS_HOST_PX
  return JARVIS_HOST_PX
}

/** Crisp pinpoint starlight sprite (hot jewel core + tight cosmic aura + faint 4-point glint). */
export function createJarvisPointSprite(): DataTexture {
  const s = 64
  const data = new Uint8Array(s * s * 4)
  const cx = (s - 1) / 2
  const r = s / 2
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = (x - cx) / r
      const dy = (y - cx) / r
      const d = Math.hypot(dx, dy)
      const i = (y * s + x) * 4
      if (d >= 1) {
        data[i] = 255
        data[i + 1] = 255
        data[i + 2] = 255
        data[i + 3] = 0
        continue
      }
      const edge = 1 - d
      const core = Math.exp(-d * d * 10.5)
      const aura = Math.exp(-d * 3.5) * edge * edge * 0.46
      const intensity = Math.min(1, core + aura)
      data[i] = 255
      data[i + 1] = 255
      data[i + 2] = 255
      data[i + 3] = Math.round(intensity * 255)
    }
  }
  const tex = new DataTexture(data, s, s, RGBAFormat)
  // DataTexture defaults to NearestFilter (blocky square pixels); LinearFilter makes every star silky subpixel-smooth.
  tex.minFilter = LinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

export interface JarvisOrbHandle {
  /** `producing`: an answer is being written, whatever state is drawn, so paint at the full rate. */
  setState: (state: JarvisOrbState, producing?: boolean) => void
  /** OS reduced motion: below 1 slows the cloud (gentle, never frozen). */
  setMotionScale: (scale: number) => void
  setAnalyser: (a: AnalyserNode | null) => void
  dispose: () => void
}

export interface JarvisOrbOptions {
  /** One static frame, no loop. Unselected picker cards and OS reduced motion pass true. */
  reducedMotion?: boolean
  /** Clock and drift multiplier (lib/orb-motion.ts orbMotionScale). 1 by default. */
  motionScale?: number
  state?: JarvisOrbState
  /** Visible CSS host. The 41 pill passes this so a 0×0 first layout cannot mis-fit. */
  hostPx?: number
  /** Invoked when a lost WebGL context is restored (e.g. after macOS sleep/wake) so the host can remount cleanly. */
  onContextRestored?: () => void
}

interface Electron {
  sx: number
  sy: number
  sz: number
  ex: number
  ey: number
  ez: number
  t: number
  speed: number
}

/**
 * Mount the sentient particle sphere on a pill/circle canvas.
 * Returns null if WebGL is unavailable so the CSS disc stays, not a gray box.
 */
export function createJarvisOrb(canvas: HTMLCanvasElement, opts: JarvisOrbOptions = {}): JarvisOrbHandle | null {
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'low-power'
    })
    if (!renderer.getContext()) return null
  } catch {
    return null
  }

  let activeRenderDpr = jarvisPixelRatio()
  const fit = (): number => {
    const measured = hostCssSize(canvas)
    const css = opts.hostPx && opts.hostPx > 0 ? Math.max(1, Math.round(opts.hostPx)) : measured
    // Supersample the 41px pill orb to 4x backing (164x164) on standard/Retina hardware for silky subpixel anti-aliasing.
    const superSample = !isLowVisuals() && css <= JARVIS_PILL_HOST_PX ? 2 : 1
    activeRenderDpr = Math.min(4, jarvisPixelRatio() * superSample)
    renderer.setPixelRatio(activeRenderDpr)
    renderer.setSize(css, css, false)
    renderer.setViewport(0, 0, css, css)
    canvas.style.setProperty('width', `${css}px`, 'important')
    canvas.style.setProperty('height', `${css}px`, 'important')
    return css
  }

  // Transparent clear: the CSS disc is the dark circle. An opaque canvas was a muddy gray box.
  renderer.setClearColor(0x050508, 0)
  let hostPx = fit()

  const scene = new Scene()
  const camera = new PerspectiveCamera(45, 1, 1, 1000)
  camera.position.z = jarvisCameraZForHost(hostPx)

  const N = jarvisParticleCountForHost(hostPx)
  const { pos, phase } = seedJarvisCloud(N, JARVIS_CLOUD_SEED_RADIUS)
  const homeRatios = buildJarvisHomeRatios(pos, JARVIS_CLOUD_SEED_RADIUS)
  const { colors, sizes, paletteIndex, twinklePhase } = buildJarvisParticleColors(N, phase)
  const vel = new Float32Array(N * 3)
  const attenuate = jarvisSizeAttenuationForHost(hostPx)
  const pointSprite = createJarvisPointSprite()

  // Breathing sentient volumetric plasma nucleus behind the particle constellation
  const coreGeo = new BufferGeometry()
  coreGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0]), 3))
  const coreMat = new ShaderMaterial({
    uniforms: {
      uCoreSize: { value: hostPx * 0.92 },
      uPixelRatio: { value: activeRenderDpr },
      uTime: { value: 0 },
      uPulse: { value: 1.0 },
      uPrimary: { value: new Color(0x2884f5) },
      uSecondary: { value: new Color(0x8b46ff) }
    },
    vertexShader: JARVIS_CORE_VERT,
    fragmentShader: JARVIS_CORE_FRAG,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false
  })
  const coreOrb = new Points(coreGeo, coreMat)
  scene.add(coreOrb)

  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(pos, 3))
  geo.setAttribute('color', new BufferAttribute(colors, 3))
  geo.setAttribute('aSize', new BufferAttribute(sizes, 1))
  const mat = new ShaderMaterial({
    uniforms: {
      uSizeScale: { value: jarvisPointSizeForHost(0.42, hostPx) },
      uPixelRatio: { value: activeRenderDpr },
      uAttenuate: { value: attenuate ? 1 : 0 },
      uOpacity: { value: hostPx <= JARVIS_PILL_HOST_PX ? 0.84 : 0.65 }
    },
    vertexShader: JARVIS_PARTICLE_VERT,
    fragmentShader: JARVIS_PARTICLE_FRAG,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false
  })
  const points = new Points(geo, mat)
  scene.add(points)

  const linePos = new Float32Array(JARVIS_MAX_LINES * 6)
  const lineGeo = new BufferGeometry()
  lineGeo.setAttribute('position', new BufferAttribute(linePos, 3))
  lineGeo.setDrawRange(0, 0)
  const lineMat = new LineBasicMaterial({
    color: JARVIS_ORB_COLOR,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false
  })
  const lines = new LineSegments(lineGeo, lineMat)
  scene.add(lines)

  const electronGeo = new BufferGeometry()
  const electronPos = new Float32Array(JARVIS_ELECTRON_COUNT * 3)
  electronGeo.setAttribute('position', new BufferAttribute(electronPos, 3))
  electronGeo.setDrawRange(0, 0)
  const electronMat = new PointsMaterial({
    color: 0xffffff,
    size: jarvisPointSizeForHost(0.8, hostPx),
    map: pointSprite,
    transparent: true,
    opacity: 1,
    sizeAttenuation: attenuate,
    blending: AdditiveBlending,
    depthWrite: false
  })
  const electrons = new Points(electronGeo, electronMat)
  scene.add(electrons)

  const activeElectrons: Electron[] = []
  let electronSpawnRate = 0
  let targetElectronRate = 0
  let lastElectronSpawn = 0

  let state: JarvisOrbState = opts.state && isJarvisOrbState(opts.state) ? opts.state : 'idle'
  let targetRadius = 25
  let currentRadius = 25
  let targetSpeed = 0.3
  let currentSpeed = 0.3
  let targetBright = 0.6
  let currentBright = 0.6
  let targetSize = 0.4
  let currentSize = 0.4
  let lineAmount = 0
  let targetLineAmount = 0
  const lineDistance = JARVIS_LINE_DISTANCE

  let spinX = 0
  let spinY = 0
  let spinZ = 0
  let transitionEnergy = 0
  let lastState: JarvisOrbState = state

  let cloudZ = 0
  let cloudZVel = 0

  let analyser: AnalyserNode | null = null
  let freqData = new Uint8Array(64)
  let bass = 0
  let mid = 0

  const clock = new Clock()
  let disposed = false
  let contextLost = false
  const reduced = opts.reducedMotion === true
  const validScale = (scale: number | undefined): number =>
    typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
  let motionScale = validScale(opts.motionScale)
  // Scaled clock that stays continuous when motionScale changes mid-session.
  let motionTime = 0
  let lastClockAt: number | null = null
  let producing = false

  const applyTargets = (): void => {
    const next = JARVIS_STATE_TARGET[state]
    targetRadius = jarvisStateRadiusForHost(state, hostPx)
    targetSpeed = next.speed
    targetBright = next.bright
    targetSize = next.size
    targetLineAmount = next.lineAmount
    targetElectronRate = next.electronRate
  }
  applyTargets()

  const TAU = Math.PI * 2
  const paint = (): void => {
    if (disposed || contextLost) return
    if (renderer.getContext()?.isContextLost?.()) {
      contextLost = true
      loop.stop()
      return
    }
    const clockAt = clock.getElapsedTime()
    const rawDt = jarvisFrameDt(clockAt, lastClockAt)
    lastClockAt = clockAt
    motionTime += rawDt * motionScale
    const step = rawDt * 60 * motionScale
    const t = motionTime
    applyTargets()

    const stateAlpha = jarvisLerpAlpha(0.02, step)
    currentRadius += (targetRadius - currentRadius) * stateAlpha
    currentSpeed += (targetSpeed - currentSpeed) * stateAlpha
    currentBright += (targetBright - currentBright) * stateAlpha
    currentSize += (targetSize - currentSize) * stateAlpha
    lineAmount += (targetLineAmount - lineAmount) * stateAlpha
    electronSpawnRate += (targetElectronRate - electronSpawnRate) * stateAlpha

    if (state !== lastState) {
      transitionEnergy = 1
      lastState = state
    }
    transitionEnergy *= jarvisDampFactor(0.985, step)
    const idleSpin = (state === 'thinking' ? 0.0085 : state === 'listening' ? 0.0055 : 0.0032) * step
    spinY = (spinY + idleSpin) % TAU
    spinX = (spinX + Math.sin(t * 0.45) * 0.0012 * step) % TAU
    spinZ = (spinZ + Math.cos(t * 0.32) * 0.0008 * step) % TAU
    if (transitionEnergy > 0.05) {
      spinX = (spinX + transitionEnergy * 0.012 * Math.sin(t * 1.7) * step) % TAU
      spinY = (spinY + transitionEnergy * 0.015 * step) % TAU
      spinZ = (spinZ + transitionEnergy * 0.008 * Math.cos(t * 1.3) * step) % TAU
    }

    bass = 0
    mid = 0
    if (analyser) {
      analyser.getByteFrequencyData(freqData)
      let bSum = 0
      let mSum = 0
      for (let i = 0; i < 8; i++) bSum += freqData[i]
      for (let i = 8; i < 24; i++) mSum += freqData[i]
      bass = bSum / (8 * 255)
      mid = mSum / (16 * 255)
    }

    const zAmp = hostPx <= JARVIS_PILL_HOST_PX ? 0.28 : 1
    let zTarget = Math.sin(t * 0.12) * 8 * zAmp
    if (state === 'thinking') zTarget = (Math.sin(t * 0.3) * 15 + Math.sin(t * 0.9) * 6) * zAmp
    else if (state === 'speaking') zTarget = (Math.sin(t * 0.15) * 6 - bass * 10) * zAmp
    const substeps = Math.max(1, Math.ceil(step / JARVIS_SUBSTEP_MAX))
    const subStep = step / substeps
    for (let i = 0; i < substeps; i++) {
      cloudZVel += (zTarget - cloudZ) * 0.008 * subStep
      cloudZVel *= jarvisDampFactor(0.94, subStep)
      cloudZ += cloudZVel * subStep
    }

    points.rotation.x = spinX
    points.rotation.y = spinY
    points.rotation.z = spinZ
    points.position.z = cloudZ
    lines.rotation.x = spinX
    lines.rotation.y = spinY
    lines.rotation.z = spinZ
    lines.position.z = cloudZ

    const p = geo.getAttribute('position')
    const a = p.array as Float32Array
    const cAttr = geo.getAttribute('color')
    const ca = cAttr.array as Float32Array
    for (let i = 0; i < substeps; i++) {
      stepJarvisParticles({
        pos: a,
        vel,
        phase,
        homeRatios,
        count: N,
        t,
        step: subStep,
        velDamp: jarvisDampFactor(0.99, subStep),
        currentRadius,
        currentSpeed,
        state,
        bass,
        mid
      })
    }
    updateJarvisParticleColors({
      pos: a,
      colors: ca,
      paletteIndex,
      twinklePhase,
      count: N,
      t,
      currentRadius,
      spinY,
      state
    })
    p.needsUpdate = true
    cAttr.needsUpdate = true

    const lp = lineGeo.getAttribute('position')
    const la = lp.array
    let connectionCount = 0
    const effectiveLineAmount = Math.max(lineAmount, 0.16)
    if (effectiveLineAmount > 0.01) {
      let lineCount = 0
      const maxDist = lineDistance * (1 + bass * 0.5)
      const maxDistSq = maxDist * maxDist
      const lineStep = jarvisLineStepForCount(N)

      for (let i = 0; i < N && lineCount < JARVIS_MAX_LINES; i += lineStep) {
        const i3 = i * 3
        const x1 = a[i3]
        const y1 = a[i3 + 1]
        const z1 = a[i3 + 2]
        for (let j = i + lineStep; j < N && lineCount < JARVIS_MAX_LINES; j += lineStep) {
          const j3 = j * 3
          const dx = a[j3] - x1
          const dy = a[j3 + 1] - y1
          const dz = a[j3 + 2] - z1
          if (dx * dx + dy * dy + dz * dz < maxDistSq) {
            const idx = lineCount * 6
            la[idx] = x1
            la[idx + 1] = y1
            la[idx + 2] = z1
            la[idx + 3] = a[j3]
            la[idx + 4] = a[j3 + 1]
            la[idx + 5] = a[j3 + 2]
            lineCount++
          }
        }
      }
      lineGeo.setDrawRange(0, lineCount * 2)
      lp.needsUpdate = true
      lineMat.opacity = effectiveLineAmount * (hostPx <= JARVIS_PILL_HOST_PX ? 0.22 : 0.13)
      connectionCount = Math.min(lineCount, 500)
    } else {
      lineGeo.setDrawRange(0, 0)
    }

    if (connectionCount > 0 && (electronSpawnRate > 0.005 || state === 'idle' || state === 'listening')) {
      const cooldown = state === 'thinking' ? 0.5 : 1.05
      if (activeElectrons.length < JARVIS_ELECTRON_COUNT && t - lastElectronSpawn > cooldown) {
        const ci = Math.floor(Math.random() * connectionCount) * 6
        activeElectrons.push({
          sx: la[ci],
          sy: la[ci + 1],
          sz: la[ci + 2],
          ex: la[ci + 3],
          ey: la[ci + 4],
          ez: la[ci + 5],
          t: 0,
          speed: 0.006 + Math.random() * 0.005
        })
        lastElectronSpawn = t
      }
    }

    const ep = electronGeo.getAttribute('position')
    const ea = ep.array
    let aliveCount = 0
    for (let e = activeElectrons.length - 1; e >= 0; e--) {
      const el = activeElectrons[e]
      el.t += el.speed * step
      if (el.t >= 1) {
        activeElectrons.splice(e, 1)
        continue
      }
      const ei = aliveCount * 3
      ea[ei] = el.sx + (el.ex - el.sx) * el.t
      ea[ei + 1] = el.sy + (el.ey - el.sy) * el.t
      ea[ei + 2] = el.sz + (el.ez - el.sz) * el.t
      aliveCount++
    }
    electronGeo.setDrawRange(0, aliveCount)
    ep.needsUpdate = true
    electrons.rotation.x = spinX
    electrons.rotation.y = spinY
    electrons.rotation.z = spinZ
    electrons.position.z = cloudZ

    mat.uniforms.uOpacity.value = Math.min(0.9, currentBright * 0.96 + bass * 0.08)
    mat.uniforms.uSizeScale.value = jarvisPointSizeForHost(currentSize * 1.08 + bass * 0.05, hostPx)
    mat.uniforms.uPixelRatio.value = activeRenderDpr
    coreMat.uniforms.uTime.value = t
    coreMat.uniforms.uPixelRatio.value = activeRenderDpr
    coreMat.uniforms.uCoreSize.value = hostPx * (state === 'thinking' ? 0.98 : 0.9)
    coreMat.uniforms.uPulse.value = (state === 'thinking' ? 1.25 : state === 'listening' ? 1.12 : 1.0) + bass * 0.25
    electronMat.size = jarvisPointSizeForHost(1.05, hostPx)

    const colorAlpha = jarvisLerpAlpha(0.015, step)
    const targetColor = state === 'thinking' ? COLOR_THINKING : state === 'speaking' ? COLOR_SPEAKING : COLOR_IDLE
    lineMat.color.lerp(targetColor, colorAlpha)

    const drift = hostPx <= JARVIS_PILL_HOST_PX ? 0.35 : 1
    camera.position.x = Math.sin(t * 0.02) * 5 * drift
    camera.position.y = Math.cos(t * 0.03) * 3 * drift
    camera.position.z = jarvisCameraZForHost(hostPx)
    camera.lookAt(0, 0, cloudZ * 0.2)
    renderer.render(scene, camera)
  }

  // Every visible state runs through jarvisLoopFps(state) at the 60 fps cap with dt-scaled integration.
  // Hidden, off-screen, reduced-motion, and unselected picker surfaces pause at 0 fps via controller.
  const loop = createFrameLoop(
    () => {
      if (!disposed) paint()
    },
    () => jarvisLoopFps(producing ? 'thinking' : state)
  )

  const onHostResize = (): void => {
    if (disposed || contextLost) return
    hostPx = fit()
    camera.aspect = 1
    camera.position.z = jarvisCameraZForHost(hostPx)
    camera.updateProjectionMatrix()
    mat.uniforms.uSizeScale.value = jarvisPointSizeForHost(currentSize, hostPx)
    mat.uniforms.uPixelRatio.value = activeRenderDpr
    coreMat.uniforms.uPixelRatio.value = activeRenderDpr
    coreMat.uniforms.uCoreSize.value = hostPx * 0.92
    electronMat.size = jarvisPointSizeForHost(0.8, hostPx)
    // setSize assigns canvas.width on every call and clears the bitmap. One frame, no loop.
    if (reduced) paint()
  }

  let ro: ResizeObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    // rAF-coalesce: hug setBounds can fire ResizeObserver every frame; never nest fit() work inline.
    let resizeRaf = 0
    ro = new ResizeObserver(() => {
      if (disposed) return
      if (resizeRaf) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0
        onHostResize()
      })
    })
    ro.observe(canvas)
  }

  // Pause while the document or the overlay window is hidden (backgroundThrottling is off, so main signals it).
  const controller = createOrbLoopController(loop, {
    animate: !reduced,
    documentHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    onScreen: () => !contextLost
  })
  const syncMotion = (): void => {
    if (!disposed) controller.sync()
  }
  const onVis = (): void => {
    syncMotion()
  }
  const onContextLost = (event: Event): void => {
    event.preventDefault()
    contextLost = true
    loop.stop()
  }
  const onContextRestored = (): void => {
    if (disposed) return
    contextLost = false
    lastClockAt = null
    pointSprite.needsUpdate = true
    geo.getAttribute('position').needsUpdate = true
    lineGeo.getAttribute('position').needsUpdate = true
    electronGeo.getAttribute('position').needsUpdate = true
    if (opts.onContextRestored) {
      opts.onContextRestored()
      return
    }
    hostPx = fit()
    paint()
    syncMotion()
  }
  canvas.addEventListener?.('webglcontextlost', onContextLost)
  canvas.addEventListener?.('webglcontextrestored', onContextRestored)
  // The renderer pixel ratio is re-fitted when the window moves to a display with another scale.
  const unsubscribeDpr = subscribeDevicePixelRatio(() => onHostResize())
  paint()
  syncMotion()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVis)
  }

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!disposed) onHostResize()
    })
  }

  return {
    setState(next, answering = false) {
      if (!isJarvisOrbState(next)) return
      state = next
      producing = answering
      syncMotion()
    },
    setMotionScale(scale) {
      motionScale = validScale(scale)
    },
    setAnalyser(a) {
      analyser = a
      if (a) freqData = new Uint8Array(a.frequencyBinCount)
    },
    dispose() {
      disposed = true
      controller.dispose()
      loop.stop()
      unsubscribeDpr()
      ro?.disconnect()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis)
      }
      canvas.removeEventListener?.('webglcontextlost', onContextLost)
      canvas.removeEventListener?.('webglcontextrestored', onContextRestored)
      scene.remove(coreOrb, points, lines, electrons)
      coreGeo.dispose()
      coreMat.dispose()
      geo.dispose()
      lineGeo.dispose()
      electronGeo.dispose()
      mat.dispose()
      lineMat.dispose()
      electronMat.dispose()
      pointSprite.dispose()
      renderer.dispose()
    }
  }
}
