import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { McpConnection } from '@shared/mcp-connections'
import { PIPEDREAM_OAUTH_MCP_ENDPOINT } from '@shared/pipedream-apps'
import { registerPipedreamConnectIpc } from './pipedream-connect-ipc'

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown> | unknown

function setup(overrides?: {
  requireAuth?: () => boolean
  denyIfLimited?: () => boolean
  initialConnections?: McpConnection[]
}) {
  const handlers = new Map<string, Handler>()
  let connections: McpConnection[] = [...(overrides?.initialConnections ?? [])]
  const assertMainWindow = vi.fn()
  const openExternal = vi.fn(async () => undefined)
  const auditLog = vi.fn()
  const connectApp = vi.fn()
  const cancelConnect = vi.fn()

  registerPipedreamConnectIpc({
    ipcMain: {
      handle: (channel: string, fn: Handler) => {
        handlers.set(channel, fn)
      }
    } as never,
    assertMainWindow,
    requireAuth: overrides?.requireAuth ?? (() => true),
    denyIfLimited: overrides?.denyIfLimited ?? (() => false),
    rateLimitMessage: 'Slow down.',
    getSettings: () => ({ mcpConnections: connections }),
    setSettings: (patch) => {
      connections = patch.mcpConnections
    },
    openExternal,
    auditLog,
    connectApp,
    cancelConnect,
    now: () => 123_456
  })

  return {
    handlers,
    getConnections: () => connections,
    assertMainWindow,
    openExternal,
    auditLog,
    connectApp,
    cancelConnect
  }
}

describe('registerPipedreamConnectIpc', () => {
  const fakeEvent = {} as IpcMainInvokeEvent

  it('connects an app, persists mcpConnections, and writes a content-free audit event', async () => {
    const ctx = setup()
    ctx.connectApp.mockResolvedValue({
      ok: true,
      appSlug: 'slack',
      apps: ['slack'],
      endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
      extraHeaders: { 'x-pd-app-slug': 'slack' },
      tools: ['slack-send-message'],
      openedUrl: 'https://mcp.pipedream.com/api/oauth/authorize?app=slack'
    })

    const res = await ctx.handlers.get(IPC.pipedreamConnectApp)!(fakeEvent, { appSlug: 'slack' })
    expect(ctx.assertMainWindow).toHaveBeenCalledWith(fakeEvent)
    expect(res).toEqual({
      ok: true,
      connection: {
        id: 'pipedream',
        kind: 'pipedream',
        label: 'Pipedream',
        endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
        connected: true,
        tools: ['slack-send-message'],
        extraHeaders: { 'x-pd-app-slug': 'slack' },
        pipedreamApps: ['slack'],
        lastSyncAt: 123_456
      },
      tools: ['slack-send-message'],
      openedUrl: 'https://mcp.pipedream.com/api/oauth/authorize?app=slack'
    })
    expect(ctx.getConnections()).toHaveLength(1)
    expect(ctx.auditLog).toHaveBeenCalledWith('mcp.pipedream.app_connected', {
      appSlug: 'slack',
      appsCount: 1,
      tools: 1
    })
  })

  it('enforces auth and rate limits before connecting', async () => {
    const unauth = setup({ requireAuth: () => false })
    const unauthRes = await unauth.handlers.get(IPC.pipedreamConnectApp)!(fakeEvent, { appSlug: 'slack' })
    expect(unauthRes).toEqual({ ok: false, error: 'Sign in with your Mantu account first.' })
    expect(unauth.connectApp).not.toHaveBeenCalled()

    const limited = setup({ denyIfLimited: () => true })
    const limitedRes = await limited.handlers.get(IPC.pipedreamConnectApp)!(fakeEvent, { appSlug: 'slack' })
    expect(limitedRes).toEqual({ ok: false, error: 'Slow down.' })
    expect(limited.connectApp).not.toHaveBeenCalled()
  })

  it('opens app account portal URLs safely and disconnects individual apps', async () => {
    const ctx = setup({
      initialConnections: [
        {
          id: 'pipedream',
          kind: 'pipedream',
          label: 'Pipedream',
          endpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
          connected: true,
          tools: ['slack-send-message', 'notion-create-page'],
          extraHeaders: { 'x-pd-app-slug': 'slack,notion' },
          pipedreamApps: ['slack', 'notion'],
          lastSyncAt: 100
        }
      ]
    })

    const opened = await ctx.handlers.get(IPC.pipedreamOpenAccount)!(fakeEvent, { appSlug: 'notion' })
    expect(opened).toEqual({ ok: true, openedUrl: 'https://mcp.pipedream.com/?app=notion' })
    expect(ctx.openExternal).toHaveBeenCalledWith('https://mcp.pipedream.com/?app=notion')

    const removed = await ctx.handlers.get(IPC.pipedreamDisconnectApp)!(fakeEvent, { appSlug: 'notion' })
    expect(removed).toEqual({
      ok: true,
      connection: expect.objectContaining({
        id: 'pipedream',
        pipedreamApps: ['slack'],
        extraHeaders: { 'x-pd-app-slug': 'slack' }
      })
    })
    expect(ctx.auditLog).toHaveBeenCalledWith('mcp.pipedream.app_disconnected', {
      appSlug: 'notion',
      appsCount: 1
    })

    const cancelled = await ctx.handlers.get(IPC.pipedreamCancelConnect)!(fakeEvent)
    expect(cancelled).toEqual({ ok: true })
    expect(ctx.cancelConnect).toHaveBeenCalledTimes(1)
  })
})
