import { describe, expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { AUTH_SIGN_IN_CANCEL_IPC } from '@shared/contracts/auth-sign-in-cancel'
import { registerSignInCancelIpc } from './sign-in-cancel-ipc'

function register() {
  const handlers = new Map<string, (event: unknown) => unknown>()
  const assertMainWindow = vi.fn((_event: IpcMainInvokeEvent) => undefined)
  const cancelSignIn = vi.fn()
  registerSignInCancelIpc({
    ipcMain: {
      handle: (channel: string, handler: (event: unknown) => unknown) => handlers.set(channel, handler)
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow,
    cancelSignIn
  })
  return { handlers, assertMainWindow, cancelSignIn }
}

describe('sign-in cancel IPC', () => {
  it('registers exactly the cancel channel', () => {
    expect([...register().handlers.keys()]).toEqual([AUTH_SIGN_IN_CANCEL_IPC.cancel])
  })

  it('checks the sender is the main window before it cancels', () => {
    const { handlers, assertMainWindow, cancelSignIn } = register()
    const event = {}
    handlers.get(AUTH_SIGN_IN_CANCEL_IPC.cancel)!(event)
    expect(assertMainWindow).toHaveBeenCalledWith(event)
    expect(cancelSignIn).toHaveBeenCalledTimes(1)
    expect(assertMainWindow.mock.invocationCallOrder[0]!).toBeLessThan(cancelSignIn.mock.invocationCallOrder[0]!)
  })

  it('does not cancel when the sender check throws', () => {
    const { handlers, assertMainWindow, cancelSignIn } = register()
    assertMainWindow.mockImplementation(() => {
      throw new Error('IPC denied')
    })
    expect(() => handlers.get(AUTH_SIGN_IN_CANCEL_IPC.cancel)!({})).toThrow('IPC denied')
    expect(cancelSignIn).not.toHaveBeenCalled()
  })
})
