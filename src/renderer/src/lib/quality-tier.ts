import {
  isLowDeviceTier,
  noteSoftwareRendering,
  readBridgedDeviceTier,
  type DeviceTier
} from '@shared/perf-onboarding-compositor'
import { isSoftwareRendering } from './software-rendering-probe'

/**
 * Hardware-adaptive visual quality tier for renderer surfaces.
 *
 * - `low`: 2-core or <= 4 GB laptops (including budget Windows PCs) drop expensive blur radii,
 *   cap canvas DPR, and stay silky without starving integrated GPUs or RAM.
 * - `balanced`: standard 8 GB / 4-7 core laptops keep the baseline frosted glass and 60-120 Hz cadence.
 * - `luxury`: 8+ core high-memory or Retina/4K workstations unlock subpixel specular rim lighting,
 *   deeper glass refraction (185% saturate), 4K optical typography, and up to 3x high-DPI orb canvases.
 */
export type VisualQualityTier = 'low' | 'balanced' | 'luxury'

export interface QualityTierInput {
  hardwareConcurrency?: number
  deviceMemory?: number
  devicePixelRatio?: number
  /** Main's device tier (FR-002). Defaults to `window.metisPerf.deviceTier`; low-end and ultra-low-end are `low`. */
  deviceTier?: DeviceTier
}

export function resolveVisualQualityTier(input?: QualityTierInput): VisualQualityTier {
  if (isLowDeviceTier(input?.deviceTier ?? readBridgedDeviceTier())) return 'low'
  const nav =
    input ??
    (typeof navigator !== 'undefined'
      ? {
          hardwareConcurrency: navigator.hardwareConcurrency,
          deviceMemory: (navigator as { deviceMemory?: number }).deviceMemory,
          devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1
        }
      : {})
  const cores =
    typeof nav.hardwareConcurrency === 'number' &&
    Number.isFinite(nav.hardwareConcurrency) &&
    nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : 4
  const mem =
    typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0
      ? nav.deviceMemory
      : 8
  const dpr =
    typeof nav.devicePixelRatio === 'number' && Number.isFinite(nav.devicePixelRatio) && nav.devicePixelRatio > 0
      ? nav.devicePixelRatio
      : 1

  if (cores <= 2 || mem <= 4) return 'low'
  if (cores >= 8 && (mem >= 8 || dpr >= 2)) return 'luxury'
  return 'balanced'
}

/** Recommended DPR cap for animated orb canvases per hardware tier. */
export function orbCanvasDpr(tier: VisualQualityTier = resolveVisualQualityTier(), rawDpr?: number): number {
  const dpr =
    typeof rawDpr === 'number' && Number.isFinite(rawDpr) && rawDpr > 0
      ? rawDpr
      : typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1
  if (tier === 'low') return Math.min(dpr, 1.25)
  if (tier === 'luxury') return Math.min(dpr, 3)
  return Math.min(dpr, 2)
}

/** Stamps `data-quality-tier` on `document.documentElement` once at renderer startup. */
export function installQualityTier(
  doc?: Document,
  softwareRendering: () => boolean = isSoftwareRendering
): VisualQualityTier {
  noteSoftwareRendering(softwareRendering())
  const tier = resolveVisualQualityTier()
  const root = (doc ?? (typeof document !== 'undefined' ? document : undefined))?.documentElement
  if (root) root.dataset.qualityTier = tier
  return tier
}
