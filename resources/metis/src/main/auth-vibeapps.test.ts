import { describe, expect, it, vi } from 'vitest'
import type { IdentityConfig } from './auth-identity-config'
import {
  VibeAppsSignInRefused,
  parseVibeAppsMe,
  runVibeAppsSignIn,
  type VibeAppsSignInDeps,
  type VibeAppsWindow
} from './auth-vibeapps'

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const cfg: IdentityConfig = {
  url: 'https://vibeapps.example.test/run/metis/',
  tenantId: TENANT,
  allowedDomain: 'example.test'
}
const ME = 'https://vibeapps.example.test/api/me'
const signedIn = (overrides: Record<string, unknown> = {}) => ({
  user: { id: 'user-1', email: 'Sam.Lee@Example.test', name: 'Sam Lee', roles: [], isAuthenticated: true, ...overrides }
})

/**
 * A fake window: `answers` are the successive /api/me responses; the test drives navigations through `nav`/`close`.
 */
function fakeWindow(answers: Array<{ status: number; body: unknown } | Error>) {
  let hooks: { onNavigated(url: string): void; onClosed(): void } | null = null
  const fetched: string[] = []
  const win: VibeAppsWindow & { closed: number } = {
    closed: 0,
    async fetchJson(url) {
      fetched.push(url)
      const next = answers.shift() ?? { status: 401, body: null }
      if (next instanceof Error) throw next
      return next
    },
    close() {
      win.closed += 1
    }
  }
  const openWindow = vi.fn((url: string, h: typeof hooks) => {
    hooks = h
    return win
  })
  return {
    win,
    fetched,
    openWindow: openWindow as unknown as VibeAppsSignInDeps['openWindow'],
    opened: openWindow,
    nav: (url: string) => hooks!.onNavigated(url),
    userClosed: () => hooks!.onClosed()
  }
}

function deps(w: ReturnType<typeof fakeWindow>, extra: Partial<VibeAppsSignInDeps> = {}): VibeAppsSignInDeps {
  return { openWindow: w.openWindow, armCancel: () => true, cancelError: () => new Error('cancelled'), ...extra }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('parseVibeAppsMe', () => {
  it('reads the observed /api/me shape and lower-cases the e-mail', () => {
    expect(parseVibeAppsMe(signedIn(), cfg)).toEqual({
      sub: 'user-1',
      email: 'sam.lee@example.test',
      name: 'Sam Lee',
      tid: TENANT
    })
  })

  it('treats anything but an authenticated user as "not yet"', () => {
    expect(parseVibeAppsMe(null, cfg)).toBeNull()
    expect(parseVibeAppsMe({}, cfg)).toBeNull()
    expect(parseVibeAppsMe({ user: null }, cfg)).toBeNull()
    expect(parseVibeAppsMe(signedIn({ isAuthenticated: false }), cfg)).toBeNull()
    expect(parseVibeAppsMe(signedIn({ isAuthenticated: 'true' }), cfg)).toBeNull()
  })

  it('refuses another domain and a malformed authenticated user', () => {
    expect(parseVibeAppsMe(signedIn({ email: 'sam@elsewhere.test' }), cfg)).toEqual({ refused: 'domain' })
    expect(parseVibeAppsMe(signedIn({ email: 'not-an-email' }), cfg)).toEqual({ refused: 'invalid' })
    expect(parseVibeAppsMe(signedIn({ id: '' }), cfg)).toEqual({ refused: 'invalid' })
  })

  it('falls back to the e-mail when the name is missing', () => {
    expect(parseVibeAppsMe(signedIn({ name: undefined }), cfg)).toMatchObject({ name: 'sam.lee@example.test' })
  })
})

describe('runVibeAppsSignIn', () => {
  it('opens the app URL, ignores the Microsoft pages, and finishes on the first signed-in /api/me', async () => {
    const w = fakeWindow([{ status: 401, body: null }, { status: 200, body: signedIn() }])
    const pending = runVibeAppsSignIn(cfg, deps(w))
    expect(w.opened).toHaveBeenCalledWith('https://vibeapps.example.test/run/metis/', expect.anything())

    w.nav('https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize')
    await tick()
    expect(w.fetched).toEqual([])

    w.nav('https://vibeapps.example.test/auth/sso/callback')
    await tick()
    w.nav('https://vibeapps.example.test/run/metis/')
    expect(await pending).toEqual({ sub: 'user-1', email: 'sam.lee@example.test', name: 'Sam Lee', tid: TENANT })
    expect(w.fetched).toEqual([ME, ME])
    expect(w.win.closed).toBe(1)
  })

  it('keeps waiting through a failed /api/me call', async () => {
    const w = fakeWindow([new Error('offline'), { status: 200, body: signedIn() }])
    const pending = runVibeAppsSignIn(cfg, deps(w))
    w.nav('https://vibeapps.example.test/run/metis/')
    await tick()
    w.nav('https://vibeapps.example.test/run/metis/')
    expect((await pending).email).toBe('sam.lee@example.test')
  })

  it('still checks a navigation that arrived while a failing call was pending', async () => {
    let failFirst: (e: Error) => void = () => {}
    let calls = 0
    let hooks: { onNavigated(url: string): void; onClosed(): void } | null = null
    const win: VibeAppsWindow = {
      fetchJson: () => {
        calls += 1
        if (calls === 1) return new Promise((_resolve, reject) => (failFirst = reject))
        return Promise.resolve({ status: 200, body: signedIn() })
      },
      close: () => {}
    }
    const pending = runVibeAppsSignIn(cfg, {
      openWindow: (_url, h) => {
        hooks = h
        return win
      },
      armCancel: () => true,
      cancelError: () => new Error('cancelled')
    })
    hooks!.onNavigated('https://vibeapps.example.test/auth/sso/callback')
    await tick()
    hooks!.onNavigated('https://vibeapps.example.test/run/metis/') // lands while call 1 is pending
    failFirst(new Error('timed out'))
    expect((await pending).email).toBe('sam.lee@example.test')
    expect(calls).toBe(2)
  })

  it('refuses an account outside the allowed domain and closes the window', async () => {
    const w = fakeWindow([{ status: 200, body: signedIn({ email: 'sam@elsewhere.test' }) }])
    const pending = runVibeAppsSignIn(cfg, deps(w))
    w.nav('https://vibeapps.example.test/run/metis/')
    await expect(pending).rejects.toBeInstanceOf(VibeAppsSignInRefused)
    await expect(pending).rejects.toMatchObject({ code: 'domain' })
    expect(w.win.closed).toBe(1)
  })

  it('ends as cancelled on window close, on the wall cancel, and when already cancelled', async () => {
    const w1 = fakeWindow([])
    const p1 = runVibeAppsSignIn(cfg, deps(w1))
    w1.userClosed()
    await expect(p1).rejects.toThrow('cancelled')

    let cancel: () => void = () => {}
    const w2 = fakeWindow([])
    const p2 = runVibeAppsSignIn(
      cfg,
      deps(w2, {
        armCancel: (fn) => {
          cancel = fn
          return true
        }
      })
    )
    cancel()
    await expect(p2).rejects.toThrow('cancelled')
    expect(w2.win.closed).toBe(1)

    const w3 = fakeWindow([])
    await expect(runVibeAppsSignIn(cfg, deps(w3, { armCancel: () => false }))).rejects.toThrow('cancelled')
    expect(w3.opened).not.toHaveBeenCalled()
  })

  it('ends on timeout and when the window cannot be opened', async () => {
    const slow = runVibeAppsSignIn(cfg, deps(fakeWindow([]), { timeoutMs: 20 }))
    await expect(slow).rejects.toThrow('Sign-in timed out.')
    await expect(
      runVibeAppsSignIn(cfg, {
        ...deps(fakeWindow([])),
        openWindow: () => {
          throw new Error('no window')
        }
      })
    ).rejects.toThrow('no window')
  })
})
