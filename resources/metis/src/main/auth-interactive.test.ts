import type { AccountInfo, AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignInSession } from './auth-interactive'

// The latch lives in module state: a fresh copy per test, and the interactive module imports the same copy.
let latch: typeof import('./auth-sign-in-attempt')
let interactive: typeof import('./auth-interactive')

beforeEach(async () => {
  vi.resetModules()
  latch = await import('./auth-sign-in-attempt')
  interactive = await import('./auth-interactive')
  latch.beginSignIn()
})
afterEach(() => {
  latch.endSignIn()
})

type AuthCodeRequest = {
  scopes: string[]
  redirectUri: string
  codeChallenge: string
  codeChallengeMethod: string
  prompt: string
  state: string
}
type CodeRequest = { code: string; scopes: string[]; redirectUri: string; codeVerifier: string }

const CLIENT_INFO = Buffer.from(JSON.stringify({ uid: '1111-aaaa', utid: '2222-bbbb' })).toString('base64url')
const ACCOUNT = { username: 'user@example.com' } as AccountInfo
const RESULT = { account: ACCOUNT, idTokenClaims: { tid: 'tenant' } } as AuthenticationResult

/** A fake PublicClientApplication: the real loopback of the module under test, a canned tenant authorize URL. */
function fakePca(exchange: (req: CodeRequest) => Promise<AuthenticationResult> = async () => RESULT) {
  const getAuthCodeUrl = vi.fn(async (req: AuthCodeRequest) => {
    const u = new URL('https://login.example.test/authorize')
    u.searchParams.set('redirect_uri', req.redirectUri)
    u.searchParams.set('state', req.state)
    return u.toString()
  })
  const acquireTokenByCode = vi.fn(exchange)
  const pca = { getAuthCodeUrl, acquireTokenByCode } as unknown as PublicClientApplication
  return { pca, getAuthCodeUrl, acquireTokenByCode }
}

/** Resolves with the URL the app handed to the system browser. */
function browser() {
  let seen!: (url: string) => void
  const url = new Promise<string>((resolve) => {
    seen = resolve
  })
  return { open: vi.fn(async (u: string) => seen(u)), url }
}

const redirectOf = (browserUrl: string): URL => new URL(new URL(browserUrl).searchParams.get('redirect_uri') as string)
const stateOf = (browserUrl: string): string => new URL(browserUrl).searchParams.get('state') as string
/** The tenant's form_post answer to the loopback. */
const hit = (redirect: URL, body: string, origin = redirect.origin) =>
  fetch(`${origin}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })

describe('interactive Microsoft sign-in (own loopback, PKCE)', () => {
  it('redirects to http://localhost:<port> (the registered redirect), asks for form_post, and exchanges with the same redirect', async () => {
    const b = browser()
    const { pca, getAuthCodeUrl, acquireTokenByCode } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const redirect = redirectOf(url)
    expect(new URL(url).searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/)
    const request = getAuthCodeUrl.mock.calls[0][0] as unknown as AuthCodeRequest & { responseMode: string }
    expect(request).toMatchObject({ scopes: ['User.Read'], prompt: 'select_account', codeChallengeMethod: 'S256', responseMode: 'form_post' })
    expect(request.redirectUri).toBe(redirect.origin)

    const page = await hit(redirect, `code=abc&state=${stateOf(url)}&client_info=${CLIENT_INFO}`)
    expect(await page.text()).toContain('Signed in')
    await expect(flow).resolves.toBe(RESULT)
    const exchange = acquireTokenByCode.mock.calls[0][0] as CodeRequest & { clientInfo?: string }
    expect(exchange).toMatchObject({ code: 'abc', redirectUri: redirect.origin, scopes: ['User.Read'], clientInfo: CLIENT_INFO })
    expect(exchange.codeVerifier.length).toBeGreaterThan(30)
  })

  it('listens on the same port on both loopback families, so localhost works whichever it resolves to', async () => {
    const b = browser()
    const { pca } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const port = redirectOf(url).port
    expect((await hit(redirectOf(url), '', `http://127.0.0.1:${port}`)).status).toBe(200)
    const v6 = await hit(redirectOf(url), '', `http://[::1]:${port}`).then((r) => r.status, () => null)
    // A machine without IPv6 has no ::1 listener to reach; everywhere else it must answer.
    if (v6 !== null) expect(v6).toBe(200)
    await hit(redirectOf(url), `code=v6&state=${stateOf(url)}`, v6 === null ? undefined : `http://[::1]:${port}`)
    await expect(flow).resolves.toBe(RESULT)
  })

  it('answers only loopback peers', () => {
    for (const ok of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(interactive.isLoopbackAddress(ok)).toBe(true)
    for (const no of ['192.168.1.4', '10.0.0.1', '::ffff:10.0.0.1', 'fe80::1', undefined]) expect(interactive.isLoopbackAddress(no)).toBe(false)
  })

  it('never takes a code from the address bar: a GET with a code is refused and nothing is exchanged', async () => {
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const redirect = redirectOf(url)
    expect((await fetch(`${redirect.origin}/?code=stolen&state=${stateOf(url)}`)).status).toBe(400)
    expect((await fetch(`${redirect.origin}/?error=x&state=${stateOf(url)}`)).status).toBe(400)
    expect(acquireTokenByCode).not.toHaveBeenCalled()
    await hit(redirect, `code=good&state=${stateOf(url)}`)
    await expect(flow).resolves.toBe(RESULT)
  })

  it('a malformed request line never throws in main', async () => {
    const b = browser()
    const { pca } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const { request } = await import('node:http')
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: Number(redirectOf(url).port), method: 'GET', path: 'http://[bad/' }, (res) => resolve(res.statusCode ?? 0))
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(400)
    await hit(redirectOf(url), `code=ok&state=${stateOf(url)}`)
    await expect(flow).resolves.toBe(RESULT)
  })

  it('ignores stray posts and a wrong state, then takes the real answer', async () => {
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const redirect = redirectOf(url)
    expect((await hit(redirect, '')).status).toBe(200)
    expect((await hit(redirect, 'code=evil&state=wrong')).status).toBe(400)
    expect((await hit(redirect, `code=evil&state=${stateOf(url)}x`)).status).toBe(400)
    expect(acquireTokenByCode).not.toHaveBeenCalled()
    await hit(redirect, `code=good&state=${stateOf(url)}`)
    await expect(flow).resolves.toBe(RESULT)
    expect(acquireTokenByCode.mock.calls[0][0].code).toBe('good')
  })

  it('uses the PKCE pair it is given and sends its verifier with the code', async () => {
    const b = browser()
    const { pca, getAuthCodeUrl, acquireTokenByCode } = fakePca()
    const pkce = async () => ({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43) })
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, undefined, {
      isValidatedAccount: () => false,
      purge: async () => {},
      pkce
    })
    const url = await b.url
    await hit(redirectOf(url), `code=abc&state=${stateOf(url)}`)
    await flow
    expect(getAuthCodeUrl.mock.calls[0][0].codeChallenge).toBe('c'.repeat(43))
    expect(acquireTokenByCode.mock.calls[0][0].codeVerifier).toBe('v'.repeat(43))
  })

  it('rejects with the identity provider error and shows the failure page', async () => {
    const b = browser()
    const { pca } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const outcome = expect(flow).rejects.toThrow('user said no')
    const url = await b.url
    const page = await hit(redirectOf(url), `error=access_denied&error_description=user%20said%20no&state=${stateOf(url)}`)
    expect(await page.text()).toContain('Sign-in failed.')
    await outcome
  })

  it('ends with the timeout message and closes the loopback', async () => {
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca()
    expect(interactive.SIGN_IN_TIMEOUT_MS).toBe(300_000)
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, 40)
    const outcome = expect(flow).rejects.toThrow('Sign-in timed out.')
    const redirect = redirectOf(await b.url)
    await outcome
    await expect(hit(redirect, 'code=late&state=x')).rejects.toThrow()
    expect(acquireTokenByCode).not.toHaveBeenCalled()
  })

  it('the wall Cancel settles at once with SignInCancelled and closes the loopback', async () => {
    const b = browser()
    const { pca } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const outcome = expect(flow).rejects.toBeInstanceOf(latch.SignInCancelled)
    const redirect = redirectOf(await b.url)
    latch.cancelSignIn()
    await outcome
    await expect(hit(redirect, 'code=late&state=x')).rejects.toThrow()
  })

  it('a cancel that came before the flow started never calls MSAL or opens a browser', async () => {
    latch.cancelSignIn()
    const open = vi.fn(async () => {})
    const { pca, getAuthCodeUrl } = fakePca()
    await expect(interactive.interactiveSignIn(pca, ['User.Read'], open)).rejects.toBeInstanceOf(latch.SignInCancelled)
    expect(getAuthCodeUrl).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('passes a browser-open failure through for the caller to classify', async () => {
    const { pca } = fakePca()
    await expect(
      interactive.interactiveSignIn(pca, ['User.Read'], async () => {
        throw new Error('no browser')
      })
    ).rejects.toThrow('no browser')
  })
})

describe('tokens that arrive after an early end (never validated by the tenant and domain checks)', () => {
  /** Cancels while the code exchange is under way, then lets the exchange finish with `result`. */
  async function cancelDuringExchange(session: Partial<SignInSession>, result: AuthenticationResult) {
    let finish!: (r: AuthenticationResult) => void
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca(
      () =>
        new Promise<AuthenticationResult>((resolve) => {
          finish = resolve
        })
    )
    const purge = vi.fn(async () => {})
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, undefined, {
      isValidatedAccount: () => false,
      purge,
      ...session
    })
    const outcome = expect(flow).rejects.toBeInstanceOf(latch.SignInCancelled)
    const url = await b.url
    await hit(redirectOf(url), `code=abc&state=${stateOf(url)}`)
    await vi.waitFor(() => expect(acquireTokenByCode).toHaveBeenCalled())
    latch.cancelSignIn()
    await outcome
    finish(result)
    await new Promise((r) => setTimeout(r, 10))
    return purge
  }

  it('purges the account the flow later produces', async () => {
    const purge = await cancelDuringExchange({}, RESULT)
    expect(purge).toHaveBeenCalledWith(ACCOUNT)
  })

  it('keeps the account of the validated session', async () => {
    const purge = await cancelDuringExchange({ isValidatedAccount: (u) => u === 'user@example.com' }, RESULT)
    expect(purge).not.toHaveBeenCalled()
  })

  it('leaves the account alone once a newer attempt has started (it may have validated it)', async () => {
    let finish!: (r: AuthenticationResult) => void
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca(() => new Promise<AuthenticationResult>((resolve) => { finish = resolve }))
    const purge = vi.fn(async () => {})
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, undefined, { isValidatedAccount: () => false, purge })
    const outcome = expect(flow).rejects.toBeInstanceOf(latch.SignInCancelled)
    const url = await b.url
    await hit(redirectOf(url), `code=abc&state=${stateOf(url)}`)
    await vi.waitFor(() => expect(acquireTokenByCode).toHaveBeenCalled())
    latch.cancelSignIn()
    await outcome
    await interactive.interactiveSignIn(fakePca().pca, ['User.Read'], async () => {}).catch(() => {})
    finish(RESULT)
    await new Promise((r) => setTimeout(r, 10))
    expect(purge).not.toHaveBeenCalled()
  })

  it('still purges when the result has no account (the caller decides whether a session shares the cache)', async () => {
    const purge = await cancelDuringExchange({}, {} as AuthenticationResult)
    expect(purge).toHaveBeenCalledWith(null)
  })
})

describe('state compare and client_info on the sign-in listener [SEC-01, SEC-05]', () => {
  it('refuses a wrong state of the same length, a missing state and an empty one, then takes the real answer', async () => {
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca()
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
    const url = await b.url
    const redirect = redirectOf(url)
    const state = stateOf(url)
    const sameLength = (state[0] === 'a' ? 'b' : 'a') + state.slice(1)
    expect(sameLength).toHaveLength(state.length)
    expect((await hit(redirect, `code=evil&state=${sameLength}`)).status).toBe(400)
    expect((await hit(redirect, 'code=evil')).status).toBe(400)
    expect((await hit(redirect, 'code=evil&state=')).status).toBe(400)
    expect(acquireTokenByCode).not.toHaveBeenCalled()
    await hit(redirect, `code=good&state=${state}`)
    await expect(flow).resolves.toBe(RESULT)
  })

  it('passes only a well-formed client_info to MSAL and drops anything else', async () => {
    const bad = [
      'ci',
      'not base64 !!',
      Buffer.from('not json').toString('base64url'),
      Buffer.from(JSON.stringify({ uid: 'only-uid' })).toString('base64url'),
      Buffer.from(JSON.stringify({ uid: 1, utid: 2 })).toString('base64url'),
      Buffer.from(JSON.stringify({ uid: '<script>', utid: 'x' })).toString('base64url'),
      'A'.repeat(5000)
    ]
    for (const raw of [CLIENT_INFO, ...bad]) {
      const b = browser()
      const { pca, acquireTokenByCode } = fakePca()
      const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open)
      const url = await b.url
      await hit(redirectOf(url), `code=abc&state=${stateOf(url)}&client_info=${encodeURIComponent(raw)}`)
      await expect(flow).resolves.toBe(RESULT)
      const exchange = acquireTokenByCode.mock.calls[0][0] as CodeRequest & { clientInfo?: string }
      if (raw === CLIENT_INFO) expect(exchange.clientInfo).toBe(CLIENT_INFO)
      else expect(exchange).not.toHaveProperty('clientInfo')
      latch.endSignIn()
      latch.beginSignIn()
    }
  })
})

describe('purgeUnvalidated runs exactly once for a late end [SEC-01]', () => {
  async function lateEnd(end: 'cancel' | 'timeout' | 'both') {
    let finish!: (r: AuthenticationResult) => void
    const b = browser()
    const { pca, acquireTokenByCode } = fakePca(() => new Promise<AuthenticationResult>((resolve) => { finish = resolve }))
    const purge = vi.fn(async () => {})
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, end === 'cancel' ? undefined : 150, {
      isValidatedAccount: () => false,
      purge
    })
    const outcome = expect(flow).rejects.toThrow(end === 'cancel' ? latch.SignInCancelled : 'Sign-in timed out.')
    const url = await b.url
    await hit(redirectOf(url), `code=abc&state=${stateOf(url)}`)
    await vi.waitFor(() => expect(acquireTokenByCode).toHaveBeenCalled())
    if (end === 'cancel') latch.cancelSignIn()
    await outcome
    if (end === 'both') latch.cancelSignIn() // a second end after the first is a no-op
    await new Promise((r) => setTimeout(r, 200))
    finish(RESULT)
    await new Promise((r) => setTimeout(r, 20))
    return purge
  }

  it('a cancel after the code was captured purges once', async () => {
    expect(await lateEnd('cancel')).toHaveBeenCalledTimes(1)
  })
  it('a timeout after the code was captured purges once', async () => {
    expect(await lateEnd('timeout')).toHaveBeenCalledTimes(1)
  })
  it('a cancel after a timeout still purges once', async () => {
    expect(await lateEnd('both')).toHaveBeenCalledTimes(1)
  })

  it('a flow that finishes before any end purges nothing', async () => {
    const b = browser()
    const { pca } = fakePca()
    const purge = vi.fn(async () => {})
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], b.open, undefined, { isValidatedAccount: () => false, purge })
    const url = await b.url
    await hit(redirectOf(url), `code=abc&state=${stateOf(url)}`)
    await expect(flow).resolves.toBe(RESULT)
    latch.cancelSignIn()
    await new Promise((r) => setTimeout(r, 20))
    expect(purge).not.toHaveBeenCalled()
  })
})
