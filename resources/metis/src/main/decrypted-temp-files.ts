/**
 * Cleartext copies of encrypted transcripts opened for the user. will-quit unlinks them, but
 * hardExit calls app.exit and skips will-quit, so that path sweeps this same set.
 * The unlink stays in transcripts.ts, which already owns the temp files.
 * A meeting key lets one meeting's copy be deleted without touching another meeting's.
 */
import { takeDecryptedTemps, trackDecryptedTemp as trackMeetingTemp } from './decrypted-temps'

const trackedDecryptedTemps = new Set<string>()

export function trackDecryptedTempPath(path: string, source?: string): void {
  trackedDecryptedTemps.add(path)
  if (source) trackMeetingTemp(source, path)
}

export function trackedDecryptedTempPaths(): readonly string[] {
  return [...new Set([...trackedDecryptedTemps, ...takeDecryptedTemps()])]
}

export function clearTrackedDecryptedTemps(): void {
  trackedDecryptedTemps.clear()
}
