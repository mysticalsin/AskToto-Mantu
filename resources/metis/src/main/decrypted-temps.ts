/**
 * decrypted-temps.ts: the registry of cleartext temp copies made for History's Open of an encrypted meeting.
 *
 * A copy belongs to its source meeting and to the owner who opened it: it goes when the meeting file is removed
 * (delete, retention, Erase my data, Delete everything), when the memory partition in force changes (sign-out,
 * owner switch) and at will-quit. Paths only; nothing here reads a meeting.
 */
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

/** Resolved source meeting path to the temp copies made from it. */
const copies = new Map<string, Set<string>>()

export function trackDecryptedTemp(source: string, tmp: string): void {
  const key = resolve(source)
  const set = copies.get(key) ?? new Set<string>()
  set.add(tmp)
  copies.set(key, set)
}

/** Forgets and returns the copies of one meeting, or of every meeting. */
export function takeDecryptedTemps(source?: string): string[] {
  if (source !== undefined) {
    const key = resolve(source)
    const set = copies.get(key)
    copies.delete(key)
    return set ? [...set] : []
  }
  const all = [...copies.values()].flatMap((set) => [...set])
  copies.clear()
  return all
}

/** Deletes the copies of one meeting, or of every meeting. Best effort: a copy already gone or still held open by
 *  the editor is skipped (the boot sweep in transcripts.ts catches it next launch). */
export async function purgeDecryptedTemps(source?: string): Promise<void> {
  await Promise.all(takeDecryptedTemps(source).map((tmp) => rm(tmp, { force: true }).catch(() => undefined)))
}
