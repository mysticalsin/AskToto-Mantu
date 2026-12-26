import { beforeEach, describe, expect, it, vi } from 'vitest'

// The module keeps the latch in module state, so every test gets a fresh copy.
beforeEach(() => {
  vi.resetModules()
})

describe('sign-in attempt latch', () => {
  it('is in flight from beginSignIn until endSignIn', async () => {
    const m = await import('./auth-sign-in-attempt')
    expect(m.signInInFlight()).toBe(false)
    m.beginSignIn()
    expect(m.signInInFlight()).toBe(true)
    m.endSignIn()
    expect(m.signInInFlight()).toBe(false)
  })

  it('ignores a cancel when nothing is in flight and does not poison the next attempt', async () => {
    const m = await import('./auth-sign-in-attempt')
    expect(() => m.cancelSignIn()).not.toThrow()
    const abort = vi.fn()
    m.beginSignIn()
    expect(m.armSignInCancel(abort)).toBe(true)
    expect(abort).not.toHaveBeenCalled()
  })

  it('runs the armed abort exactly once however often the wall cancels', async () => {
    const m = await import('./auth-sign-in-attempt')
    const abort = vi.fn()
    m.beginSignIn()
    expect(m.armSignInCancel(abort)).toBe(true)
    m.cancelSignIn()
    m.cancelSignIn()
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('runs the abort at once and refuses to arm when the cancel came before the server was up', async () => {
    const m = await import('./auth-sign-in-attempt')
    const abort = vi.fn()
    m.beginSignIn()
    m.cancelSignIn()
    expect(m.armSignInCancel(abort)).toBe(false)
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('does not run an abort after the attempt ended', async () => {
    const m = await import('./auth-sign-in-attempt')
    const abort = vi.fn()
    m.beginSignIn()
    expect(m.armSignInCancel(abort)).toBe(true)
    m.endSignIn()
    m.cancelSignIn()
    expect(abort).not.toHaveBeenCalled()
    expect(m.armSignInCancel(vi.fn())).toBe(false)
  })

  it('SignInCancelled is an Error with the message the wall shows', async () => {
    const m = await import('./auth-sign-in-attempt')
    const error = new m.SignInCancelled()
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('Sign-in was cancelled.')
  })
})
