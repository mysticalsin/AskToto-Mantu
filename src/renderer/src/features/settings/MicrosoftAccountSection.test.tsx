/**
 * Settings account: the same Microsoft seat as Calendar, with sign-in, sign-out, refresh and failures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import {
  deferred,
  mountComponent,
  provideContext,
  resetContexts,
  textOf,
  type El
} from '../../test-helpers/hook-runtime'
import { ConfirmContext } from '../../ui/confirm-context'
import { MicrosoftAccountSection } from './MicrosoftAccountSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const signedOut: AuthStatus = { configured: true, signedIn: false, enforced: true, domain: 'example.invalid' }
const signedIn: AuthStatus = {
  configured: true,
  signedIn: true,
  email: 'person@example.invalid',
  domain: 'example.invalid',
  enforced: true
}

type Toto = {
  authStatus: ReturnType<typeof vi.fn>
  signIn: ReturnType<typeof vi.fn>
  signOut: ReturnType<typeof vi.fn>
  cancelSignIn: ReturnType<typeof vi.fn>
}

let toto: Toto
let focus: () => void

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)

beforeEach(() => {
  toto = {
    authStatus: vi.fn(async () => signedOut),
    signIn: vi.fn(async () => ({ ok: true, configured: true }) as SignInResult),
    signOut: vi.fn(async () => undefined),
    cancelSignIn: vi.fn(async () => undefined)
  }
  const listeners = new Set<() => void>()
  focus = () => listeners.forEach((fn) => fn())
  provideContext(ConfirmContext, async () => true)
  vi.stubGlobal('window', {
    toto,
    addEventListener(type: string, fn: () => void) {
      if (type === 'focus') listeners.add(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      if (type === 'focus') listeners.delete(fn)
    }
  })
})

afterEach(() => {
  resetContexts()
  vi.unstubAllGlobals()
})

describe('MicrosoftAccountSection', () => {
  it('stays empty until Microsoft sign-in is configured or someone is signed in', async () => {
    toto.authStatus.mockResolvedValue({ configured: false, signedIn: false, enforced: false })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    expect(m.text()).toBe('')
  })

  it('Settings sign-in shows the account authStatus returns, not the signIn payload', async () => {
    toto.authStatus.mockResolvedValueOnce(signedOut).mockResolvedValue(signedIn)
    toto.signIn.mockResolvedValue({ ok: true, configured: true, email: 'stale@example.invalid' })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Signed in as person@example.invalid')
    expect(m.text()).not.toContain('stale@example.invalid')
    expect(m.text()).not.toMatch(/Skip/)
  })

  it('treats a configured short-circuit as not signed in', async () => {
    toto.signIn.mockResolvedValue({ ok: true, configured: false })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Settings → Meetings')
    expect(m.text()).not.toContain('Signed in')
  })

  it('cancelled sign-in stays on the account button', async () => {
    toto.signIn.mockResolvedValue({ ok: false, configured: true, error: 'Sign-in was cancelled.' })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('cancelled before it finished')
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toContain('Signed in')
  })

  it('revoked consent is a consent error, not a cancellation', async () => {
    toto.signIn.mockResolvedValue({ ok: false, configured: true, error: 'AADSTS65001' })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('consent is missing or was revoked')
    expect(m.text()).not.toContain('cancelled before it finished')
  })

  it('offline at first run shows the connection error and does not sign the seat in', async () => {
    toto.authStatus.mockRejectedValue(new Error('offline'))
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    expect(m.text()).toContain('Could not reach Microsoft')
    expect(m.text()).not.toContain('Signed in')
    toto.authStatus.mockResolvedValue(signedOut)
    button(m, /^Try again/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toContain('Could not reach Microsoft')
  })

  it('a thrown sign-in is the same connection error when the machine is offline', async () => {
    toto.signIn.mockRejectedValue(new Error('Failed to fetch'))
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Could not reach Microsoft')
    expect(m.text()).not.toContain('Signed in')
  })

  it('ignores the failure from a sign-in the user already cancelled', async () => {
    const first = deferred<SignInResult>()
    toto.signIn.mockReturnValue(first.promise)
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Waiting for your browser')
    button(m, /Cancel and start over/).props.onClick()
    await m.settle()
    expect(toto.cancelSignIn).toHaveBeenCalledTimes(1)
    first.resolve({ ok: false, configured: true, error: 'Sign-in timed out.' })
    await m.settle()
    expect(m.text()).not.toContain('timed out or was closed')
    expect(m.text()).toContain('Sign in with Microsoft')
  })

  it('sign out clears the shared account after confirmation', async () => {
    toto.authStatus.mockResolvedValueOnce(signedIn).mockResolvedValue(signedOut)
    const onSignOut = vi.fn(async () => undefined)
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    expect(m.text()).toContain('Signed in as person@example.invalid')
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(toto.signOut).not.toHaveBeenCalled()
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toContain('person@example.invalid')
  })

  it('a second sign-out click does not start a second sign-out', async () => {
    let asks = 0
    provideContext(ConfirmContext, async () => {
      asks += 1
      return true
    })
    let release: () => void = () => undefined
    const onSignOut = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    toto.authStatus.mockResolvedValue(signedIn)
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(asks).toBe(1)
    expect(onSignOut).toHaveBeenCalledTimes(1)
    release()
    await m.settle()
  })

  it('a declined confirmation does not sign out', async () => {
    provideContext(ConfirmContext, async () => false)
    toto.authStatus.mockResolvedValue(signedIn)
    const onSignOut = vi.fn(async () => undefined)
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).not.toHaveBeenCalled()
    expect(m.text()).toContain('Signed in as person@example.invalid')
  })

  it('a failed sign-out keeps the account and says it did not finish', async () => {
    toto.authStatus.mockResolvedValue(signedIn)
    const onSignOut = vi.fn(async () => Promise.reject(new Error('disk')))
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(m.text()).toContain("couldn't sign you out")
    expect(m.text()).toContain('person@example.invalid')
  })

  it('token refresh: a later authStatus replaces the shown account, and an offline read keeps it', async () => {
    const refreshed: AuthStatus = { ...signedIn, email: 'other@example.invalid' }
    toto.authStatus.mockResolvedValueOnce(signedIn).mockResolvedValueOnce(refreshed)
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    expect(m.text()).toContain('person@example.invalid')
    focus()
    await m.settle()
    expect(m.text()).toContain('Signed in as other@example.invalid')
    expect(m.text()).not.toContain('person@example.invalid')

    toto.authStatus.mockRejectedValue(new Error('offline'))
    focus()
    await m.settle()
    expect(m.text()).toContain('Signed in as other@example.invalid')
    expect(m.text()).not.toContain('Could not reach Microsoft')
  })

  it('a failed refresh after sign-out does not restore the account', async () => {
    const late = deferred<AuthStatus>()
    toto.authStatus.mockResolvedValueOnce(signedIn).mockReturnValueOnce(late.promise)
    const onSignOut = vi.fn(async () => undefined)
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(m.text()).not.toContain('person@example.invalid')
    expect(m.text()).not.toContain("couldn't sign you out")
    late.reject(new Error('offline'))
    await m.settle()
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toContain('person@example.invalid')
  })

  it('a slow failed status read cannot replace a newer hidden result', async () => {
    const slow = deferred<AuthStatus>()
    toto.authStatus
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValue({ configured: false, signedIn: false, enforced: false })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    focus()
    await m.settle()
    expect(m.text()).toBe('')
    slow.reject(new Error('offline'))
    await m.settle()
    expect(m.text()).toBe('')
  })

  it('a sign-out that finishes after the section closes does not read the account again', async () => {
    let release: () => void = () => undefined
    const onSignOut = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    toto.authStatus.mockResolvedValue(signedIn)
    const m = mountComponent(MicrosoftAccountSection, { onSignOut })
    await m.settle()
    const reads = toto.authStatus.mock.calls.length
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).toHaveBeenCalledTimes(1)
    m.unmount()
    release()
    await m.settle()
    expect(toto.authStatus).toHaveBeenCalledTimes(reads)
  })

  it('a sign-in that finishes after the section closes does not read the account again', async () => {
    const first = deferred<SignInResult>()
    toto.signIn.mockReturnValue(first.promise)
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    const reads = toto.authStatus.mock.calls.length
    button(m, /^Sign in with Microsoft/).props.onClick()
    await m.settle()
    m.unmount()
    first.resolve({ ok: true, configured: true })
    await m.settle()
    expect(toto.authStatus).toHaveBeenCalledTimes(reads)
  })

  it('a slow status read cannot overwrite a newer one', async () => {
    const slow = deferred<AuthStatus>()
    toto.authStatus.mockReturnValueOnce(slow.promise).mockResolvedValue(signedIn)
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    focus()
    await m.settle()
    expect(m.text()).toContain('Signed in as person@example.invalid')
    slow.resolve({ configured: true, signedIn: false, enforced: true, domain: 'example.invalid' })
    await m.settle()
    expect(m.text()).toContain('Signed in as person@example.invalid')
    expect(m.text()).not.toContain('Sign in with Microsoft')
  })

  it('shows the sign-in button when policy enforces Microsoft but the device has no saved ids yet', async () => {
    toto.authStatus.mockResolvedValue({ configured: false, signedIn: false, enforced: true })
    const m = mountComponent(MicrosoftAccountSection, {})
    await m.settle()
    expect(m.text()).toContain('Sign in with Microsoft')
  })
})
