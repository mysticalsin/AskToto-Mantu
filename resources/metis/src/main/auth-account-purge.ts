import type { AccountInfo, PublicClientApplication } from '@azure/msal-node'

/** What the token-cache purge needs from auth.ts: the validated session, and the cache file. */
export interface PurgeDeps {
  /** True while a validated session exists. Loads the stored session first, so a signed-in user is never purged. */
  hasSession(): boolean
  /** Deletes the encrypted token cache file. */
  wipeCache(): void
}

const sameAccount = (a: AccountInfo, b: AccountInfo): boolean =>
  (!!a.homeAccountId && a.homeAccountId === b.homeAccountId) ||
  (a.username || '').toLowerCase() === (b.username || '').toLowerCase()

/**
 * Drops an account that never passed the tenant and domain checks. With no validated session the whole cache goes
 * (nothing in it was validated); otherwise only that account, and the cache too if the removal fails.
 */
export async function purgeUnvalidated(
  pca: PublicClientApplication,
  account: AccountInfo | null,
  deps: PurgeDeps
): Promise<void> {
  const wipe = (): void => {
    try {
      deps.wipeCache()
    } catch {
      /* best-effort */
    }
  }
  if (!deps.hasSession()) return wipe()
  if (!account) return // no account to name, and a validated session shares the cache
  try {
    // MSAL matches an account's keys by its homeAccountId: without one it would match the whole cache.
    if (!account.homeAccountId) throw new Error('account has no homeAccountId')
    await pca.getTokenCache().removeAccount(account)
  } catch {
    wipe()
  }
}

/**
 * After a sign-in is validated and its session saved: every other cached account was never validated for this
 * session (an earlier timed-out or rejected attempt, another user), so its tokens go. Best-effort.
 */
export async function removeOtherAccounts(pca: PublicClientApplication, keep: AccountInfo | null): Promise<void> {
  if (!keep) return
  try {
    const cache = pca.getTokenCache()
    for (const a of await cache.getAllAccounts()) {
      if (!sameAccount(a, keep) && a.homeAccountId) await cache.removeAccount(a)
    }
  } catch {
    /* best-effort */
  }
}
