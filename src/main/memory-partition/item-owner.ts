/**
 * Which account a saved item belongs to. An item made under an account that does not hold the existing data carries
 * that account's mark in its file name, so the record travels with the file and can be read without opening it. The
 * mark comes from the signed-in address, so it is the same on every computer and after a reinstall. An item with no
 * mark belongs to the account that held the data at the time (first-account-record.ts). Nothing is moved, renamed or
 * deleted for this. The open account is the one the personal settings use (account-settings.ts); titles never
 * produce a `~`.
 */
import { createHash } from 'node:crypto'
import { accountScope } from '../account-settings'
import { resolveMemoryAccess } from './memory-access'

const MARK = /~u-(?:[0-9a-f]{24}|none)(?=[-.])/

let signedInTag: (() => string | null) | null = null
let existingItemsTag: string | null = null

export const accountTag = (email: string): string =>
  createHash('sha256')
    .update(`metis.item-owner.v1\0${email.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 24)

/** Main's wiring: the tag of the signed-in account, or null while nobody is signed in. */
export function configureItemOwner(tag: (() => string | null) | null): void {
  signedInTag = tag
  existingItemsTag = null
}

export const openAccountTag = (): string | null => signedInTag?.() ?? null

export function recordExistingItemsAccount(tag: string | null): void {
  existingItemsTag = tag
}

/** The mark of the partition on this computer, for stores that never leave it. */
export function localMark(): string {
  const scope = accountScope()
  return scope === 'legacy' ? '' : `~u-${scope ?? 'none'}`
}

/** The mark an item made now carries: none for the owner of the existing data. */
export function currentMark(): string {
  const tag = openAccountTag()
  return tag && accountScope() !== 'legacy' ? `~u-${tag}` : localMark()
}

/** `currentMark` once a sign-in that just happened has opened its account. */
export async function settledMark(): Promise<string> {
  await resolveMemoryAccess()
  return currentMark()
}

export const markOf = (name: string): string => MARK.exec(name)?.[0] ?? ''

export function isOpenAccountMark(mark: string | undefined): boolean {
  const scope = accountScope()
  const tag = openAccountTag()
  if (!mark) return scope === 'legacy' || (tag !== null && tag === existingItemsTag)
  if (tag && mark === `~u-${tag}`) return true
  // Items marked with this computer's partition id stay readable.
  if (scope === 'legacy') return false
  return scope === null ? !tag && mark === '~u-none' : mark === `~u-${scope}`
}

export const isOpenAccountName = (name: string): boolean => isOpenAccountMark(markOf(name))

export const withoutMark = (name: string): string => name.replace(MARK, '')

/** `base.md` as the open account stores it. */
export const withCurrentMark = (name: string): string => name.replace(/\.md$/, `${currentMark()}.md`)

/** The open account's files by unmarked name; where there are two, the one under the current mark wins. */
export function openAccountFiles(names: readonly string[]): Map<string, string> {
  const own = currentMark()
  const files = new Map<string, string>()
  for (const name of names) {
    if (isOpenAccountName(name) && (markOf(name) === own || !files.has(withoutMark(name))))
      files.set(withoutMark(name), name)
  }
  return files
}

/** Of the marks in a folder listing, those the open account may read; `-` stands for no mark. */
export function visibleMarks(names: readonly string[]): string[] {
  const found = new Set(['', currentMark(), ...names.map(markOf)])
  return [...found].filter(isOpenAccountMark).map((mark) => mark || '-')
}
