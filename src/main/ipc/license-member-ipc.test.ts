import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ load: vi.fn(async () => undefined), stored: vi.fn(() => null as object | null) }))
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {}, app: { getPath: () => '' }, safeStorage: {} }))
vi.mock('../license/device', () => ({ loadHardwareIdentity: h.load }))
vi.mock('../license/secret-store', () => ({ readLicenseCache: h.stored }))
vi.mock('./operator-reporting-ipc', () => ({ OPERATOR_STATUS_SIGNED_OUT: {} }))

import { IPC } from '@shared/ipc'
import { registerLicenseMemberIpc, type LicenseMemberIpcDeps } from './license-member-ipc'

const platform = process.platform
const order: string[] = []
const handlers = new Map<string, (event: unknown) => unknown>()
const register = (): void =>
  registerLicenseMemberIpc({
    ipcMain: { handle: (channel: string, run: (event: unknown) => unknown) => handlers.set(channel, run) },
    assertMainWindow: () => undefined,
    identitySnapshot: () => order.push('identity')
  } as unknown as LicenseMemberIpcDeps)

describe('the serial number is read only when something needs it', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    order.length = 0
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  })
  afterEach(() => Object.defineProperty(process, 'platform', { value: platform, configurable: true }))

  it('starts no PowerShell at launch without a stored licence', () => {
    register()
    expect(h.load).not.toHaveBeenCalled()
  })

  it('reads it ahead when a stored licence will ask for it', () => {
    h.stored.mockReturnValueOnce({ jws: 'stored' })
    register()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('Settings waits for the read before it asks for the identity', async () => {
    register()
    h.load.mockImplementationOnce(async () => void order.push('read'))
    await handlers.get(IPC.identitySnapshot)!({})
    expect(order).toEqual(['read', 'identity'])
  })
})
