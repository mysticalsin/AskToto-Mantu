import type { AccountInfo, PublicClientApplication } from '@azure/msal-node'
import { describe, expect, it, vi } from 'vitest'
import { purgeUnvalidated, removeOtherAccounts } from './auth-account-purge'

const acct = (name: string): AccountInfo => ({ username: name, homeAccountId: `home-${name}` }) as AccountInfo
function cache(accounts: AccountInfo[], failRemove = false) {
  const removed: string[] = []
  const pca = {
    getTokenCache: () => ({
      getAllAccounts: async () => accounts.filter((a) => !removed.includes(a.username)),
      removeAccount: async (a: AccountInfo) => {
        if (failRemove) throw new Error('cache busy')
        removed.push(a.username)
      }
    })
  } as unknown as PublicClientApplication
  return { pca, removed }
}
const deps = (session: boolean) => ({ hasSession: vi.fn(() => session), wipeCache: vi.fn() })

describe('purgeUnvalidated', () => {
  it('with a validated session removes only that account and keeps the cache', async () => {
    const { pca, removed } = cache([acct('a'), acct('b')])
    const d = deps(true)
    await purgeUnvalidated(pca, acct('b'), d)
    expect(removed).toEqual(['b'])
    expect(d.wipeCache).not.toHaveBeenCalled()
  })
  it('with a validated session and no account to name touches nothing', async () => {
    const { pca, removed } = cache([acct('a')])
    const d = deps(true)
    await purgeUnvalidated(pca, null, d)
    expect(removed).toEqual([])
    expect(d.wipeCache).not.toHaveBeenCalled()
  })
  it('with no validated session the whole cache goes, whatever the account', async () => {
    const d = deps(false)
    await purgeUnvalidated(cache([acct('a')]).pca, acct('a'), d)
    await purgeUnvalidated(cache([]).pca, null, d)
    expect(d.wipeCache).toHaveBeenCalledTimes(2)
  })
  it('wipes the cache when removing the account fails, and a failing wipe never throws', async () => {
    const d = deps(true)
    await purgeUnvalidated(cache([acct('a')], true).pca, acct('a'), d)
    expect(d.wipeCache).toHaveBeenCalledTimes(1)
    d.wipeCache.mockImplementation(() => {
      throw new Error('locked')
    })
    await expect(purgeUnvalidated(cache([acct('a')], true).pca, acct('a'), d)).resolves.toBeUndefined()
  })
  it('asks for the session through hasSession (auth.ts loads the stored session there)', async () => {
    const d = deps(true)
    await purgeUnvalidated(cache([acct('a')]).pca, acct('a'), d)
    expect(d.hasSession).toHaveBeenCalled()
  })
})

describe('removeOtherAccounts (after the newer sign-in validated)', () => {
  it('purges a stale account an earlier attempt left, and keeps the validated one', async () => {
    const { pca, removed } = cache([acct('stale'), acct('me'), acct('other')])
    await removeOtherAccounts(pca, acct('me'))
    expect(removed.sort()).toEqual(['other', 'stale'])
  })
  it('does nothing without an account to keep, and never throws', async () => {
    const { pca, removed } = cache([acct('stale')])
    await removeOtherAccounts(pca, null)
    expect(removed).toEqual([])
    await expect(removeOtherAccounts(cache([acct('stale'), acct('me')], true).pca, acct('me'))).resolves.toBeUndefined()
  })
})
