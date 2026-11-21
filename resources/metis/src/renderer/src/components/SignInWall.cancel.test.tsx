/**
 * SignInWall: "Cancel and start over" must reach main, and the cancelled attempt's late result must not touch the
 * attempt that replaced it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { deferred, mountComponent, textOf, type El } from '../test-helpers/hook-runtime'
import { SignInWall } from './SignInWall'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('./MantuLogo', () => ({ MantuLogo: () => null }))
vi.mock('./AgentStatus', () => ({ AgentStatus: () => null, InlineOrb: () => null }))

type ToAuth = { cancelSignIn: ReturnType<typeof vi.fn> }
let toto: ToAuth

beforeEach(() => {
  toto = { cancelSignIn: vi.fn(async () => undefined) }
  vi.stubGlobal('window', {
    toto,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
})
afterEach(() => vi.unstubAllGlobals())

const STATUS: AuthStatus = { configured: true, signedIn: false, enforced: true, domain: 'example.com' }
const CANCELLED: SignInResult = { ok: false, configured: true, error: 'Sign-in was cancelled.' }

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)

describe('SignInWall cancel', () => {
  it('tells main to drop the browser sign-in and ignores the cancelled attempt result', async () => {
    const first = deferred<SignInResult>()
    const onSignIn = vi.fn(() => first.promise)
    const m = mountComponent(SignInWall, { status: STATUS, onSignIn })
    button(m, /^Sign in with/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Waiting for your browser')

    button(m, /Cancel and start over/).props.onClick()
    await m.settle()
    expect(toto.cancelSignIn).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('Sign in with Microsoft')

    first.resolve(CANCELLED)
    await m.settle()
    expect(m.text()).not.toContain('cancelled before it finished')
    expect(m.text()).toContain('Sign in with Microsoft')
  })

  it('keeps a newer attempt waiting when the cancelled one settles late', async () => {
    const first = deferred<SignInResult>()
    const second = deferred<SignInResult>()
    const onSignIn = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const m = mountComponent(SignInWall, { status: STATUS, onSignIn })
    button(m, /^Sign in with/).props.onClick()
    await m.settle()
    button(m, /Cancel and start over/).props.onClick()
    await m.settle()
    button(m, /^Sign in with/).props.onClick()
    await m.settle()
    expect(onSignIn).toHaveBeenCalledTimes(2)

    first.resolve(CANCELLED)
    await m.settle()
    expect(m.text()).toContain('Waiting for your browser')
    expect(m.text()).not.toContain('cancelled')

    second.resolve({ ok: true, configured: true, email: 'user@example.com' })
    await m.settle()
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toContain('Waiting')
  })

  it('still shows the result of the attempt that owns the wall', async () => {
    const first = deferred<SignInResult>()
    const onSignIn = vi.fn(() => first.promise)
    const m = mountComponent(SignInWall, { status: STATUS, onSignIn })
    button(m, /^Sign in with/).props.onClick()
    first.resolve({ ok: false, configured: true, error: 'Sign-in timed out.' })
    await m.settle()
    expect(m.text()).toContain('timed out or was closed')
    expect(m.text()).toContain('Sign in with Microsoft')
  })
})
