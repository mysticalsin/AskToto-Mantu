/**
 * The meetings-folder writes the storage gateway has no surface for: removing a file, and rewriting
 * index.md. Kept here so recall.ts reaches the meetings folder only through the gateway and these helpers.
 *
 * Invariant: `name` is a basename the caller already checked (safeMeetingBasename, or a name from the
 * gateway's own listing); these helpers never build a path from anything else.
 */
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { purgeDecryptedTemps } from './decrypted-temps'
import { removeAskOriginal } from './features/history-merge/ask-original'
import { forgetCachedMeeting } from './history-cache'
import { inIndexTurn } from './infra/storage/meetings-folder'
import { storageAt } from './infra/storage/meetings-storage'
import { isOpenAccountName } from './memory-partition/item-owner'

/** Removes one file from the meetings folder and any cleartext temp opened from it. A saved chat's sealed original
 *  goes first; when that fails the file stays and this rejects. */
export async function removeMeetingFile(folder: string, name: string): Promise<void> {
  if (!(await removeAskOriginal(name))) throw new Error('The saved chat could not be removed.')
  const path = join(folder, name)
  await unlink(path)
  forgetCachedMeeting(path)
  await purgeDecryptedTemps(path).catch(() => undefined)
}

/** Rewrites index.md with `edit`'s result when that changes it. A missing or unreadable index is left
 *  alone; a failed write rejects. */
export function editMeetingIndex(folder: string, edit: (raw: string) => string): Promise<void> {
  return inIndexTurn(folder, async () => {
    const read = await storageAt(folder).read('index.md')
    if (read.status !== 'ok') return
    const raw = read.bytes.toString('utf8')
    const edited = edit(raw)
    if (edited !== raw) await writeFile(join(folder, 'index.md'), edited, 'utf8')
  })
}

/** index.md goes with a wipe only when no meeting is left: rows of another account's meetings stay with them. */
export async function removeMeetingIndex(folder: string): Promise<void> {
  const listing = await storageAt(folder).list('')
  if (listing.status !== 'ok') return
  const theirs = (name: string): boolean =>
    name.endsWith('.md') && name !== 'index.md' && name !== 'README.md' && !isOpenAccountName(name)
  if (listing.names.some(theirs)) return
  await removeMeetingFile(folder, 'index.md')
}
