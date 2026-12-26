import type { JarvisOrbState } from './jarvis-orb-state'

export const JARVIS_INNER_FLOOR_RATIO = 0.24
export const JARVIS_HOME_MIN_RATIO = 0.28

/**
 * Calibrated additive-safe sentient cosmic palette (deep sapphire + electric aurora cyan +
 * Mantu royal violet + soft orchid + diamond starlight) tuned for supersampled GLSL additive blending.
 */
export const JARVIS_COSMIC_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.18, 0.58, 1.0], // electric sapphire (signature Jarvis blue)
  [0.2, 0.88, 1.0], // aurora ice cyan
  [0.58, 0.3, 1.0], // Mantu royal violet
  [0.92, 0.36, 0.98], // luminous orchid magenta
  [0.94, 0.98, 1.0] // diamond starlight glint
]

/** Per-particle normalized shell radii so the cloud drifts organically instead of collapsing to (0,0,0). */
export function buildJarvisHomeRatios(pos: Float32Array, seedRadius: number): Float32Array {
  const n = Math.floor(pos.length / 3)
  const ratios = new Float32Array(n)
  const inv = 1 / Math.max(1, seedRadius)
  for (let i = 0; i < n; i++) {
    const i3 = i * 3
    const r = Math.hypot(pos[i3], pos[i3 + 1], pos[i3 + 2]) * inv
    ratios[i] = Math.min(1, Math.max(JARVIS_HOME_MIN_RATIO, r))
  }
  return ratios
}

/**
 * Assigns deterministic cosmic palette indices, twinkle phases, and 3-tier optical sizes
 * (65% velvety micro-stardust, 28% sentient energy pearls, 7% hero diamond star nodes).
 */
export function buildJarvisParticleColors(
  count: number,
  phase: Float32Array
): { colors: Float32Array; sizes: Float32Array; paletteIndex: Uint8Array; twinklePhase: Float32Array } {
  const colors = new Float32Array(count * 3)
  const sizes = new Float32Array(count)
  const paletteIndex = new Uint8Array(count)
  const twinklePhase = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const bucket = i % 20
    // 40% sapphire, 25% cyan, 20% violet, 10% orchid, 5% diamond starlight
    const pick = bucket < 8 ? 0 : bucket < 13 ? 1 : bucket < 17 ? 2 : bucket < 19 ? 3 : 4
    paletteIndex[i] = pick
    twinklePhase[i] = (phase[i] * 1.73 + i * 0.618) % (Math.PI * 2)
    // 3-tier optical size hierarchy so the sphere reads like deep living stardust, not uniform dots
    const tier = i % 100
    sizes[i] = tier < 65 ? 0.62 + (i % 7) * 0.05 : tier < 93 ? 1.08 + (i % 5) * 0.08 : 1.65 + (i % 3) * 0.14
    const rgb = JARVIS_COSMIC_PALETTE[pick]
    colors[i * 3] = rgb[0] * 0.65
    colors[i * 3 + 1] = rgb[1] * 0.65
    colors[i * 3 + 2] = rgb[2] * 0.65
  }
  return { colors, sizes, paletteIndex, twinklePhase }
}

/** Updates per-vertex RGB colors with 3D front/back hemisphere depth shading and crisp diamond twinkles. */
export function updateJarvisParticleColors(input: {
  pos: Float32Array
  colors: Float32Array
  paletteIndex: Uint8Array
  twinklePhase: Float32Array
  count: number
  t: number
  currentRadius: number
  spinY: number
  state: JarvisOrbState
}): void {
  const { pos, colors, paletteIndex, twinklePhase, count, t, currentRadius, spinY, state } = input
  const invR = 1 / Math.max(1, currentRadius)
  const cosY = Math.cos(spinY)
  const sinY = Math.sin(spinY)
  const stateBoost = state === 'thinking' ? 1.18 : state === 'speaking' ? 1.12 : state === 'listening' ? 1.07 : 1.0
  // Subtle sentient breathing wave sweeping across the sphere
  const breath = 0.92 + 0.08 * Math.sin(t * 1.85)

  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    const zRot = -pos[i3] * sinY + pos[i3 + 2] * cosY
    const depth01 = Math.min(1, Math.max(0, zRot * invR * 0.5 + 0.5))
    const depthShade = (0.28 + 0.62 * depth01) * stateBoost * breath

    // ~7% of stars catch a crisp sentient diamond shimmer at any moment
    const wave = 0.5 + 0.5 * Math.sin(t * (2.4 + (i % 7) * 0.42) + twinklePhase[i])
    const glint = wave > 0.92 ? ((wave - 0.92) / 0.08) * 0.62 : 0
    const rgb = JARVIS_COSMIC_PALETTE[paletteIndex[i]]

    colors[i3] = Math.min(1, rgb[0] * depthShade + glint * 0.55)
    colors[i3 + 1] = Math.min(1, rgb[1] * depthShade + glint * 0.66)
    colors[i3 + 2] = Math.min(1, rgb[2] * depthShade + glint * 0.78)
  }
}

/** Advances particle positions by one dt-scaled step while preventing long-uptime singularity collapse. */
export function stepJarvisParticles(input: {
  pos: Float32Array
  vel: Float32Array
  phase: Float32Array
  homeRatios: Float32Array
  count: number
  t: number
  step: number
  velDamp: number
  currentRadius: number
  currentSpeed: number
  state: JarvisOrbState
  bass: number
  mid: number
}): void {
  const { pos, vel, phase, homeRatios, count, t, step, velDamp, currentRadius, currentSpeed, state, bass, mid } = input
  const speedStep = currentSpeed * step
  const innerFloor = currentRadius * JARVIS_INNER_FLOOR_RATIO
  const maxRadius = currentRadius * 1.16
  const swirl = (state === 'thinking' ? 0.00068 : state === 'listening' ? 0.00046 : 0.0003) * step
  const breathScale = 1 + 0.035 * Math.sin(t * 1.6)

  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    let x = pos[i3]
    let y = pos[i3 + 1]
    let z = pos[i3 + 2]
    const px = phase[i]
    const targetR = currentRadius * homeRatios[i] * breathScale

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      const ph = (i * 2.399963) % Math.PI || 0.5
      x = targetR * Math.sin(ph) * Math.cos(px)
      y = targetR * Math.sin(ph) * Math.sin(px)
      z = targetR * Math.cos(ph)
      vel[i3] = 0
      vel[i3 + 1] = 0
      vel[i3 + 2] = 0
    }

    // Organic 3D sentient currents + tilted orbital stream swirl (every 4th particle follows a cross-axis stream)
    const cross = i % 4 === 0
    const sx = cross ? -y * swirl * 0.032 : -z * swirl * 0.034
    const sy = cross ? x * swirl * 0.032 : Math.sin(t * 0.7 + px) * 0.00035 * speedStep
    const sz = cross ? Math.cos(t * 0.65 + px) * 0.00035 * speedStep : x * swirl * 0.034

    vel[i3] += Math.sin(t * 0.055 + px) * 0.001 * speedStep + sx
    vel[i3 + 1] += Math.cos(t * 0.065 + px * 1.3) * 0.001 * speedStep + sy
    vel[i3 + 2] += Math.sin(t * 0.06 + px * 0.7) * 0.001 * speedStep + sz
    vel[i3] += Math.sin(t * 0.022 + px * 2.1 + y * 0.1) * 0.0008 * speedStep
    vel[i3 + 1] += Math.cos(t * 0.027 + px * 1.7 + z * 0.1) * 0.0008 * speedStep
    vel[i3 + 2] += Math.sin(t * 0.024 + px * 0.9 + x * 0.1) * 0.0008 * speedStep

    const dist = Math.sqrt(x * x + y * y + z * z) || 0.01
    const nx = x / dist
    const ny = y / dist
    const nz = z / dist
    const springPull = (dist - targetR) * 0.0022 * step
    const outerPull = Math.max(0, dist - currentRadius) * 0.004 * step
    const corePush = Math.max(0, innerFloor - dist) * 0.014 * step
    const radialAccel = springPull + outerPull - corePush
    vel[i3] -= nx * radialAccel
    vel[i3 + 1] -= ny * radialAccel
    vel[i3 + 2] -= nz * radialAccel

    if (bass > 0.05) {
      const bassPush = bass * 0.02 * step
      vel[i3] += nx * bassPush
      vel[i3 + 1] += ny * bassPush
      vel[i3 + 2] += nz * bassPush
    }
    if (state === 'speaking' && mid > 0.1) {
      const pulse = Math.sin(t * 8 + px) * mid * 0.012 * step
      vel[i3] += nx * pulse
      vel[i3 + 1] += ny * pulse
    }

    vel[i3] *= velDamp
    vel[i3 + 1] *= velDamp
    vel[i3 + 2] *= velDamp
    x += vel[i3] * step
    y += vel[i3 + 1] * step
    z += vel[i3 + 2] * step

    const nextDist = Math.sqrt(x * x + y * y + z * z)
    if (nextDist > maxRadius) {
      const clamp = maxRadius / nextDist
      x *= clamp
      y *= clamp
      z *= clamp
    }
    pos[i3] = x
    pos[i3 + 1] = y
    pos[i3 + 2] = z
  }
}
