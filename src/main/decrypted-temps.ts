import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

/** Cleartext temps keyed by the meeting they were opened from. */
const temps = new Map<string, Set<string>>()

export function trackDecryptedTemp(source: string, tmp: string): void {
  const key = resolve(source)
  const held = temps.get(key) ?? new Set<string>()
  held.add(resolve(tmp))
  temps.set(key, held)
}

/** Paths still on disk, and the registry is cleared so a later purge cannot delete a new owner's files. */
export function takeDecryptedTemps(): string[] {
  const paths = [...temps.values()].flatMap((held) => [...held])
  temps.clear()
  return paths
}

/** Deletes the temps for one meeting, or every temp when no meeting is named.
 *  A copy already gone, or still held open, is skipped. */
export async function purgeDecryptedTemps(source?: string): Promise<void> {
  const keys = source === undefined ? [...temps.keys()] : [resolve(source)]
  const paths: string[] = []
  for (const key of keys) {
    const held = temps.get(key)
    if (!held) continue
    paths.push(...held)
    temps.delete(key)
  }
  await Promise.all(paths.map((path) => rm(path, { force: true }).catch(() => undefined)))
}
