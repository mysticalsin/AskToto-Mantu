/**
 * Cleartext copies of encrypted transcripts opened for the user. will-quit unlinks them, but
 * hardExit calls app.exit and skips will-quit, so that path sweeps this same set.
 * The unlink stays in transcripts.ts, which already owns the temp files.
 */
const trackedDecryptedTemps = new Set<string>()

export function trackDecryptedTempPath(path: string): void {
  trackedDecryptedTemps.add(path)
}

export function trackedDecryptedTempPaths(): readonly string[] {
  return [...trackedDecryptedTemps]
}

export function clearTrackedDecryptedTemps(): void {
  trackedDecryptedTemps.clear()
}
