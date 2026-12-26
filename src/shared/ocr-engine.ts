/**
 * Which on-device OCR engine a platform uses. Rust is selected only for a target we build.
 * The system engine stays the fallback, and diagnostics name that choice without image text.
 */
export const OCR_RUST_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64'] as const

export type OcrRustTarget = (typeof OCR_RUST_TARGETS)[number]
export type OcrActiveEngine = 'rust' | 'system' | 'unset'
export type OcrEngineReason =
  | 'prebuilt'
  | 'load'
  | 'gate'
  | 'unloaded'
  | 'unsupported'
  | 'empty'
  | 'invalid'
  | 'fallback'

export interface OcrAddonProbe {
  /** Byte length of the addon, or null when the file is absent. */
  bytes: number | null
  symlink: boolean
  /** True only when those bytes are a built addon for this target. */
  built: boolean
}

export interface OcrEngineSelection {
  target: string
  addon: string
  engine: 'rust' | 'system'
  reason: 'prebuilt' | 'load' | 'unsupported' | 'empty' | 'invalid'
}

export interface OcrEngineDiagnostic {
  target: string
  addon: string
  supported: boolean
  active: OcrActiveEngine
  reason: OcrEngineReason
}

const SYSTEM_REASONS = new Set<OcrEngineReason>(['load', 'gate', 'empty', 'invalid', 'fallback'])

/** A stored diagnostic reason. Rust is always `prebuilt`. Any other text becomes `load`. */
export function storeOcrEngineReason(engine: 'rust' | 'system', reason: unknown): OcrEngineReason {
  if (engine === 'rust') return 'prebuilt'
  return typeof reason === 'string' && SYSTEM_REASONS.has(reason as OcrEngineReason)
    ? (reason as OcrEngineReason)
    : 'load'
}

export function ocrTargetId(platform: string, arch: string): string {
  return `${platform}-${arch}`
}

export function ocrAddonFileName(platform: string, arch: string): string {
  return `ocr-core.${ocrTargetId(platform, arch)}.node`
}

export function ocrRustTargetSupported(platform: string, arch: string): boolean {
  return (OCR_RUST_TARGETS as readonly string[]).includes(ocrTargetId(platform, arch))
}

/** Rust only when this target is one we build and the addon is a real non-empty file. */
export function selectOcrEngine(platform: string, arch: string, probe: OcrAddonProbe): OcrEngineSelection {
  const target = ocrTargetId(platform, arch)
  const addon = ocrAddonFileName(platform, arch)
  if (!ocrRustTargetSupported(platform, arch)) {
    return { target, addon, engine: 'system', reason: 'unsupported' }
  }
  if (probe.symlink) return { target, addon, engine: 'system', reason: 'invalid' }
  if (probe.bytes === null) return { target, addon, engine: 'system', reason: 'load' }
  if (!Number.isFinite(probe.bytes) || probe.bytes <= 0) {
    return { target, addon, engine: 'system', reason: 'empty' }
  }
  if (!probe.built) return { target, addon, engine: 'system', reason: 'invalid' }
  return { target, addon, engine: 'rust', reason: 'prebuilt' }
}

/** Content-free diagnostic. A reason that is not an engine code becomes the visible fallback. */
export function describeOcrEngine(input: {
  platform: string
  arch: string
  active: string | null | undefined
  reason: string | null | undefined
}): OcrEngineDiagnostic {
  const target = ocrTargetId(input.platform, input.arch)
  const addon = ocrAddonFileName(input.platform, input.arch)
  const supported = ocrRustTargetSupported(input.platform, input.arch)
  const active: OcrActiveEngine = input.active === 'rust' || input.active === 'system' ? input.active : 'unset'
  if (active === 'rust') return { target, addon, supported, active, reason: 'prebuilt' }
  if (active === 'unset') {
    return { target, addon, supported, active, reason: supported ? 'unloaded' : 'unsupported' }
  }
  return { target, addon, supported, active, reason: storeOcrEngineReason('system', input.reason) }
}

export function ocrEngineLabel(report: OcrEngineDiagnostic): string {
  if (report.active === 'system') return `On-device OCR (system fallback, ${report.target})`
  if (report.active === 'rust') return `On-device OCR (${report.target})`
  if (report.supported) return `On-device OCR (${report.target}, not read yet)`
  return 'On-device OCR'
}
