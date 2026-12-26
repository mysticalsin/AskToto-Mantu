import { resolveOcrAvailability, type OcrAvailability } from '../../../shared/ocr-availability'
import type { ScreenText } from './screen-layout'

export interface ScreenOcr {
  availability(): OcrAvailability
  /** Undefined when this platform has no OCR engine; consumers treat that as "no OCR", never as empty text. */
  read: ((imageB64: string) => Promise<string | null>) | undefined
  /** The same read as positioned lines (for picture regions and layout); undefined exactly when `read` is. */
  readLines: ((imageB64: string) => Promise<ScreenText | null>) | undefined
}

/**
 * Selects the OCR reader for the platform: the mac-helper spawn (`extract`, Apple Vision) on macOS, the Windows OCR
 * helper (`windowsRead`, see win-ocr.ts) on Windows, nothing elsewhere. It only selects; it never wraps or replaces
 * a reader. `read` is fixed at construction; `availability()` re-reads the platform's helper each call.
 */
export function createScreenOcr(deps: {
  platform: NodeJS.Platform
  helperPresent: () => boolean
  extract: (imageB64: string) => Promise<string | null>
  extractLines?: (imageB64: string) => Promise<ScreenText | null>
  windowsHelperPresent?: () => boolean
  windowsRead?: (imageB64: string) => Promise<string | null>
  windowsReadLines?: (imageB64: string) => Promise<ScreenText | null>
}): ScreenOcr {
  const windows = deps.platform === 'win32'
  const mac = deps.platform === 'darwin'
  const present = windows ? (deps.windowsHelperPresent ?? (() => false)) : deps.helperPresent
  const read = mac ? deps.extract : windows ? deps.windowsRead : undefined
  return {
    availability: () => resolveOcrAvailability(deps.platform, present()),
    read,
    readLines: read ? (mac ? deps.extractLines : deps.windowsReadLines) : undefined
  }
}
