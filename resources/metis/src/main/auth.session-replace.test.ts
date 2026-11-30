import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountInfo } from '@azure/msal-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

vi.mock('electron')
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn((): string | null => null)
}))

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const PREVIOUS = 'fixture-user@example.com'
const NEXT = 'other-user@example.com'
const acct = (username: string): AccountInfo => ({ username, homeAccountId: `home-${username}` }) as AccountInfo

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start, `missing function ${name}`).toBeGreaterThan(-1)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unclosed function ${name}`)
}

describe('a second sign-in leaves on the previous session before replacing it', () => {
  let ud: string
  let releaseHold: (() => void) | null = null
  const saved: Record<string, string | undefined> = {}
  const ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

  beforeEach(async () => {
    vi.resetModules()
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-replace-'))
    const { app } = await import('electron')
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? ud : join(ud, n)))
    for (const k of ENV) saved[k] = process.env[k]
    process.env.AZURE_CLIENT_ID = 'client-id'
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.com'
    delete process.env.ASKTOTO_REQUIRE_AUTH
  })

  afterEach(() => {
    releaseHold?.()
    releaseHold = null
    rmSync(ud, { recursive: true, force: true })
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    vi.restoreAllMocks()
  })

  async function writeSession(email: string): Promise<void> {
    const { encryptSecret } = await import('./secrets')
    const session = { email, domain: 'example.com', tid: TENANT, at: Date.now() }
    writeFileSync(join(ud, 'auth-session.bin'), encryptSecret(JSON.stringify(session)), { mode: 0o600 })
  }

  /** The real signIn() against a synthetic MSAL result for `signedIn`. */
  async function drive(signedIn: AccountInfo) {
    const msal = createRequire(import.meta.url)('@azure/msal-node') as typeof import('@azure/msal-node')
    let callbackUrl = ''
    let state = ''
    vi.spyOn(msal.CryptoProvider.prototype, 'generatePkceCodes').mockResolvedValue({ verifier: 'v', challenge: 'c' })
    vi.spyOn(msal.PublicClientApplication.prototype, 'getAuthCodeUrl').mockImplementation(async (o) => {
      callbackUrl = o.redirectUri || ''
      state = o.state || ''
      return 'https://login.example.test/authorize'
    })
    vi.spyOn(msal.PublicClientApplication.prototype, 'acquireTokenByCode').mockResolvedValue({
      account: signedIn,
      idTokenClaims: { tid: TENANT }
    } as Awaited<ReturnType<typeof msal.PublicClientApplication.prototype.acquireTokenByCode>>)
    vi.spyOn(msal.PublicClientApplication.prototype, 'getTokenCache').mockReturnValue({
      getAllAccounts: async () => [signedIn],
      removeAccount: async () => undefined
    } as never)
    const { shell } = await import('electron')
    vi.spyOn(shell, 'openExternal').mockImplementation(async () => {
      const r = await fetch(`${callbackUrl}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `code=auth-code&state=${state}`
      })
      await r.text()
    })
    const auth = await import('./auth')
    return auth
  }

  it('records the previous account, then shows the new one only after signIn resolves', async () => {
    await writeSession(PREVIOUS)
    const auth = await drive(acct(NEXT))
    expect(auth.authStatus().email).toBe(PREVIOUS)
    const order: string[] = []
    let release: () => void = () => undefined
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    releaseHold = release
    auth.setBeforeSessionClear(() => {
      order.push(auth.authStatus().email ?? '')
      return hold
    })
    auth.setSessionClearedHandler(() => {
      order.push(`clear:${auth.authStatus().email ?? ''}`)
    })
    let settled = false
    const pending = auth.signIn().finally(() => {
      settled = true
    })
    await vi.waitFor(() => expect(order).toEqual([PREVIOUS]))
    expect(settled).toBe(false)
    expect(auth.authStatus().email).toBe(PREVIOUS)
    release()
    releaseHold = null
    await expect(pending).resolves.toMatchObject({ ok: true, email: NEXT })
    expect(order).toEqual([PREVIOUS, `clear:${PREVIOUS}`])
    expect(auth.authStatus().email).toBe(NEXT)
  })

  it('still replaces the session when the leave hook rejects', async () => {
    await writeSession(PREVIOUS)
    const auth = await drive(acct(NEXT))
    expect(auth.authStatus().email).toBe(PREVIOUS)
    const order: string[] = []
    auth.setBeforeSessionClear(() => {
      order.push(auth.authStatus().email ?? '')
      return Promise.reject(new Error('leave failed'))
    })
    auth.setSessionClearedHandler(() => {
      order.push(`clear:${auth.authStatus().email ?? ''}`)
    })
    await expect(auth.signIn()).resolves.toMatchObject({ ok: true, email: NEXT })
    expect(order).toEqual([PREVIOUS, `clear:${PREVIOUS}`])
    expect(auth.authStatus().email).toBe(NEXT)
  })

  it('does not call the leave hook when no session file is loaded', async () => {
    const auth = await drive(acct(NEXT))
    let calls = 0
    auth.setBeforeSessionClear(() => {
      calls += 1
      return Promise.resolve()
    })
    await expect(auth.signIn()).resolves.toMatchObject({ ok: true, email: NEXT })
    expect(calls).toBe(0)
    expect(auth.authStatus().email).toBe(NEXT)
  })

  it('does not call the leave hook when a session file exists but was never loaded', async () => {
    await writeSession(PREVIOUS)
    const auth = await drive(acct(NEXT))
    let calls = 0
    auth.setBeforeSessionClear(() => {
      calls += 1
      return Promise.resolve()
    })
    await expect(auth.signIn()).resolves.toMatchObject({ ok: true, email: NEXT })
    expect(calls).toBe(0)
    expect(auth.authStatus().email).toBe(NEXT)
  })
})

describe('saveSession awaits the leave hook before the new session', () => {
  it('awaits beforeSessionClear before the teardown handler and session = s', () => {
    const authSrc = readModuleSource(__dirname, './auth').text
    const body = functionBody(authSrc, 'saveSession')
    const awaited = body.search(/await\s+(?:beforeSessionClear|leave)\s*\(/)
    const handler = body.indexOf('sessionClearedHandler')
    const assign = body.indexOf('session = s')
    expect(awaited, 'saveSession does not await beforeSessionClear before session = s').toBeGreaterThan(-1)
    expect(body.indexOf('if (session)')).toBeLessThan(awaited)
    expect(handler).toBeGreaterThan(awaited)
    expect(assign).toBeGreaterThan(handler)
    const call = authSrc.indexOf('saveSession({')
    const lineStart = authSrc.lastIndexOf('\n', call) + 1
    const line = authSrc.slice(lineStart, authSrc.indexOf('\n', call))
    expect(line).toContain('await saveSession(')
  })
})
