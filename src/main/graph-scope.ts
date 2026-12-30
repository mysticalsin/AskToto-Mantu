/** What the notes graph reads and where it is kept, for the open account. Kept out of graphify.ts. */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { wikiDir } from './brain/wiki-files'
import { storageAt } from './infra/storage/meetings-storage'
import { localMark, visibleMarks } from './memory-partition/item-owner'
import { resolveMeetingsFolder } from './transcripts'

/** One graph per account: what one builds is never opened or searched by another. */
export const graphDirName = (): string => `graph${localMark()}`

/** Task MI-5: the directory graphify should scan: the plaintext `wiki/` mirror when transcripts are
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

/**
 * graphify's cache names every note it read. Earlier versions let it lie in the folder with the notes, where no
 * removal looks. A graphify folder with anything else in it is the person's own.
 */
export async function removeStrayGraphCache(s: Settings): Promise<void> {
  for (const folder of [wikiDir(s), resolveMeetingsFolder(s)]) {
    const found = await storageAt(folder).list('graphify-out')
    if (found.status !== 'ok' || found.names.filter((name) => name !== '.DS_Store').join() !== 'cache') continue
    await rm(join(folder, 'graphify-out'), { recursive: true, force: true })
  }
}

/** What Show connections says with no graph. A company lock is not the person's to undo, so it asks for nothing. */
export function noGraphReason(refusal: string | null, lockedKeys: () => readonly string[]): string {
  if (!refusal) return 'No graph yet — build it first.'
  if (!lockedKeys().includes('publishBrainPages')) return refusal
  return refusal.replace(/Turn on .*$/, 'Your organization turned "Publish meeting intelligence" off.')
}
