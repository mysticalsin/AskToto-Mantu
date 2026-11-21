import { describe, expect, it } from 'vitest'
import { LOCAL_PIM_IPC } from '@shared/local-pim'
import { registerLocalPimIpc } from './ipc'
import type { LocalPimExec } from './read'

function host() {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const calls: string[] = []
  const exec: LocalPimExec = async (command) => {
    calls.push(command.args.join('\n'))
    return { ok: true, stdout: '{"k":"status","v":"missing"}\n{"k":"end"}', stderr: '', timedOut: false }
  }
  return {
    calls,
    exec,
    ipc: {
      handle(channel: string, fn: (event: unknown, payload?: unknown) => Promise<unknown>) {
        handlers.set(channel, fn)
      }
    },
    invoke(channel: string, event: unknown, payload?: unknown) {
      const fn = handlers.get(channel)
      if (!fn) throw new Error(`missing ${channel}`)
      return fn(event, payload)
    }
  }
}

describe('registerLocalPimIpc', () => {
  it('checks the sender and does not read while the toggle is off', async () => {
    const { ipc, invoke, exec, calls } = host()
    let checks = 0
    registerLocalPimIpc(ipc, {
      assertMainWindow: () => {
        checks += 1
      },
      enabled: () => false,
      platform: 'darwin',
      exec
    })
    const snapshot = await invoke(LOCAL_PIM_IPC.read, { sender: { id: 1 } })
    expect(checks).toBe(1)
    expect(calls).toEqual([])
    expect(snapshot).toMatchObject({ state: 'off' })
  })

  it('does not read when the sender is not the main window', async () => {
    const { ipc, invoke, exec, calls } = host()
    registerLocalPimIpc(ipc, {
      assertMainWindow: () => {
        throw new Error('foreign')
      },
      enabled: () => true,
      platform: 'darwin',
      exec
    })
    await expect(invoke(LOCAL_PIM_IPC.read, {})).rejects.toThrow('foreign')
    expect(calls).toEqual([])
  })

  it('refuses an access request while the toggle is off', async () => {
    const { ipc, invoke, exec, calls } = host()
    registerLocalPimIpc(ipc, {
      assertMainWindow: () => undefined,
      enabled: () => false,
      platform: 'darwin',
      exec
    })
    const access = await invoke(LOCAL_PIM_IPC.requestAccess, {}, { confirmed: true })
    expect(access).toEqual({ agenda: 'denied', tasks: 'denied' })
    expect(calls).toEqual([])
  })

  it('refuses an access request that the person did not confirm', async () => {
    const { ipc, invoke, exec, calls } = host()
    registerLocalPimIpc(ipc, {
      assertMainWindow: () => undefined,
      enabled: () => true,
      platform: 'darwin',
      exec
    })
    const access = await invoke(LOCAL_PIM_IPC.requestAccess, {}, { confirmed: false })
    expect(access).toEqual({ agenda: 'denied', tasks: 'denied' })
    expect(calls).toEqual([])
  })
})
