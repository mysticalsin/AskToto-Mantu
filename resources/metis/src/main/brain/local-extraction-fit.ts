export const EXTRACTION_REMINDER = '\n\nREMINDER: your ENTIRE reply must be one valid JSON object. No fences, no prose.'
/** Below this a window holds a few lines at most: not a meaningful extraction. */
export const MIN_LOCAL_WINDOW_CHARS = 1000
/** Bounds the unattended model calls one meeting may cost on a small slot (the CPU profile's 4,096 tokens
 *  gives roughly 1,000-character windows); a longer meeting is recorded exhausted instead. */
const MAX_LOCAL_WINDOWS = 12

/** A meeting whose extraction cannot fit the local model's context on this machine. Permanent for the
 *  current bytes and profile: finishJob records it exhausted, and only an explicit Retry resends it. */
export class ExtractionDoesNotFitError extends Error {
  constructor() {
    super(
      "This meeting does not fit the on-device model's context on this Mac, so it was not indexed. " +
        'Select Retry after closing other apps, or index it with a cloud provider.'
    )
    this.name = 'ExtractionDoesNotFitError'
  }
}

/** Throws ExtractionDoesNotFitError unless every window fits `size` and the meeting stays within the
 *  window budget. splitIntoWindows keeps a line whole, so a single line longer than the slot still overflows. */
export function assertLocalWindowsFit(size: number, windows: readonly string[]): void {
  if (size < MIN_LOCAL_WINDOW_CHARS || windows.length > MAX_LOCAL_WINDOWS || windows.some((w) => w.length > size)) {
    throw new ExtractionDoesNotFitError()
  }
}

export function isContextOverflow(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /exceeds the available context size/i.test(message)
}
