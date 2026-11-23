import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { M365_IPC } from '@shared/m365'
import { registerM365Ipc } from './m365-ipc'

type Handler = (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>

const FAKE_TOKEN = 'eyJ-fake-access-token'

function setup(over: { signedIn?: boolean; mainWindow?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const account = {
    status: vi.fn(async () => ({ status: 'connected', grantedScopes: ['User.Read', 'Mail.Read'] })),
    connect: vi.fn(async (..._a: unknown[]) => ({ status: 'connected', grantedScopes: ['User.Read'] })),
    disconnect: vi.fn(async () => ({ status: 'not_connected', grantedScopes: [] }))
  }
  const adminConsentUrl = vi.fn((): string | null => 'https://login.microsoftonline.com/fake/v2.0/adminconsent?x=1')
  registerM365Ipc(
    { handle: (channel, handler) => void handlers.set(channel, handler as Handler) },
    {
      assertMainWindow: () => {
        if (over.mainWindow === false) throw new Error('not main window')
      },
      requireAuth: () => over.signedIn !== false,
      account: account as never,
      adminConsentUrl
    }
  )
  const call = (channel: string, raw?: unknown) =>
    (handlers.get(channel) as Handler)({ sender: { id: 7 } } as unknown as IpcMainInvokeEvent, raw)
  return { account, adminConsentUrl, call, handlers }
}

describe('M365 IPC', () => {
  it('registers exactly status, connect, disconnect and adminConsentUrl', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(Object.values(M365_IPC).sort())
    expect(Object.keys(M365_IPC).sort()).toEqual(['adminConsentUrl', 'connect', 'disconnect', 'status'])
  })

  it('every channel checks the main window first', async () => {
    const { call, account, adminConsentUrl } = setup({ mainWindow: false })
    for (const ch of Object.values(M365_IPC)) await expect(call(ch, {})).rejects.toThrow('not main window')
    expect(account.status).not.toHaveBeenCalled()
    expect(account.connect).not.toHaveBeenCalled()
    expect(account.disconnect).not.toHaveBeenCalled()
    expect(adminConsentUrl).not.toHaveBeenCalled()
  })

  it('every channel needs a signed-in owner', async () => {
    const { call, account, adminConsentUrl } = setup({ signedIn: false })
    for (const ch of Object.values(M365_IPC)) {
      expect(await call(ch, ch === M365_IPC.connect ? { sources: { mail: true } } : {})).toEqual({
        ok: false,
        error: 'auth_required'
      })
    }
    expect(account.status).not.toHaveBeenCalled()
    expect(account.connect).not.toHaveBeenCalled()
    expect(account.disconnect).not.toHaveBeenCalled()
    expect(adminConsentUrl).not.toHaveBeenCalled()
  })

  it('status returns the view; connect passes only the three boolean sources', async () => {
    const { call, account } = setup()
    expect(await call(M365_IPC.status)).toEqual({
      ok: true,
      view: { status: 'connected', grantedScopes: ['User.Read', 'Mail.Read'] }
    })
    await call(M365_IPC.connect, { sources: { mail: true, calendar: false, files: true } })
    expect(account.connect).toHaveBeenCalledWith({ mail: true, calendar: false, files: true })
    await call(M365_IPC.disconnect)
    expect(account.disconnect).toHaveBeenCalledTimes(1)
  })

  it('forwards the running-consent flag only when it is exactly true', async () => {
    const { call, account } = setup()
    account.status.mockResolvedValueOnce({ status: 'not_connected', grantedScopes: [], connecting: true } as never)
    expect(await call(M365_IPC.status)).toEqual({
      ok: true,
      view: { status: 'not_connected', grantedScopes: [], connecting: true }
    })
    account.status.mockResolvedValueOnce({ status: 'not_connected', grantedScopes: [], connecting: 'yes' } as never)
    expect(await call(M365_IPC.status)).toEqual({ ok: true, view: { status: 'not_connected', grantedScopes: [] } })
  })

  it('refuses sharePoint, unknown sources, scopes in the payload and extra keys (decision (c))', async () => {
    const { call, account } = setup()
    const bad = [
      { sources: { sharePoint: true } },
      { sources: { mail: 'yes' } },
      { sources: { mail: true }, scopes: ['Sites.Read.All'] },
      { sources: { mail: true, 'Files.Read.All': true } },
      {},
      { sources: { mail: true }, extra: 1 }
    ]
    for (const b of bad) expect(await call(M365_IPC.connect, b)).toEqual({ ok: false, error: 'invalid_input' })
    expect(await call(M365_IPC.status, { x: 1 })).toEqual({ ok: false, error: 'invalid_input' })
    expect(account.connect).not.toHaveBeenCalled()
  })

  it('adminConsentUrl returns the url, or a closed code when none is available', async () => {
    const { call, adminConsentUrl } = setup()
    expect(await call(M365_IPC.adminConsentUrl)).toEqual({
      ok: true,
      url: 'https://login.microsoftonline.com/fake/v2.0/adminconsent?x=1'
    })
    adminConsentUrl.mockReturnValueOnce(null)
    expect(await call(M365_IPC.adminConsentUrl)).toEqual({ ok: false, error: 'unavailable' })
  })

  it('responses carry no token: only whitelisted view fields are forwarded', async () => {
    const { call, account } = setup()
    account.status.mockResolvedValueOnce({
      status: 'connected',
      grantedScopes: ['Mail.Read', 'Sites.Read.All'],
      accessToken: FAKE_TOKEN,
      error: 'raw text with eyJ-fake',
      adminConsentUrl: 'https://evil.example/'
    } as never)
    const out = JSON.stringify(await call(M365_IPC.status))
    expect(out).not.toContain(FAKE_TOKEN)
    expect(out).not.toContain('accessToken')
    expect(out).not.toContain('Sites.Read.All')
    expect(out).not.toContain('raw text')
    expect(out).not.toContain('evil.example')
  })

  it('a thrown error is replaced by a generic code, never forwarded', async () => {
    const { call, account } = setup()
    account.status.mockRejectedValueOnce(new Error(`Bearer ${FAKE_TOKEN}`))
    const r = await call(M365_IPC.status)
    expect(r).toEqual({ ok: false, error: 'failed' })
    expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN)
  })
})
