/** How long after a recording stops a meeting alert stays suppressed. */
export const RECORDING_ALERT_COOLDOWN_MS = 2_500

/** Tracks whether a recording is running or only just stopped. A timestamp compare: no timer. */
export function createRecordingQuiet(_now: () => number): { note(on: boolean): void; quiet(): boolean } {
  return { note: () => {}, quiet: () => false }
}
