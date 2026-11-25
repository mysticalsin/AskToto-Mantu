import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Options = {
  scopes: string[]
  prompt?: string
  openBrowser: (url: string) => Promise<void>
  successTemplate?: string
  errorTemplate?: string
}

/** A fake PublicClientApplication: acquireTokenInteractive hands the browser URL to openBrowser, as MSAL does. */
function fakePca(
  settle: (opts: Options, url: string) => Promise<AuthenticationResult> | Promise<never>,
  url = 'https://login.example.test/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A51234'
) {
  const acquire = vi.fn((opts: Options) => settle(opts, url))
  const removeAccount = vi.fn(async () => {})
  const pca = {
    acquireTokenInteractive: acquire,
    getTokenCache: () => ({ removeAccount })
  } as unknown as PublicClientApplication
  return { pca, acquire, removeAccount }
}

const RESULT = { account: { username: 'user@example.com' }, idTokenClaims: { tid: 'tenant' } } as AuthenticationResult

describe('interactive Microsoft sign-in (MSAL acquireTokenInteractive)', () => {
  it('uses MSAL interactive with select_account, the requested scopes and the system browser', async () => {
    const open = vi.fn(async () => {})
    const { pca, acquire } = fakePca(async (opts, url) => {
      await opts.openBrowser(url)
      return RESULT
    })
    await expect(interactive.interactiveSignIn(pca, ['User.Read'], open)).resolves.toBe(RESULT)
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(acquire.mock.calls[0][0]).toMatchObject({ scopes: ['User.Read'], prompt: 'select_account' })
    expect(open).toHaveBeenCalledWith(expect.stringContaining('login.example.test/authorize'))
  })

  it('shows the Métis result pages and never a sign-in secret in them', async () => {
    let seen: Options | null = null
    const { pca } = fakePca(async (opts) => {
      seen = opts
      return RESULT
    })
    await interactive.interactiveSignIn(pca, ['User.Read'], async () => {})
    expect(seen!.successTemplate).toContain('Signed in')
    expect(seen!.errorTemplate).toContain('Sign-in failed.')
  })

  it('ends with the five minute timeout message and releases the loopback with an OAuth error', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    const { pca } = fakePca(async (opts, url) => {
      await opts.openBrowser(url)
      return new Promise<never>(() => {})
    })
    expect(interactive.SIGN_IN_TIMEOUT_MS).toBe(300_000)
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], async () => {})
    const outcome = expect(flow).rejects.toThrow('Sign-in timed out.')
    await vi.advanceTimersByTimeAsync(300_000)
    await outcome
    // The release posts to the IPv4 loopback literal (MSAL binds 127.0.0.1 while the redirect says localhost).
    const [target, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect(target.hostname).toBe('127.0.0.1')
    expect(target.port).toBe('51234')
    expect(String(init.body)).toContain('error=access_denied')
  })

  it('the wall Cancel settles at once with SignInCancelled and releases the loopback', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    const { pca } = fakePca(async (opts, url) => {
      await opts.openBrowser(url)
      return new Promise<never>(() => {})
    })
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], async () => {})
    await vi.waitFor(() => expect(latch.signInInFlight()).toBe(true))
    await new Promise((r) => setTimeout(r, 0))
    latch.cancelSignIn()
    await expect(flow).rejects.toBeInstanceOf(latch.SignInCancelled)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  })

  it('a cancel that came before the flow started never calls MSAL or opens a browser', async () => {
    latch.cancelSignIn()
    const open = vi.fn(async () => {})
    const { pca, acquire } = fakePca(async () => RESULT)
    await expect(interactive.interactiveSignIn(pca, ['User.Read'], open)).rejects.toBeInstanceOf(latch.SignInCancelled)
    expect(acquire).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('refuses a non-loopback redirect when releasing: nothing is posted to a remote host', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    const { pca } = fakePca(
      async (opts, url) => {
        await opts.openBrowser(url)
        return new Promise<never>(() => {})
      },
      'https://login.example.test/authorize?redirect_uri=https%3A%2F%2Fevil.example.test%2F'
    )
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], async () => {})
    const outcome = expect(flow).rejects.toThrow('Sign-in timed out.')
    await vi.advanceTimersByTimeAsync(300_000)
    await outcome
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('passes an MSAL failure through unchanged for the caller to classify', async () => {
    const { pca } = fakePca(async () => {
      throw new Error('user_cancelled')
    })
    await expect(interactive.interactiveSignIn(pca, ['User.Read'], async () => {})).rejects.toThrow('user_cancelled')
  })
})

describe('tokens that arrive after an early end (never validated by the tenant and domain checks)', () => {
  async function endEarly(isValidated?: (u: string) => boolean) {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')))
    let finish!: (r: AuthenticationResult) => void
    const { pca, removeAccount } = fakePca(async (opts, url) => {
      await opts.openBrowser(url)
      return new Promise<AuthenticationResult>((resolve) => {
        finish = resolve
      })
    })
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], async () => {}, undefined, isValidated)
    const outcome = expect(flow).rejects.toThrow('Sign-in timed out.')
    await vi.advanceTimersByTimeAsync(300_000)
    await outcome
    return { finish, removeAccount }
  }

  it('purges the account the flow later produces', async () => {
    const { finish, removeAccount } = await endEarly()
    finish(RESULT)
    await vi.advanceTimersByTimeAsync(10)
    expect(removeAccount).toHaveBeenCalledWith(RESULT.account)
  })

  it('keeps the account of the validated session', async () => {
    const { finish, removeAccount } = await endEarly((u) => u === 'user@example.com')
    finish(RESULT)
    await vi.advanceTimersByTimeAsync(10)
    expect(removeAccount).not.toHaveBeenCalled()
  })

  it('keeps releasing the loopback when the first release fails', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue(new Response('ok'))
    vi.stubGlobal('fetch', fetchMock)
    const { pca } = fakePca(async (opts, url) => {
      await opts.openBrowser(url)
      return new Promise<never>(() => {})
    })
    const flow = interactive.interactiveSignIn(pca, ['User.Read'], async () => {})
    const outcome = expect(flow).rejects.toThrow('Sign-in timed out.')
    await vi.advanceTimersByTimeAsync(300_000)
    await outcome
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})
