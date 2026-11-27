/**
 * ocr-availability.ts — the typed, honest answer to "can this install read screen text on-device?" (G89).
 *
 * macOS reads text with the Vision framework through the bundled metis-mac-helper. Windows reads it with the OCR
 * engine built into Windows 10 and 11, through the bundled metis-win-ocr.ps1 helper (no model ships). Anything else
 * is `unavailable`, with a reason the UI and diagnostics can show. Pure function of the platform and whether the
 * platform's helper is present; carries no content.
 */
export type OcrUnavailableReason = 'platform-unsupported' | 'helper-missing'

export type OcrEngineName = 'vision' | 'windows'

export type OcrAvailability =
  | { state: 'available'; engine: OcrEngineName }
  | { state: 'unavailable'; reason: OcrUnavailableReason }

export function resolveOcrAvailability(platform: NodeJS.Platform, helperPresent: boolean): OcrAvailability {
  const engine: OcrEngineName | null = platform === 'darwin' ? 'vision' : platform === 'win32' ? 'windows' : null
  if (!engine) return { state: 'unavailable', reason: 'platform-unsupported' }
  return helperPresent ? { state: 'available', engine } : { state: 'unavailable', reason: 'helper-missing' }
}

/** What the ask box says when this computer has no on-device screen reader. */
export const SCREEN_READER_ABSENT = 'The screen reader is not on this computer.'

export function ocrUnavailableCopy(reason: OcrUnavailableReason): string {
  return reason === 'platform-unsupported'
    ? "On-device text reading (OCR) isn't available on this system."
    : "On-device text reading (OCR) isn't installed in this copy of Métis."
}
