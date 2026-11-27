import { describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { SignInWall } from './SignInWall'
import { OnboardingSignInScene } from './OnboardingSignInScene'

vi.mock('./MantuLogo', () => ({ MantuLogo: () => null }))
vi.mock('./AgentStatus', () => ({ AgentStatus: () => null, InlineOrb: () => null }))

const onSignIn = vi.fn(async (): Promise<SignInResult> => ({ ok: true, configured: true }))
const onOpenSettings = vi.fn()

const needed: AuthStatus = { configured: true, signedIn: false, enforced: true, domain: 'example.invalid' }

describe('OnboardingSignInScene', () => {
  it('first run with Microsoft configured shows the hardened wall and no way through without signing in', () => {
    const el = OnboardingSignInScene({ authStatus: needed, onSignIn, onOpenSettings }) as {
      type: unknown
      props: { onSignIn: unknown; onOpenSettings: unknown; onDismiss?: unknown; status: AuthStatus }
    }
    expect(el.type).toBe(SignInWall)
    expect(el.props.onSignIn).toBe(onSignIn)
    expect(el.props.onOpenSettings).toBe(onOpenSettings)
    expect(el.props.onDismiss).toBeUndefined()
    expect(el.props.status).toBe(needed)
  })

  it('a signed-in seat shows that account and no second sign-in control', () => {
    const el = OnboardingSignInScene({
      authStatus: { configured: true, signedIn: true, email: 'person@example.invalid', domain: 'example.invalid' },
      onSignIn
    }) as { type: unknown; props: { children?: unknown; role?: string } }
    expect(el.type).toBe('p')
    expect(el.props.role).toBe('status')
    expect(el.props.children).toBe('Signed in as person@example.invalid')
  })

  it('a signed-in seat with no email does not invent an address', () => {
    const el = OnboardingSignInScene({
      authStatus: { configured: true, signedIn: true },
      onSignIn
    }) as { props: { children?: unknown } }
    expect(el.props.children).toBe('Signed in')
  })

  it('hides the step when Microsoft sign-in is not set up', () => {
    expect(
      OnboardingSignInScene({
        authStatus: { configured: false, signedIn: false, enforced: false },
        onSignIn
      })
    ).toBeNull()
    expect(OnboardingSignInScene({ authStatus: null, onSignIn })).toBeNull()
  })
})
