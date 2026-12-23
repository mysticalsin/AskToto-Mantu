/** What the notes graph reads and where it is kept, for the open account. Kept out of graphify.ts. */
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { wikiDir } from './brain/wiki-files'
import { storageAt } from './infra/storage/meetings-storage'
import { localMark, visibleMarks } from './memory-partition/item-owner'
import { resolveMeetingsFolder } from './transcripts'

/** One graph per account: what one builds is never opened or searched by another. */
export const graphDirName = (): string => `graph${localMark()}`

/** Task MI-5 — the directory graphify should scan: the plaintext `wiki/` mirror when transcripts are
 *  encrypted AND the user has explicitly consented to publish it (`publishBrainPages`), otherwise the
 *  meetings folder directly (unchanged pre-MI-5 behavior). Pure, same testability rationale as
 *  graphifyRefusalReason. */
export function graphifySourceDir(s: Settings): string {
  // The plaintext wiki/ mirror when publishing is on: readable under encryption and without confidential
  // meetings. Else the raw folder, which confidentialGraphRefusal() blocks if any meeting is confidential. (QA #10)
  return s.publishBrainPages ? wikiDir(s) : resolveMeetingsFolder(s)
}

/** The meetings folder is shared by the accounts of this computer; a wiki is already one account's. */
export async function graphMarkArgs(s: Settings): Promise<string[]> {
  if (s.publishBrainPages) return []
  const listing = await storageAt(resolveMeetingsFolder(s)).list('')
  return [`--marks=${visibleMarks(listing.status === 'ok' ? listing.names : []).join(',')}`]
}
