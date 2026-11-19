/**
 * Fail-closed guard for profiles that chose on-device-only processing.
 *
 * The settings schema coerces every on-device flag off on read, so a profile that once chose Local summaries,
 * Routing mode Local, or on-device consolidation parses as an ordinary cloud profile. With a Company AI route
 * configured, that would upload a transcript the user chose to keep on the device. The raw stored layer still
 * holds the choice (settings.json is per profile, so the guard is owner-scoped), and this module reads it before
 * the coercion. Background LLM jobs refuse while it is set; saving those settings off clears it.
 */
import type { Settings } from '@shared/ipc'
import {
  intelligenceNoProviderMessage,
  intelligenceRequiresLocal,
  LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE
} from '@shared/intelligence-pass'
import { readUserRaw } from './store'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** True when the stored (uncoerced) settings ask for on-device-only processing. */
export function storedAskedForOnDevice(raw: Record<string, unknown> | null): boolean {
  // An unreadable profile cannot prove the user did not choose on-device, so it refuses rather than uploads.
  if (raw === null) return true
  const localLlm = isRecord(raw.localLlm) ? raw.localLlm : null
  const useFor = localLlm && isRecord(localLlm.useFor) ? localLlm.useFor : null
  const consolidation = isRecord(raw.brainConsolidation) ? raw.brainConsolidation : null
  return useFor?.summary === true || raw.routingMode === 'local' || consolidation?.preferLocal === true
}

/**
 * True when this profile chose on-device-only processing: no cloud or Operator upload may happen for it.
 * Either the stored layer asks for it, or the settings object the caller holds still carries the flags.
 */
export function onDeviceOnlyRequested(s?: Settings): boolean {
  return (s !== undefined && intelligenceRequiresLocal(s)) || storedAskedForOnDevice(readUserRaw())
}

/** The refusal copy for the Intelligence surfaces; otherwise the ordinary no-provider copy. */
export function noProviderMessage(s: Settings, fallback: string): string {
  return onDeviceOnlyRequested(s) ? LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE : intelligenceNoProviderMessage(s, fallback)
}
