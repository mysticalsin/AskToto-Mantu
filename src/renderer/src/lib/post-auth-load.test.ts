import { describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { POST_AUTH_POLL_CAP_MS, POST_AUTH_STILL_FINISHING, signInUntilSessionVisible } from './post-auth-load'

const signedOut: AuthStatus = { configured: true, signedIn: false, enforced: true }
const signedIn: AuthStatus = { configured: true, signedIn: true, enforced: true, email: 'person@example.com' }

describe('sign-in leaves the spinner once the session is visible', () => {
  it('returns the invoke result when sign-in settles before the next status read', async () => {
    const status = vi.fn(async () => signedOut)
    const result = await signInUntilSessionVisible({
      signIn: async () => ({ ok: true, configured: true, email: 'person@example.com' }),
      status,
      sleep: async () => undefined,
      now: () => 0
    })
    expect(result).toEqual({ ok: true, configured: true, email: 'person@example.com' })
  })

  it('clears a hung sign-in invoke once auth status says the session was saved', async () => {
    let clock = 0
    const statuses = [signedOut, signedIn]
    const result = await signInUntilSessionVisible({
      signIn: () => new Promise<SignInResult>(() => undefined),
      status: async () => statuses.shift() ?? signedIn,
      sleep: async () => {
        clock += 200
      },
      now: () => clock,
      pollMs: 200,
      capMs: 8_000
    })
    expect(result).toEqual({ ok: true, configured: true, email: 'person@example.com' })
  })

  it('stops the spinner at the cap when the session never appears', async () => {
    let clock = 0
    const result = await signInUntilSessionVisible({
      signIn: () => new Promise<SignInResult>(() => undefined),
      status: async () => signedOut,
      sleep: async (ms) => {
        clock += ms
      },
      now: () => clock,
      pollMs: 1_000,
      capMs: 2_000
    })
    expect(result).toEqual({ ok: false, configured: true, error: POST_AUTH_STILL_FINISHING })
  })

  it('allows normal browser MFA sign-in (> 8s) without tripping the taking-too-long timeout', async () => {
    expect(POST_AUTH_POLL_CAP_MS).toBeGreaterThanOrEqual(300_000)
    let clock = 0
    let resolveSignIn!: (v: SignInResult) => void
    const signInPromise = new Promise<SignInResult>((resolve) => {
      resolveSignIn = resolve
    })
    const result = await signInUntilSessionVisible({
      signIn: () => signInPromise,
      status: async () => signedOut,
      sleep: async (ms) => {
        clock += ms
        if (clock >= 30_000) {
          resolveSignIn({ ok: true, configured: true, email: 'person@example.com' })
        }
      },
      now: () => clock,
      pollMs: 5_000
    })
    expect(result).toEqual({ ok: true, configured: true, email: 'person@example.com' })
  })
})
