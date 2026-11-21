import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_PIM_IPC } from '@shared/local-pim'

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent/user-data', isPackaged: false, once: vi.fn(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  webContents: {},
  shell: {},
  nativeImage: {},
  webFrameMain: { fromId: vi.fn(() => null) },
  net: { isOnline: () => true },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../auth', () => ({
  authStatus: vi.fn(() => ({ signedIn: false })),
  authSessionGeneration: vi.fn(() => 1),
  requireAuth: vi.fn(() => false)
}))
vi.mock('../lifecycle/memory-partition-wiring', () => ({ bootMainMemoryPartitions: vi.fn() }))
vi.mock('../logger', () => ({ auditLog: vi.fn(), mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../infra/storage/draft-transcript-write-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../infra/storage/draft-transcript-write-state')>()),
  onDraftMeetingFinalizing: vi.fn(() => () => undefined)
}))
vi.mock('../features/meeting-participant/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/meeting-participant/service')>()),
  bindStandDownToOwnerSession: vi.fn(() => () => undefined)
}))

import { createOwnerSessionWiring } from '../lifecycle/owner-session-wiring'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const source = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('local PIM is registered when the process boots', () => {
  it('index.ts keeps calling the owner-session registrar and does not grow a local-pim line', () => {
    const index = source('src/main/index.ts')
    const registrar = source('src/main/lifecycle/owner-session-wiring.ts')
    expect(index).toContain('createOwnerSessionWiring(')
    expect(index).not.toContain('registerLocalPimIpc')
    expect(index).not.toContain('local-pim')
    expect(registrar).toContain('registerLocalPimIpc')
  })

  it('createOwnerSessionWiring, which registerIpc calls, installs the read and the access request', async () => {
    const ipcMain = { handle: vi.fn(), on: vi.fn() }
    createOwnerSessionWiring({
      ipcMain,
      assertMainWindow: vi.fn(),
      currentInputSessionContext: () => ({ authSessionGeneration: 1, contextRevision: 3 }),
      privateView: () => false,
      translationProviderDeps: () => ({}) as never,
      listening: () => false
    })
    const channels = ipcMain.handle.mock.calls.map((call) => call[0])
    expect(channels).toContain(LOCAL_PIM_IPC.read)
    expect(channels).toContain(LOCAL_PIM_IPC.requestAccess)
    const read = ipcMain.handle.mock.calls.find((call) => call[0] === LOCAL_PIM_IPC.read)?.[1] as
      | ((event: unknown) => Promise<{ state: string; agenda: unknown[]; tasks: unknown[] }>)
      | undefined
    expect(read).toBeTypeOf('function')
    const snapshot = await read?.({})
    expect(snapshot?.state).toBe('off')
    expect(snapshot?.agenda).toEqual([])
    expect(snapshot?.tasks).toEqual([])
  })
})
