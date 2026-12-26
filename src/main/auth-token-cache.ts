/**
 * Policy for the on-disk sign-in token cache that auth.ts makeCachePlugin persists.
 *
 * The sign-in library re-reads the file (beforeCacheAccess) before it stores a refreshed token and refuses
 * to store one for an account that is no longer in its store. That guard only works when a missing file
 * also empties the in-memory store, so beforeCacheAccess loads EMPTY_TOKEN_CACHE when the file is gone or
 * unreadable, and afterCacheAccess skips its write when the store holds nothing and no file exists. A token
 * refresh that lands after sign-out then leaves no file behind, while a first sign-in (store has tokens, no
 * file yet) and a removed account (file present, store emptied) still write.
 */

/** A serialized cache with no entries; deserializing it replaces whatever the in-memory store held. */
export const EMPTY_TOKEN_CACHE = '{}'

/** True when the serialized cache holds at least one account or credential. Text that does not parse counts
 *  as entries, so a write is never skipped by mistake. */
export function tokenCacheHasEntries(json: string): boolean {
  try {
    const sections = JSON.parse(json) as Record<string, unknown>
    return Object.values(sections).some(
      (section) => !!section && typeof section === 'object' && Object.keys(section).length > 0
    )
  } catch {
    return true
  }
}
