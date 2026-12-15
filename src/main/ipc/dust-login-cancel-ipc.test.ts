import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { readModuleSource } from '../../test-helpers/module-source'
import { registerDustLoginCancelIpc } from './dust-login-cancel-ipc'

function setup(gate: () => void = () => undefined) {
  const handlers = new Map<string, (e: unknown) => unknown>()
  const order: string[] = []
  const assertMainWindow = vi.fn(() => {
    order.push('assert')
    gate()
  })
  const cancel = vi.fn(() => void order.push('cancel'))
  registerDustLoginCancelIpc({
    ipcMain: { handle: (c, fn) => void handlers.set(c, fn as never) },
    assertMainWindow,
    cancel
  })
  return { handlers, order, cancel }
}

describe('dust login cancel IPC', () => {
  it('asserts the main window, then cancels once', () => {
    const { handlers, order, cancel } = setup()
    handlers.get(IPC.dustLoginCancel)?.({})
    expect(order).toEqual(['assert', 'cancel'])
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('does not cancel when the sender is not the main window', () => {
    const { handlers, cancel } = setup(() => {
      throw new Error('not main window')
    })
    expect(() => handlers.get(IPC.dustLoginCancel)?.({})).toThrow('not main window')
    expect(cancel).not.toHaveBeenCalled()
  })

  it('main process cancels Dust login and restores the onboarding window from browser handoff', () => {
    const main = readModuleSource(__dirname, '../index').text
    const match = main.match(/registerDustLoginCancelIpc\(\{[\s\S]*?\}\)/)
    expect(match?.[0]).toContain('cancelDustDeviceLogin()')
    expect(match?.[0]).toContain('onboardingWindowMode.restoreFromBrowserHandoff()')
  })
})
