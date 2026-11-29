import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { ODOO_HUB_CATALOG, ODOO_MCP_IPC, type OdooPublicStatus } from '@shared/odoo-mcp'
import { registerOdooMcpIpc } from './odoo-mcp-ipc'

const SECRET = 'super-secret-odoo-key'

type Handler = (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>

function setup(over: { signedIn?: boolean; mainWindow?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const disconnected: OdooPublicStatus = { connected: false }
  const connected: OdooPublicStatus = {
    connected: true,
    host: 'mycompany.example.com',
    database: 'mycompany',
    login: 'demo',
    uid: 7
  }
  const hub = {
    catalog: vi.fn(() => ODOO_HUB_CATALOG),
    status: vi.fn(() => disconnected),
    test: vi.fn(async () => ({ ok: true as const, uid: 7 })),
    connect: vi.fn(async () => ({ ok: true as const, status: connected })),
    disconnect: vi.fn(() => ({ ok: true as const, status: disconnected })),
    call: vi.fn(async () => ({ ok: true as const, result: [] as unknown }))
  }
  registerOdooMcpIpc(
    { handle: (channel, handler) => void handlers.set(channel, handler as Handler) },
    {
      assertMainWindow: () => {
        if (over.mainWindow === false) throw new Error('not main window')
      },
      requireAuth: () => over.signedIn !== false,
      hub
    }
  )
  const call = (channel: string, raw?: unknown, senderId = 41) =>
    (handlers.get(channel) as Handler)({ sender: { id: senderId } } as unknown as IpcMainInvokeEvent, raw)
  return { hub, call, handlers }
}

const connectInput = {
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: SECRET
}

describe('odoo MCP IPC', () => {
  it('registers the hub channels and refuses a sender that is not the main window', async () => {
    const { handlers, call } = setup({ mainWindow: false })
    expect([...handlers.keys()].sort()).toEqual(Object.values(ODOO_MCP_IPC).sort())
    await expect(call(ODOO_MCP_IPC.catalog)).rejects.toThrow('not main window')
  })

  it('requires a signed-in user and does not forward an exception or an extra field', async () => {
    const signedOut = setup({ signedIn: false })
    expect(await signedOut.call(ODOO_MCP_IPC.status)).toEqual({
      ok: false,
      error: { code: 'auth_required', message: 'Sign in with your Mantu account first.' }
    })
    expect(signedOut.hub.status).not.toHaveBeenCalled()

    const { hub, call } = setup()
    expect(await call(ODOO_MCP_IPC.connect, { ...connectInput, token: SECRET })).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'That connection could not be read.' }
    })
    expect(hub.connect).not.toHaveBeenCalled()
    expect(await call(ODOO_MCP_IPC.catalog, { url: 'https://evil.example' })).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'That connection could not be read.' }
    })

    hub.call.mockRejectedValue(new Error(`explode ${SECRET}`))
    const failed = await call(ODOO_MCP_IPC.call, { opId: 'odoo.common.version' })
    expect(failed).toEqual({ ok: false, error: { code: 'call_failed', message: 'The Odoo call failed.' } })
    expect(JSON.stringify(failed)).not.toContain(SECRET)
  })

  it('passes the sender id into a call and never the renderer-supplied owner id', async () => {
    const { hub, call } = setup()
    await call(
      ODOO_MCP_IPC.call,
      { opId: 'odoo.object.create', args: { model: 'res.partner' }, ownerWebContentsId: 9 },
      41
    )
    expect(hub.call).toHaveBeenCalledWith({
      opId: 'odoo.object.create',
      args: { model: 'res.partner' },
      ownerWebContentsId: 41
    })
  })
})
