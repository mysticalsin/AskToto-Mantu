/**
 * SEC-212 W10: optional-component install/remove, the explicit local-model download and the Dust CLI keychain
 * probe all sit behind sign-in, not only behind the main-window sender check.
 *
 * Deliberate signed-out exception: `speechPackState` is a read-only snapshot the onboarding scene needs before
 * the user has signed in; it installs and removes nothing. That exception is pinned below.
 */
import { describe, expect, it, vi } from 'vitest'
import { COMPONENT_OFFLOAD_IPC } from '@shared/component-offload'
import { IPC } from '@shared/ipc'
import { registerComponentOffloadIpc } from './component-offload-ipc'
import { registerExplicitLocalModelEnsure } from './local-model-provisioning'
import { registerSpeechPackIpc } from './speech-pack-ipc'

type IpcEvent = Electron.IpcMainInvokeEvent
type Listener = (event: IpcEvent, request?: unknown) => unknown

function makeIpc() {
  const handlers = new Map<string, Listener>()
  const ipcMain = {
    handle: vi.fn((channel: string, listener: Listener) => handlers.set(channel, listener)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel))
  }
  return { ipcMain: ipcMain as unknown as Pick<Electron.IpcMain, 'handle' | 'removeHandler'>, handlers }
}
const event = {} as IpcEvent

describe('speech-pack IPC (W10)', () => {
  function setup(signedIn: boolean) {
    const { ipcMain, handlers } = makeIpc()
    const service = {
      snapshot: vi.fn(async () => ({ status: 'ready' })),
      action: vi.fn(async () => ({ ok: true })),
      planPreview: vi.fn(async () => ({ ok: true })),
      installWithPlan: vi.fn(async () => ({ ok: true })),
      subscribe: vi.fn(() => vi.fn())
    }
    const backupAction = vi.fn(async () => null)
    registerSpeechPackIpc({
      ipcMain,
      assertMainWindow: vi.fn(),
      requireAuth: () => signedIn,
      sendProgress: vi.fn(),
      service: service as never,
      backupAction
    })
    return { handlers, service, backupAction }
  }

  it('signed out: action, plan preview and install refuse without touching the service', async () => {
    const { handlers, service, backupAction } = setup(false)
    const refused = { ok: false, reason: 'unavailable' }
    expect(await handlers.get(IPC.speechPackAction)?.(event, { action: 'backup-retry' })).toEqual(refused)
    expect(await handlers.get(IPC.speechPackPlanPreview)?.(event, {})).toEqual(refused)
    expect(await handlers.get(IPC.speechPackInstallWithPlan)?.(event, {})).toEqual(refused)
    expect(service.action).not.toHaveBeenCalled()
    expect(service.planPreview).not.toHaveBeenCalled()
    expect(service.installWithPlan).not.toHaveBeenCalled()
    expect(backupAction).not.toHaveBeenCalled()
  })

  it('signed out: the read-only snapshot stays available to onboarding (pinned exception)', async () => {
    const { handlers, service } = setup(false)
    await expect(handlers.get(IPC.speechPackState)?.(event)).resolves.toEqual({ status: 'ready' })
    expect(service.snapshot).toHaveBeenCalledOnce()
  })

  it('signed in: the mutating handlers reach the service', async () => {
    const { handlers, service } = setup(true)
    await handlers.get(IPC.speechPackAction)?.(event, { a: 1 })
    await handlers.get(IPC.speechPackPlanPreview)?.(event, { b: 1 })
    await handlers.get(IPC.speechPackInstallWithPlan)?.(event, { c: 1 })
    expect(service.action).toHaveBeenCalledWith({ a: 1 })
    expect(service.planPreview).toHaveBeenCalledWith({ b: 1 })
    expect(service.installWithPlan).toHaveBeenCalledWith({ c: 1 })
  })
})

describe('component-offload IPC (W10)', () => {
  function setup(signedIn: boolean) {
    const { ipcMain, handlers } = makeIpc()
    const service = {
      preview: vi.fn(async () => ({ ok: true })),
      confirm: vi.fn(async () => ({ ok: true })),
      receipts: vi.fn(async () => [{ id: 'r' }])
    }
    registerComponentOffloadIpc({
      ipcMain,
      assertMainWindow: vi.fn(),
      requireAuth: () => signedIn,
      service: service as never
    })
    return { handlers, service }
  }

  it('signed out: nothing is previewed, removed or listed', async () => {
    const { handlers, service } = setup(false)
    const refused = { ok: false, reason: 'failed' }
    expect(await handlers.get(COMPONENT_OFFLOAD_IPC.preview)?.(event, { componentId: 'whisper' })).toEqual(refused)
    expect(await handlers.get(COMPONENT_OFFLOAD_IPC.confirm)?.(event, { planId: 'x' })).toEqual(refused)
    expect(await handlers.get(COMPONENT_OFFLOAD_IPC.receipts)?.(event)).toEqual([])
    expect(service.preview).not.toHaveBeenCalled()
    expect(service.confirm).not.toHaveBeenCalled()
    expect(service.receipts).not.toHaveBeenCalled()
  })

  it('signed in: calls reach the service', async () => {
    const { handlers, service } = setup(true)
    await handlers.get(COMPONENT_OFFLOAD_IPC.confirm)?.(event, { planId: 'x' })
    expect(service.confirm).toHaveBeenCalledWith({ planId: 'x' })
  })
})

describe('explicit local-model ensure (W10)', () => {
  it('signed out: refuses before runtime admission or any download', async () => {
    let handler: Listener | undefined
    const runtimeAvailable = vi.fn(async () => true)
    const ensure = vi.fn(async () => true)
    registerExplicitLocalModelEnsure({
      ipcMain: { handle: (_c: string, l: Listener) => void (handler = l) } as never,
      assertMainWindow: vi.fn(),
      requireAuth: () => false,
      runtimeAvailable,
      captureActive: () => false,
      captureIdentity: () => 'c',
      localModelIdentity: () => 'm',
      currentModelPolicyIdentity: () => 'p',
      readSettings: vi.fn(async () => {
        throw new Error('must not be read')
      }),
      ensure,
      onReady: vi.fn(),
      onFailure: vi.fn()
    })
    await expect(handler?.(event)).resolves.toEqual({ ok: false })
    expect(runtimeAvailable).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
  })
})
