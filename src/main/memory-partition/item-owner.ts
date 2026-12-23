/**
 * Which account a saved item belongs to. An item made under any account but the one that owns the existing data
 * carries that account's mark in its file name, so the record travels with the file and can be read without opening
 * it. An item with no mark belongs to the owner of the existing data. Nothing is moved, renamed or deleted for this.
 * The open account is the one the personal settings use (account-settings.ts); titles never produce a `~`.
 */
import { accountScope } from '../account-settings'
import { resolveMemoryAccess } from './memory-access'

const MARK = /~u-(?:[0-9a-f]{24}|none)(?=[-.])/

/** The mark an item made now carries: none for the owner of the existing data. */
export function currentMark(): string {
  const scope = accountScope()
  return scope === 'legacy' ? '' : `~u-${scope ?? 'none'}`
}

/** `currentMark` once a sign-in that just happened has opened its account. */
export async function settledMark(): Promise<string> {
  await resolveMemoryAccess()
  return currentMark()
}

export const markOf = (name: string): string => MARK.exec(name)?.[0] ?? ''

export const isOpenAccountMark = (mark: string | undefined): boolean => (mark ?? '') === currentMark()

export const isOpenAccountName = (name: string): boolean => isOpenAccountMark(markOf(name))

export const withoutMark = (name: string): string => name.replace(MARK, '')

/** `base.md` as the open account stores it. */
export const withCurrentMark = (name: string): string => name.replace(/\.md$/, `${currentMark()}.md`)
