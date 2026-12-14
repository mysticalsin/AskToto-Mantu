import type { JarvisOrbState } from './jarvis-orb-state'

export const JARVIS_INNER_FLOOR_RATIO = 0.24
export const JARVIS_HOME_MIN_RATIO = 0.28

/**
 * Calibrated additive-safe cosmic palette (electric sapphire + aurora cyan + Mantu royal violet
 * + soft orchid + rare diamond starlight) so 800 additive points shimmer like jewels without
 * blowing out the sphere center into a solid white smudge.
 */
export const JARVIS_COSMIC_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.2, 0.62, 1.0], // electric sapphire (signature Jarvis blue)
  [0.26, 0.9, 1.0], // aurora ice cyan
  [0.64, 0.32, 1.0], // Mantu royal violet
  [0.94, 0.38, 0.98], // luminous orchid magenta
  [0.95, 0.98, 1.0] // crisp diamond starlight glint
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

/** Assigns deterministic cosmic palette indices and twinkle phases for every particle. */
export function buildJarvisParticleColors(
  count: number,
  phase: Float32Array
): { colors: Float32Array; paletteIndex: Uint8Array; twinklePhase: Float32Array } {
  const colors = new Float32Array(count * 3)
  const paletteIndex = new Uint8Array(count)
  const twinklePhase = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const bucket = i % 20
    // 40% sapphire, 25% cyan, 20% violet, 10% orchid, 5% diamond starlight
    const pick = bucket < 8 ? 0 : bucket < 13 ? 1 : bucket < 17 ? 2 : bucket < 19 ? 3 : 4
    paletteIndex[i] = pick
    twinklePhase[i] = (phase[i] * 1.73 + i * 0.618) % (Math.PI * 2)
    const rgb = JARVIS_COSMIC_PALETTE[pick]
    colors[i * 3] = rgb[0] * 0.72
    colors[i * 3 + 1] = rgb[1] * 0.72
    colors[i * 3 + 2] = rgb[2] * 0.72
  }
  return { colors, paletteIndex, twinklePhase }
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
  const stateBoost = state === 'thinking' ? 1.16 : state === 'speaking' ? 1.1 : state === 'listening' ? 1.06 : 1.0

  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    // Approximate camera-facing depth after orbital spinY so front stars pop and back stars recede into 3D space.
    const zRot = -pos[i3] * sinY + pos[i3 + 2] * cosY
    const depth01 = Math.min(1, Math.max(0, zRot * invR * 0.5 + 0.5))
    const depthShade = (0.34 + 0.56 * depth01) * stateBoost

    // ~8% of stars catch a crisp brief diamond glint at any moment.
    const wave = 0.5 + 0.5 * Math.sin(t * (2.6 + (i % 7) * 0.45) + twinklePhase[i])
    const glint = wave > 0.91 ? ((wave - 0.91) / 0.09) * 0.55 : 0
    const rgb = JARVIS_COSMIC_PALETTE[paletteIndex[i]]

    colors[i3] = Math.min(1, rgb[0] * depthShade + glint * 0.52)
    colors[i3 + 1] = Math.min(1, rgb[1] * depthShade + glint * 0.6)
    colors[i3 + 2] = Math.min(1, rgb[2] * depthShade + glint * 0.68)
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
  const maxRadius = currentRadius * 1.18
  const swirl = (state === 'thinking' ? 0.00055 : state === 'listening' ? 0.00038 : 0.00024) * step

  for (let i = 0; i < count; i++) {
    const i3 = i * 3
    let x = pos[i3]
    let y = pos[i3 + 1]
    let z = pos[i3 + 2]
    const px = phase[i]
    const targetR = currentRadius * homeRatios[i]

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      const ph = (i * 2.399963) % Math.PI || 0.5
      x = targetR * Math.sin(ph) * Math.cos(px)
      y = targetR * Math.sin(ph) * Math.sin(px)
      z = targetR * Math.cos(ph)
      vel[i3] = 0
      vel[i3 + 1] = 0
      vel[i3 + 2] = 0
    }

    // Gentle 3D harmonic drift + subtle tangential equatorial galaxy swirl (zero radial collapse)
    vel[i3] += Math.sin(t * 0.05 + px) * 0.001 * speedStep - z * swirl * 0.03
    vel[i3 + 1] += Math.cos(t * 0.06 + px * 1.3) * 0.001 * speedStep
    vel[i3 + 2] += Math.sin(t * 0.055 + px * 0.7) * 0.001 * speedStep + x * swirl * 0.03
    vel[i3] += Math.sin(t * 0.02 + px * 2.1 + y * 0.1) * 0.0008 * speedStep
    vel[i3 + 1] += Math.cos(t * 0.025 + px * 1.7 + z * 0.1) * 0.0008 * speedStep
    vel[i3 + 2] += Math.sin(t * 0.022 + px * 0.9 + x * 0.1) * 0.0008 * speedStep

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
