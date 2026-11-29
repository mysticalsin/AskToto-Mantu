import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

const scan = vi.hoisted(() => ({
  onEnter: (): void => {},
  hold: Promise.resolve() as Promise<void>
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/feedback-ipc', getVersion: () => '9.9.9', isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => Buffer.from(value).toString()
  },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 640, height: 480 }),
      resize: function resize(this: { getSize(): { width: number; height: number } }) {
        return this
      },
      toJPEG: () => Buffer.from('jpeg-bytes')
    })
  }
}))

vi.mock('../features/feedback/crash-offer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/feedback/crash-offer')>()
  return {
    ...actual,
    crashOffer: async (input: Parameters<typeof actual.crashOffer>[0]) => {
      const hold = scan.hold
      scan.onEnter()
      await new Promise((resolve) => setTimeout(resolve, 100))
      await hold
      return actual.crashOffer(input)
    }
  }
})

import { FEEDBACK_IPC } from '@shared/feedback-ipc'
import { FEEDBACK_CRASH_ACK } from '../features/feedback/crash-offer'
import { registerFeedbackIpc } from './feedback-ipc'

const dirs: string[] = []

beforeEach(() => {
  scan.onEnter = () => {}
  scan.hold = Promise.resolve()
})

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type Handler = (event: IpcMainInvokeEvent) => Promise<Record<string, unknown>>

async function harness(captureActive: () => boolean) {
  const userData = await mkdtemp(join(tmpdir(), 'feedback-race-'))
  dirs.push(userData)
  await writeFile(join(userData, 'crash-1.log'), 'trace', { mode: 0o600 })
  const handlers = new Map<string, Handler>()
  registerFeedbackIpc({
    ipcMain: { handle: (channel: string, handler: unknown) => handlers.set(channel, handler as Handler) },
    assertMainWindow: () => {},
    requireAuth: () => true,
    overlay: () => null,
    userDataPath: () => userData,
    downloadsPath: () => userData,
    appInfo: () => ({ version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64' }),
    osVersion: () => 'test-os',
    priorShutdown: () => 'unclean',
    earlyDeath: () => null,
    captureActive,
    exporter: { exportDirectory: async () => ({ ok: false as const, cancelled: true }) } as never,
    audit: () => {},
    transport: () => null,
    deviceId: () => null,
    enrollState: () => 'unenrolled'
  })
  const event = {} as IpcMainInvokeEvent
  return {
    userData,
    call: () => handlers.get(FEEDBACK_IPC.crashOffer)!(event)
  }
}

async function expectNoAck(userData: string): Promise<void> {
  await expect(readFile(join(userData, FEEDBACK_CRASH_ACK), 'utf8')).rejects.toThrow()
}

describe('feedback crash offer during an in-flight scan', () => {
  it('hides the offer when capture starts during the scan, and still offers when the scan stays idle', async () => {
    let active = false
    let releaseEntered: () => void = () => {}
    const entered = new Promise<void>((resolve) => {
      releaseEntered = resolve
    })
    let releaseHold: () => void = () => {}
    scan.hold = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    scan.onEnter = () => releaseEntered()
    const h = await harness(() => active)
    const pending = h.call()
    await entered
    active = true
    releaseHold()
    expect(await pending).toEqual({ offer: false })
    await expectNoAck(h.userData)

    active = false
    scan.onEnter = () => {}
    scan.hold = Promise.resolve()
    expect(await h.call()).toEqual({ offer: true, kind: 'crash' })
    await expectNoAck(h.userData)
  })

  it('hides the offer when capture state throws after the scan has started', async () => {
    let reads = 0
    const h = await harness(() => {
      reads += 1
      if (reads === 1) return false
      throw new Error('capture state unreadable')
    })
    expect(await h.call()).toEqual({ offer: false })
    expect(reads).toBeGreaterThanOrEqual(2)
    await expectNoAck(h.userData)
  })

  it('hides overlapping offers when capture starts while both scans are in flight', async () => {
    let active = false
    let entered = 0
    let releaseHold: () => void = () => {}
    scan.hold = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    scan.onEnter = () => {
      entered += 1
    }
    const h = await harness(() => active)
    const pending = Promise.all([h.call(), h.call()])
    const started = Date.now()
    while (entered < 2 && Date.now() - started < 2_000) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(entered).toBe(2)
    active = true
    releaseHold()
    expect(await pending).toEqual([{ offer: false }, { offer: false }])
    await expectNoAck(h.userData)
  })
})
