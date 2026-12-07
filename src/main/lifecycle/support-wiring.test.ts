import { describe, expect, it, vi } from 'vitest'
import { FEEDBACK_IPC } from '@shared/feedback-ipc'

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => `/tmp/${name}`,
    getVersion: () => '9.9.9',
    isPackaged: false
  },
  shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
}))
vi.mock('../ipc/export-ipc', () => ({ registerExportIpc: vi.fn() }))
vi.mock('../ipc/feedback-ipc', () => ({ registerFeedbackIpc: vi.fn() }))
vi.mock('../operator-ingest', () => ({
  operatorAskTransport: () => ({ url: 'https://operator.example', secret: 's' })
}))
vi.mock('../license', () => ({ getDurableMachineId: () => 'machine-1' }))
vi.mock('../store', () => ({
  getSettings: () => ({ operatorEnrollState: 'enrolled' }),
  encryptionAvailable: () => true
}))
vi.mock('../secrets', () => ({
  encryptSecret: (value: string) => Buffer.from(value),
  decryptSecret: (value: Buffer) => Buffer.from(value).toString()
}))
vi.mock('../operator-hmac-sign', () => ({ hashOperatorId: (value: string) => `hash:${value}` }))

import { registerExportIpc } from '../ipc/export-ipc'
import { registerFeedbackIpc } from '../ipc/feedback-ipc'
import { drainFeedbackOnHeartbeat, noteBootEarlyDeath, registerSupportIpc } from './support-wiring'

describe('support wiring', () => {
  it('registers export and feedback and opens the reporter on the overlay', () => {
    const send = vi.fn()
    const overlay = () => ({ isDestroyed: () => false, webContents: { send } })
    const ipcMain = { handle: vi.fn() }
    const assertMainWindow = vi.fn()
    const requireAuth = () => true
    const exporter = { exportDirectory: vi.fn(), exportFile: vi.fn() }
    const receiptLogPath = () => '/tmp/receipts'
    const audit = vi.fn()
    const { openReporter } = registerSupportIpc({
      ipcMain: ipcMain as never,
      assertMainWindow,
      requireAuth,
      exporter: exporter as never,
      receiptLogPath,
      audit,
      overlay: overlay as never,
      priorShutdown: () => 'clean',
      captureActive: () => false
    })
    expect(registerExportIpc).toHaveBeenCalledWith(
      expect.objectContaining({ ipcMain, assertMainWindow, requireAuth, exporter, receiptLogPath, audit })
    )
    const exportDeps = vi.mocked(registerExportIpc).mock.calls[0][0]
    expect(exportDeps.downloadsPath()).toBe('/tmp/downloads')
    expect(exportDeps.userDataPath()).toBe('/tmp/userData')
    expect(exportDeps.appInfo()).toMatchObject({ version: '9.9.9', platform: process.platform })
    expect(registerFeedbackIpc).toHaveBeenCalled()
    openReporter()
    expect(send).toHaveBeenCalledWith(FEEDBACK_IPC.open, {})
    const death = noteBootEarlyDeath({ consecutive: 2 })
    expect(death).toEqual({ consecutive: 2 })
  })

  it('drains the outbox after a successful heartbeat and waits when the beat failed', async () => {
    const drain = vi.fn(async () => {})
    vi.mocked(registerFeedbackIpc).mockReturnValue({ drain })
    const ipcMain = { handle: vi.fn() }
    registerSupportIpc({
      ipcMain: ipcMain as never,
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      exporter: { exportDirectory: vi.fn(), exportFile: vi.fn() } as never,
      receiptLogPath: () => '/tmp/receipts',
      audit: vi.fn(),
      overlay: (() => null) as never,
      priorShutdown: () => 'unclean',
      captureActive: () => false
    })
    await drainFeedbackOnHeartbeat({ ok: false })
    expect(drain).not.toHaveBeenCalled()
    await drainFeedbackOnHeartbeat({ ok: true })
    expect(drain).toHaveBeenCalledOnce()
  })

  it('strips a Windows verbatim prefix before ShellExecute and leaves short and device paths', async () => {
    const { shell } = await import('electron')
    vi.mocked(registerExportIpc).mockClear()
    vi.mocked(shell.openPath).mockClear()
    vi.mocked(shell.showItemInFolder).mockClear()
    registerSupportIpc({
      ipcMain: { handle: vi.fn() } as never,
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      exporter: { exportDirectory: vi.fn(), exportFile: vi.fn() } as never,
      receiptLogPath: () => '/tmp/receipts',
      audit: vi.fn(),
      overlay: (() => null) as never,
      priorShutdown: () => 'unknown',
      captureActive: () => false
    })
    const exportDeps = vi.mocked(registerExportIpc).mock.calls.at(-1)?.[0]
    expect(exportDeps).toBeDefined()
    const drive = `\\\\?\\C:\\${'a'.repeat(160)}`
    await exportDeps!.openPath(drive)
    expect(shell.openPath).toHaveBeenCalledWith(drive.slice('\\\\?\\'.length))
    const unc = `\\\\?\\UNC\\server\\share\\${'u'.repeat(140)}`
    exportDeps!.showItemInFolder(unc)
    expect(shell.showItemInFolder).toHaveBeenCalledWith(`\\\\${unc.slice('\\\\?\\UNC\\'.length)}`)
    await exportDeps!.openPath('\\\\.\\C:\\device')
    expect(shell.openPath).toHaveBeenCalledWith('\\\\.\\C:\\device')
    await exportDeps!.openPath('C:\\short')
    expect(shell.openPath).toHaveBeenCalledWith('C:\\short')
  })

  it('forwards captureActive so the crash offer can stay hidden during Listen or dictation', () => {
    const captureActive = () => false
    vi.mocked(registerFeedbackIpc).mockClear()
    registerSupportIpc({
      ipcMain: { handle: vi.fn() } as never,
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      exporter: { exportDirectory: vi.fn(), exportFile: vi.fn() } as never,
      receiptLogPath: () => '/tmp/receipts',
      audit: vi.fn(),
      overlay: (() => null) as never,
      priorShutdown: () => 'unclean',
      captureActive
    })
    expect(registerFeedbackIpc).toHaveBeenCalledWith(expect.objectContaining({ captureActive }))
  })
})
