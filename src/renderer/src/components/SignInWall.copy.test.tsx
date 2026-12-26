/**
 * BUG-W8-001: with no allowed domain, the wall must not say "your your organization".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthStatus } from '@shared/ipc'
import { mountComponent, textOf, type El } from '../test-helpers/hook-runtime'
import { SignInWall } from './SignInWall'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('./MantuLogo', () => ({ MantuLogo: () => null }))
vi.mock('./AgentStatus', () => ({ AgentStatus: () => null, InlineOrb: () => null }))

beforeEach(() => {
  vi.stubGlobal('window', { toto: { cancelSignIn: vi.fn(async () => undefined), signOut: vi.fn() } })
})
afterEach(() => vi.unstubAllGlobals())

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)

describe('SignInWall organization copy', () => {
  it('does not double the word your when no domain is configured', () => {
    const status: AuthStatus = { configured: true, signedIn: false, enforced: true }
    const m = mountComponent(SignInWall, {
      status,
      onSignIn: async () => ({ ok: false, configured: true, error: 'That account is outside your organization.' })
    })
    expect(m.text()).not.toContain('your your')
    expect(m.text()).toContain('your organization')
    expect(m.text()).toContain('Sign in to Métis')
    expect(m.text()).toContain('Sign in with Microsoft')
    expect(m.text()).not.toMatch(/Skip/)

    button(m, /^Sign in with/).props.onClick()
    return m.settle().then(() => {
      expect(m.text()).not.toContain('your your')
      expect(m.text()).toContain("isn't part of your organization")
      expect(m.text()).toContain('Pick your organization work account')
    })
  })
})
