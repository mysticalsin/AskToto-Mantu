/**
 * Permission failures must never degrade a requested visual ask into a text-only ask. Keep the
 * classifier shared so the main process and renderer agree on both macOS and Windows recovery copy.
 */
export function isScreenCapturePermissionError(message: string): boolean {
  return /screen recording permission|screen[- ]capture permissions?|screen recording.*(?:denied|off|not granted)|screen[- ]capture.*(?:denied|not granted)|granted screen recording just now|quit and reopen m[eé]tis/i.test(message)
}

/** M2-0429: the manual fallback when Repair cannot reset the Screen Recording entry itself (an entry in the
 *  system database needs an administrator). One string, shown by main's repair result and by the renderer. */
export const SCREEN_REPAIR_MANUAL_GUIDANCE =
  'Métis could not reset its Screen Recording entry by itself. In System Settings → Privacy & Security → Screen & System Audio Recording, select Métis and remove it with “–”, then add /Applications/Metis.app back with “+” and switch it on.'

/**
 * The "already granted, but this process never saw it" case: macOS only applies a fresh Screen Recording
 * grant to the NEXT launch, so a same-session retry keeps failing with an empty source list even though
 * System Settings shows it as on. Distinct from a genuine off/denied permission (isScreenCapturePermissionError
 * covers both) because the fix here is a relaunch, not another trip to System Settings.
 */
export function needsAppRelaunchForScreenCapture(message: string): boolean {
  return /granted screen recording just now|quit and reopen m[eé]tis/i.test(message)
}

/** How long one Capture click may wait on the OS (a pending Screen Recording prompt never answers on its own). */
export const CAPTURE_TIMEOUT_MS = 20_000

/** One sentence, matched by isScreenCapturePermissionError, so the renderer shows it verbatim and stops. */
export const CAPTURE_TIMEOUT_MESSAGE =
  'Métis could not reach your screen in time, so check that Screen Recording is on for Métis in System Settings, then quit and reopen Métis.'

/** Bound a capture so a click always ends in a shot or a visible error, never a spinner that never resolves. */
export function withCaptureTimeout<T>(capture: Promise<T>, ms: number = CAPTURE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(CAPTURE_TIMEOUT_MESSAGE)), ms)
    capture.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
