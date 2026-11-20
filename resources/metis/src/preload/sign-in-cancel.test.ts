import { describe, expect, it, vi } from 'vitest'
import { AUTH_SIGN_IN_CANCEL_IPC } from '../shared/contracts/auth-sign-in-cancel'
import { createSignInCancelPreloadApi } from './sign-in-cancel'

describe('sign-in cancel preload bridge', () => {
  it('invokes the cancel channel with no payload', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined)
    const api = createSignInCancelPreloadApi({ invoke } as never)
    await expect(api.cancelSignIn()).resolves.toBeUndefined()
    expect(invoke.mock.calls).toEqual([[AUTH_SIGN_IN_CANCEL_IPC.cancel]])
  })
})
