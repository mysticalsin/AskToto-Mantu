/**
 * Cleartext copies of encrypted transcripts opened for the user. will-quit unlinks them, but
 * hardExit calls app.exit and skips will-quit, so that path sweeps this same set.
 * That unlink stays in transcripts.ts, which makes the copies; what a killed session left is swept here at start.
 * A meeting key lets one meeting's copy be deleted without touching another meeting's.
 */
import { lstat, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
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

/**
 * Removes the `asktoto-<hex>-*.md` copies of a session that was killed before will-quit could. A PC's temp folder can
 * hold thousands of files, so the app does not wait for the list. It can come after this session has opened a copy of
 * its own: only older ones go, and those from ahead of a clock that was set back. Best effort: a file may be gone or
 * still open.
 */
export async function sweepStaleTempFiles(): Promise<void> {
  const tmp = app.getPath('temp')
  for (const name of await readdir(tmp).catch(() => [])) {
    if (!/^asktoto-[0-9a-f]+-.*\.md$/.test(name)) continue
    const written = await lstat(join(tmp, name)).then(
      (stats) => stats.mtimeMs,
      () => null
    )
    if (written === null || (written >= performance.timeOrigin && written < Date.now() + 60_000)) continue
    await unlink(join(tmp, name)).catch(() => undefined)
  }
}
