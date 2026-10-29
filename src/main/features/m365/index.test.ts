import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../auth', () => ({
  authStatus: () => ({ signedIn: true, email: 'alice@contoso.test' }),
  readConfig: () => ({ tenantId: 't', clientId: 'c', allowedDomain: 'contoso.test' }),
  makePca: vi.fn()
}))
vi.mock('../../logger', () => ({ auditLog: vi.fn() }))

import { FAKE_SESSION_EMAIL, FakeEntra } from './__fixtures__/fake-entra'
import * as m365 from './index'
import { bootstrapM365 } from './index'

const ownerSession = { onRevoked: () => undefined }
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})
/** A fresh per-test user-data folder under the (isolated) OS temp dir. */
const freshUserData = (connected = true): string => {
  const d = mkdtempSync(join(tmpdir(), 'synthetic-m365-index-'))
  dirs.push(d)
  if (connected)
    writeFileSync(join(d, 'm365-research.json'), JSON.stringify({ connected: true, grantedScopes: [], updatedAt: 1 }))
  return d
}

function boot(entra: FakeEntra, fetchImpl: typeof fetch, connected = true) {
  return bootstrapM365({
    policyAllows: () => true,
    openExternal: async () => undefined,
    userDataPath: (() => {
      const d = freshUserData(connected)
      return () => d
    })(),
    ownerSession,
    entra,
    graph: { fetchImpl }
  })
}

describe('bootstrapM365 owns the Graph token seam [REVIEW-S1011-F11-1]', () => {
  it('does not export createGraphRead: no caller outside the module can wire a token source', () => {
    expect('createGraphRead' in m365).toBe(false)
    expect(Object.keys(m365).sort()).toEqual(['GRAPH_TOOLS', 'bootstrapM365', 'createSessionEntraTokenSource'])
  })

  it('graph-read gets its token only from EntraClient.graphToken, for exactly the tool scope', async () => {
    const entra = new FakeEntra()
    entra.tokenResult = { ok: true, token: 'tok-from-entra' }
    const seen: Array<{ url: string; auth: string }> = []
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.authorization })
      return new Response(JSON.stringify({ value: [] }), { status: 200 })
    }) as unknown as typeof fetch
    const { graphRead } = boot(entra, fetchImpl)
    await graphRead.call('m365.calendar.upcoming', {})
    expect(entra.tokenScopes).toEqual(['Calendars.Read'])
    expect(seen).toHaveLength(1)
    expect(seen[0].auth).toBe('Bearer tok-from-entra')
    expect(seen[0].url.startsWith('https://graph.microsoft.com/v1.0/')).toBe(true)
  })

  it('no Graph token is minted after Disconnect (marker cleared) even though the session stays cached [REVIEW-S1213-S12-3]', async () => {
    const entra = new FakeEntra()
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const { graphRead } = boot(entra, fetchImpl, false)
    expect(await graphRead.call('m365.calendar.upcoming', {})).toEqual({ ok: false, error: 'expired' })
    expect(entra.tokenScopes).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('AUDIT3-N7: no Graph token is minted while admin policy or the kill switch denies, even when connected', async () => {
    const entra = new FakeEntra()
    entra.tokenResult = { ok: true, token: 'tok-from-entra' }
    const fetchImpl = vi.fn() as unknown as typeof fetch
    let allowed = false
    const d = freshUserData(true)
    const { graphRead } = bootstrapM365({
      policyAllows: () => allowed,
      openExternal: async () => undefined,
      userDataPath: () => d,
      ownerSession,
      entra,
      graph: { fetchImpl }
    })
    expect(await graphRead.call('m365.calendar.upcoming', {})).toEqual({ ok: false, error: 'expired' })
    expect(entra.tokenScopes).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
    // policy re-read at call time: allowing it later lets the very same reader work (no stale cached verdict)
    allowed = true
    ;(fetchImpl as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify({ value: [] }), { status: 200 })
    )
    await graphRead.call('m365.calendar.upcoming', {})
    expect(entra.tokenScopes).toEqual(['Calendars.Read'])
  })

  it('a token failure from the client is surfaced as its closed kind and no request is made', async () => {
    const entra = new FakeEntra()
    entra.tokenResult = { ok: false, kind: 'needs_admin_consent' }
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const { graphRead } = boot(entra, fetchImpl)
    expect(await graphRead.call('m365.mail.search', { query: 'x' })).toEqual({
      ok: false,
      error: 'needs_admin_consent'
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('the account view never carries a token', async () => {
    const entra = new FakeEntra()
    entra.tokenResult = { ok: true, token: 'tok-secret-123' }
    entra.silentResult = { tenantId: 't', grantedScopes: ['User.Read'], username: FAKE_SESSION_EMAIL }
    const { account } = boot(entra, vi.fn() as unknown as typeof fetch)
    expect(JSON.stringify(await account.status())).not.toContain('tok-secret-123')
  })
})
