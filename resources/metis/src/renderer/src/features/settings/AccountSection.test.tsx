/**
 * Settings AI account card. Fake identities only. Never a tenant or client id.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import {
  mountComponent,
  provideContext,
  resetContexts,
  textOf,
  type El
} from '../../test-helpers/hook-runtime'
import { ConfirmContext } from '../../ui/confirm-context'
import { AccountSection, accountDisplayName, organizationLabel } from './AccountSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const signedOut: AuthStatus = { configured: true, signedIn: false, enforced: true, domain: 'example.invalid' }
const signedIn: AuthStatus = {
  configured: true,
  signedIn: true,
  name: 'Ada Example',
  email: 'person@example.invalid',
  domain: 'example.invalid',
  enforced: true
}
const tenantGuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

type Toto = {
  authStatus: ReturnType<typeof vi.fn>
  signIn: ReturnType<typeof vi.fn>
  signOut: ReturnType<typeof vi.fn>
  cancelSignIn: ReturnType<typeof vi.fn>
}

let toto: Toto

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)

beforeEach(() => {
  toto = {
    authStatus: vi.fn(async () => signedOut),
    signIn: vi.fn(async () => ({ ok: true, configured: true }) as SignInResult),
    signOut: vi.fn(async () => undefined),
    cancelSignIn: vi.fn(async () => undefined)
  }
  provideContext(ConfirmContext, async () => true)
  vi.stubGlobal('window', {
    toto,
    addEventListener() {},
    removeEventListener() {}
  })
})

afterEach(() => {
  resetContexts()
  vi.unstubAllGlobals()
})

describe('organizationLabel', () => {
  it('keeps a domain and drops anything that looks like a tenant id', () => {
    expect(organizationLabel('example.invalid')).toBe('example.invalid')
    expect(organizationLabel(`  ${tenantGuid}  `)).toBeNull()
    expect(organizationLabel('')).toBeNull()
    expect(organizationLabel('person@example.invalid')).toBeNull()
    expect(accountDisplayName('Ada Example')).toBe('Ada Example')
    expect(accountDisplayName(tenantGuid)).toBe('')
    expect(accountDisplayName('  ')).toBe('')
  })
})

describe('AccountSection', () => {
  it('renders the signed-out card without a skip path', async () => {
    const m = mountComponent(AccountSection, {})
    await m.settle()
    expect(m.text()).toContain('Signed out')
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text().toLowerCase()).not.toContain('skip')
    expect(m.text()).not.toContain(tenantGuid)
  })

  it('renders the signed-in card with name, email domain, organization and sign out', async () => {
    toto.authStatus.mockResolvedValue(signedIn)
    const m = mountComponent(AccountSection, {})
    await m.settle()
    const text = m.text()
    expect(text).toContain('Ada Example')
    expect(text).toContain('example.invalid')
    expect(text).toContain('Signed in')
    expect(text).not.toContain('person@example.invalid')
    expect(text).not.toContain(tenantGuid)
    expect(text.toLowerCase()).not.toContain('client id')
    button(m, /^Sign out$/)
  })

  it('hides a tenant id that arrives in the name field', async () => {
    toto.authStatus.mockResolvedValue({ ...signedIn, name: tenantGuid })
    const m = mountComponent(AccountSection, {})
    await m.settle()
    expect(m.text()).not.toContain(tenantGuid)
    expect(m.text()).toContain('Microsoft account')
    expect(m.text()).toContain('Signed in')
  })

  it('hides a tenant id even when the status carries one in the domain field', async () => {
    toto.authStatus.mockResolvedValue({ ...signedIn, domain: tenantGuid, email: `person@${tenantGuid}` })
    const m = mountComponent(AccountSection, {})
    await m.settle()
    expect(m.text()).not.toContain(tenantGuid)
    expect(m.text()).toContain('Signed in')
    expect(m.text()).toContain('Ada Example')
  })

  it('signs out through the parent after confirmation and leaves the card signed out', async () => {
    toto.authStatus.mockResolvedValueOnce(signedIn).mockResolvedValue(signedOut)
    const onSignOut = vi.fn(async () => undefined)
    const m = mountComponent(AccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(toto.signOut).not.toHaveBeenCalled()
    expect(m.text()).toContain('Signed out')
  })

  it('does not sign out when confirmation is declined', async () => {
    toto.authStatus.mockResolvedValue(signedIn)
    provideContext(ConfirmContext, async () => false)
    const onSignOut = vi.fn(async () => undefined)
    const m = mountComponent(AccountSection, { onSignOut })
    await m.settle()
    button(m, /^Sign out$/).props.onClick()
    await m.settle()
    expect(onSignOut).not.toHaveBeenCalled()
    expect(m.text()).toContain('Signed in')
  })

  it('stays empty when Microsoft sign-in is not configured', async () => {
    toto.authStatus.mockResolvedValue({ configured: false, signedIn: false, enforced: false })
    const m = mountComponent(AccountSection, {})
    await m.settle()
    expect(m.text()).toBe('')
  })

  it('shows a retry when the status read fails before anyone is signed in', async () => {
    toto.authStatus.mockRejectedValue(new Error('offline'))
    const m = mountComponent(AccountSection, {})
    await m.settle()
    expect(m.text()).toContain('Try again')
    expect(m.text().toLowerCase()).not.toContain('skip')
  })
})
