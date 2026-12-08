/**
 * Optical centroid centering for icons and status marks placed inside circular discs (V6).
 * Asymmetric glyphs (such as right-pointing triangles or chevrons) look visually off-center when placed at
 * their geometric bounding-box center; computing the visual ink centroid corrects the optical shift.
 */

export interface OpticalOffset {
  readonly dx: number
  readonly dy: number
}

export interface InkSample {
  readonly x: number
  readonly y: number
  readonly weight?: number
}

export type OpticalMarkKind = 'play' | 'chevron-right' | 'mic' | 'stop' | 'dot' | 'spark'

const round2 = (v: number): number => Math.round(v * 100) / 100
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

/**
 * Compute the translation `(dx, dy)` needed to move the weighted ink centroid of `samples`
 * onto the geometric center of `bounds`. Clamped to +/-20% of the disc dimension.
 */
export function computeInkCentroid(
  samples: readonly InkSample[],
  bounds: { readonly width: number; readonly height: number }
): OpticalOffset {
  if (samples.length === 0 || bounds.width <= 0 || bounds.height <= 0) return { dx: 0, dy: 0 }
  let sumW = 0
  let sumX = 0
  let sumY = 0
  for (const s of samples) {
    const w = s.weight ?? 1
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue
    sumW += w
    sumX += s.x * w
    sumY += s.y * w
  }
  if (sumW <= 0) return { dx: 0, dy: 0 }
  const cx = sumX / sumW
  const cy = sumY / sumW
  const maxX = bounds.width * 0.2
  const maxY = bounds.height * 0.2
  return {
    dx: round2(clamp(bounds.width / 2 - cx, -maxX, maxX)),
    dy: round2(clamp(bounds.height / 2 - cy, -maxY, maxY))
  }
}

/**
 * Compute optical centroid offset from a rasterized alpha/ink grid (`width * height`, values in 0..1 or 0..255).
 */
export function computeAlphaGridCentroid(
  alpha: ArrayLike<number>,
  width: number,
  height: number
): OpticalOffset {
  if (width <= 0 || height <= 0 || alpha.length < width * height) return { dx: 0, dy: 0 }
  let sumW = 0
  let sumX = 0
  let sumY = 0
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const w = alpha[row + x] as number
      if (!Number.isFinite(w) || w <= 0) continue
      sumW += w
      sumX += (x + 0.5) * w
      sumY += (y + 0.5) * w
    }
  }
  if (sumW <= 0) return { dx: 0, dy: 0 }
  const maxX = width * 0.2
  const maxY = height * 0.2
  return {
    dx: round2(clamp(width / 2 - sumX / sumW, -maxX, maxX)),
    dy: round2(clamp(height / 2 - sumY / sumW, -maxY, maxY))
  }
}

/**
 * Calibrated optical centroid correction for common marks inside a circular disc of diameter `discPx`.
 * Derived from each mark's ink center of mass relative to its bounding box.
 */
export function opticalCenterForMark(mark: OpticalMarkKind, discPx: number): OpticalOffset {
  const size = Number.isFinite(discPx) && discPx > 0 ? discPx : 0
  if (size === 0) return { dx: 0, dy: 0 }
  switch (mark) {
    case 'play':
      // Equilateral right-pointing triangle has centroid at x = 1/3 width (left of center), so shift right.
      return { dx: round2(size * 0.06), dy: 0 }
    case 'chevron-right':
      return { dx: round2(size * 0.04), dy: 0 }
    case 'mic':
      // Microphone silhouette is slightly top-heavy due to the capsule head.
      return { dx: 0, dy: round2(size * 0.025) }
    case 'spark':
      return { dx: 0, dy: round2(-size * 0.015) }
    case 'stop':
    case 'dot':
    default:
      return { dx: 0, dy: 0 }
  }
}
