/**
 * Which account the items saved before accounts were recorded belong to. The record travels with the meetings folder,
 * so a reinstall or a second computer that shares the folder gives them to the same account, not to whoever signs in
 * there first. One empty file per account tag, so two computers that sync the folder never overwrite each other.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordExistingItemsAccount } from './item-owner'

const RECORD_DIR = '.metis-first-account'

/** How this install sees the account: it already holds the existing data, is about to take it, or neither. */
export type ExistingDataRole = 'holds' | 'adopting' | 'other'

/** True when the items without a mark are this account's too. Never rejects. */
export async function openFirstAccountRecord(
  folder: string,
  tag: string | null,
  role: ExistingDataRole
): Promise<boolean> {
  if (!tag) return true
  const dir = join(folder, RECORD_DIR)
  const names = await readdir(dir).catch((): string[] => [])
  const recorded = names.includes(tag)
  const theirs = recorded || role === 'holds' || (role === 'adopting' && names.length === 0)
  if (theirs && !recorded) {
    // Not recursive: a meetings folder that does not exist yet is not created from here.
    await mkdir(dir).catch(() => undefined)
    await writeFile(join(dir, tag), '').catch(() => undefined)
  }
  recordExistingItemsAccount(theirs ? tag : null)
  return theirs
}
