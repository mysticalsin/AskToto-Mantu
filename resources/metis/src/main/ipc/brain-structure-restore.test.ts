import type { IpcMainInvokeEvent } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAIN_STRUCTURE_IPC, type BrainStructureView } from '@shared/brain-structure'
import type { Settings } from '@shared/ipc'

const mocks = vi.hoisted(() => ({
  foundationStatus: vi.fn(),
  startReorganize: vi.fn(),
  startRestore: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('../brain/foundation/maintain', () => mocks)

import { registerBrainStructureIpc } from './brain-structure-ipc'

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<BrainStructureView>

function register(requireAuth: () => boolean = () => true, assertMainWindow: () => void = () => undefined): Handler {
  const handlers = new Map<string, Handler>()
  registerBrainStructureIpc({
    ipcMain: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as Handler)
      }
    },
    assertMainWindow,
    assertBrainReader: () => undefined,
    requireAuth,
    settings: () => ({ meetingsFolder: '/tmp/meetings' }) as Settings
  })
  const handler = handlers.get(BRAIN_STRUCTURE_IPC)
  if (!handler) throw new Error('missing handler')
  return handler
}

beforeEach(() => {
  mocks.foundationStatus.mockReset()
  mocks.startReorganize.mockReset()
  mocks.startRestore.mockReset()
})

describe('brain structure IPC waits for the layout job', () => {
  it('does not report restore success before the job settles', async () => {
    let release: (view: BrainStructureView) => void = () => undefined
    const job = new Promise<BrainStructureView>((resolve) => {
      release = resolve
    })
    mocks.startRestore.mockReturnValue(job)
    const handler = register()
    const pending = handler({} as IpcMainInvokeEvent, { op: 'restore' })
    const raced = await Promise.race([
      pending.then((view) => ({ state: 'settled' as const, view })),
      new Promise<{ state: 'pending' }>((resolve) => setTimeout(() => resolve({ state: 'pending' }), 40))
    ])
    expect(raced.state).toBe('pending')
    const failure: BrainStructureView = {
      ok: false,
      error: 'failed',
      line: 'Could not restore the previous layout.',
      items: [],
      progress: ''
    }
    release(failure)
    await expect(pending).resolves.toEqual(failure)
  })

  it('does not report reorganize success before the job settles', async () => {
    let release: (view: BrainStructureView) => void = () => undefined
    const job = new Promise<BrainStructureView>((resolve) => {
      release = resolve
    })
    mocks.startReorganize.mockReturnValue(job)
    const handler = register()
    const pending = handler({} as IpcMainInvokeEvent, { op: 'reorganize' })
    const raced = await Promise.race([
      pending.then(() => 'settled'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 40))
    ])
    expect(raced).toBe('pending')
    const failure: BrainStructureView = {
      ok: false,
      error: 'conflict',
      line: 'Could not reorganize the brain. The layout may be incomplete.',
      items: [],
      progress: ''
    }
    release(failure)
    await expect(pending).resolves.toEqual(failure)
  })

  it('turns a rejected job into an incomplete layout line without the error text', async () => {
    mocks.startRestore.mockRejectedValue(new Error('secret /home/person/Meetings/private.md'))
    mocks.startReorganize.mockRejectedValue(new Error('secret /home/person/Meetings/private.md'))
    const handler = register()
    const restored = await handler({} as IpcMainInvokeEvent, { op: 'restore' })
    const reorganized = await handler({} as IpcMainInvokeEvent, { op: 'reorganize' })
    expect(restored.ok).toBe(false)
    expect(restored.line).toBe('Could not restore the previous layout. The layout may be incomplete.')
    expect(reorganized.line).toBe('Could not reorganize the brain. The layout may be incomplete.')
    expect(JSON.stringify({ restored, reorganized })).not.toContain('secret')
    expect(JSON.stringify({ restored, reorganized })).not.toContain('/home')
  })

  it('does not start a job when the window or the session is refused', async () => {
    const denied = register(
      () => true,
      () => {
        throw new Error('denied')
      }
    )
    await expect(denied({} as IpcMainInvokeEvent, { op: 'restore' })).rejects.toThrow('denied')
    const signedOut = register(() => false)
    await expect(signedOut({} as IpcMainInvokeEvent, { op: 'restore' })).resolves.toMatchObject({
      ok: false,
      error: 'signed-out'
    })
    const invalid = register()
    await expect(invalid({} as IpcMainInvokeEvent, null)).resolves.toMatchObject({ ok: false, error: 'invalid' })
    await expect(invalid({} as IpcMainInvokeEvent, { op: 'drop' })).resolves.toMatchObject({
      ok: false,
      error: 'invalid'
    })
    expect(mocks.startRestore).not.toHaveBeenCalled()
    expect(mocks.startReorganize).not.toHaveBeenCalled()
  })
})
