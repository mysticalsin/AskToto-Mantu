import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CONFIRM_IPC } from '@shared/connector-confirm'
import { readModuleSource } from '../test-helpers/module-source'

const invoked: Array<[string, unknown]> = []
const listened: string[] = []
let exposed: { key: string; api: Record<string, (...args: unknown[]) => unknown> } | null = null
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: Record<string, (...args: unknown[]) => unknown>) => (exposed = { key, api })
  },
  ipcRenderer: {
    invoke: (channel: string, payload: unknown) => {
      invoked.push([channel, payload])
      return Promise.resolve(null)
    },
    on: (channel: string) => listened.push(channel),
    removeListener: vi.fn()
  }
}))

const DECISION = { proposalId: 'a'.repeat(32), nonce: 'b'.repeat(64), argsHash: 'c'.repeat(64), confirm: false }

/** G97 (S-04): the confirm window's preload literal channels are the shared contract's (see its note on chunks). */
describe('confirm window preload', () => {
  it('exposes metisConfirm with only the card actions, on exactly the connector confirm channels', async () => {
    await import('./confirm-window')
    expect(exposed?.key).toBe('metisConfirm')
    const api = exposed?.api ?? {}
    expect(Object.keys(api).sort()).toEqual(['cancel', 'current', 'decide', 'onChanged'])
    await api.current()
    await api.decide(DECISION)
    await api.cancel({ proposalId: DECISION.proposalId, nonce: DECISION.nonce })
    ;(api.onChanged as (l: () => void) => () => void)(() => {})
    expect(invoked.map(([c]) => c)).toEqual([
      CONNECTOR_CONFIRM_IPC.current,
      CONNECTOR_CONFIRM_IPC.decide,
      CONNECTOR_CONFIRM_IPC.cancel
    ])
    expect(listened).toEqual([CONNECTOR_CONFIRM_IPC.state])
  })

  it('has no value import that would split a preload chunk', () => {
    const src = readModuleSource(__dirname, './confirm-window').text
    const imports = [...src.matchAll(/^import\s+(?!type\b)[^\n]*from\s+'([^']+)'/gm)].map((m) => m[1])
    expect(imports).toEqual(['electron'])
  })

  it('the overlay preload no longer carries any connector confirm channel', () => {
    for (const module of ['./feature-apis', './index']) {
      const src = readModuleSource(__dirname, module).text
      for (const channel of Object.values(CONNECTOR_CONFIRM_IPC)) expect(src, module).not.toContain(channel)
      expect(src, module).not.toMatch(/connector-confirm'/)
    }
  })
})
