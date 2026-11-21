import { describe, expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { registerCompanyKeyIpc, type CompanyKeyIpcDependencies } from './company-key-ipc'

type Handler = (
  event: IpcMainInvokeEvent,
  payload?: unknown
) => Promise<Record<string, unknown>> | Record<string, unknown>

function setup(over: Partial<CompanyKeyIpcDependencies> = {}) {
  const handlers = new Map<string, Handler>()
  const deps = {
    ipcMain: {
      handle: (channel: string, handler: unknown) => {
        handlers.set(channel, handler as Handler)
      }
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow: vi.fn(),
    requireAuth: vi.fn(() => true),
    hasKeysMap: vi.fn(() => ({ dust: false })),
    setApiKey: vi.fn(),
    retireDustOAuthSession: vi.fn(),
    resetProviderHealth: vi.fn(),
    resetHeadroom: vi.fn(),
    auditLog: vi.fn(),
    ...over
  } satisfies CompanyKeyIpcDependencies
  registerCompanyKeyIpc(deps)
  const call = (channel: string, payload?: unknown) => handlers.get(channel)!({} as IpcMainInvokeEvent, payload)
  return { deps, call }
}

describe('the company key handlers', () => {
  it('refuses a personal provider key without storing or auditing it', async () => {
    const { deps, call } = setup()
    const result = await call(IPC.setApiKey, { provider: 'openai', key: 'sk-personal' })
    expect(result.ok).toBe(false)
    expect(String(result.error)).toMatch(/company account/)
    expect(deps.setApiKey).not.toHaveBeenCalled()
    expect(deps.auditLog).not.toHaveBeenCalled()
  })

  it('refuses a Cloudflare key too', async () => {
    const { deps, call } = setup()
    expect((await call(IPC.setApiKey, { provider: 'cloudflare', key: 'cf' })).ok).toBe(false)
    expect(deps.setApiKey).not.toHaveBeenCalled()
  })

  it('still saves the Dust workspace token and resets its health', async () => {
    const { deps, call } = setup()
    const result = await call(IPC.setApiKey, { provider: 'dust', key: 'dust-token' })
    expect(result.ok).toBeUndefined()
    expect(deps.setApiKey).toHaveBeenCalledWith('dust', 'dust-token')
    expect(deps.retireDustOAuthSession).toHaveBeenCalledTimes(1)
    expect(deps.resetProviderHealth).toHaveBeenCalledWith('dust')
    expect(deps.auditLog).toHaveBeenCalledWith('key.set', { provider: 'dust' })
  })

  it('writes nothing for a caller that is not signed in', async () => {
    const { deps, call } = setup({ requireAuth: vi.fn(() => false) })
    await call(IPC.setApiKey, { provider: 'dust', key: 'dust-token' })
    expect(deps.setApiKey).not.toHaveBeenCalled()
  })

  it('refuses the shipped-key restore and never opens the Cloudflare login', async () => {
    const { deps, call } = setup()
    expect((await call(IPC.restoreEmbeddedCloudflareKey)).ok).toBe(false)
    expect((await call(IPC.cloudflareConnect)).ok).toBe(false)
    expect(deps.setApiKey).not.toHaveBeenCalled()
    expect(deps.assertMainWindow).toHaveBeenCalledTimes(2)
  })

  it('asks the restore for sign-in first, like every credential write', async () => {
    const { call } = setup({ requireAuth: vi.fn(() => false) })
    expect(await call(IPC.restoreEmbeddedCloudflareKey)).toMatchObject({ ok: false, error: 'Unlock Metis first.' })
  })
})
