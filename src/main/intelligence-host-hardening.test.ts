import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => ({ contentProtection: true }) }))
vi.mock('./logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./logger')>()
  return { ...actual, mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }
})

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('intelligence.ts window lifecycle, restore, mixed-DPI placement & load-failure hardening', () => {
  let bundle = ''
  let previousResources: string | undefined
  let originalPlatform: PropertyDescriptor | undefined

  beforeEach(() => {
    vi.resetModules()
    bundle = mkdtempSync(join(tmpdir(), 'asktoto-intel-hardening-'))
    mkdirSync(join(bundle, 'intelligence'), { recursive: true })
    writeFileSync(join(bundle, 'intelligence', 'index.html'), '<!doctype html>', 'utf8')
    previousResources = process.resourcesPath
    ;(process as { resourcesPath?: string }).resourcesPath = bundle
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  })

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform)
    const proc = process as { resourcesPath?: string }
    if (previousResources === undefined) delete proc.resourcesPath
    else proc.resourcesPath = previousResources
    if (bundle) rmSync(bundle, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  async function setupWindowMock(overrides: { minimized?: boolean; loadFile?: () => Promise<void> } = {}) {
    const electron = await import('electron')
    ;(electron.app as { getAppPath?: () => string }).getAppPath = () => bundle
    const listeners = new Map<string, () => void>()
    const createdOpts: Array<Record<string, unknown>> = []
    let destroyed = false
    const mockWin = {
      isDestroyed: () => destroyed,
      isMinimized: vi.fn(() => overrides.minimized ?? false),
      restore: vi.fn(),
      setBounds: vi.fn(),
      destroy: vi.fn(() => {
        destroyed = true
      }),
      setContentProtection: vi.fn(),
      setSkipTaskbar: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      on: vi.fn((event: string, fn: () => void) => {
        listeners.set(event, fn)
      }),
      loadFile: vi.fn(overrides.loadFile ?? (() => Promise.resolve())),
      webContents: {
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
        getURL: () => pathToFileURL(join(bundle, 'intelligence', 'index.html')).href
      }
    }
    ;(electron.BrowserWindow as unknown as ReturnType<typeof vi.fn>).mockImplementation(function (
      opts: Record<string, unknown>
    ) {
      createdOpts.push(opts)
      return mockWin
    })
    const intel = await import('./intelligence')
    return { intel, mockWin, createdOpts, listeners }
  }

  it('restores a minimized dashboard window before showing and focusing it', async () => {
    const { intel, mockWin } = await setupWindowMock({ minimized: true })
    expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
    expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
    expect(mockWin.restore).toHaveBeenCalledTimes(1)
    expect(mockWin.show).toHaveBeenCalledTimes(1)
    expect(mockWin.focus).toHaveBeenCalledTimes(1)
  })

  it('applies mixed-DPI two-pass placeWindowOn on win32 and enables backgroundThrottling', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const { intel, mockWin, createdOpts } = await setupWindowMock()
    expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
    expect(mockWin.setBounds).toHaveBeenCalledTimes(2)
    expect(mockWin.setSkipTaskbar).toHaveBeenCalledWith(true)
    expect((createdOpts[0]?.webPreferences as Record<string, unknown>)?.backgroundThrottling).toBe(true)
  })

  it('destroys the dashboard cleanly without unhandled rejection when loadFile rejects', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const { intel, mockWin } = await setupWindowMock({
        loadFile: () => Promise.reject(new Error('ERR_FILE_NOT_FOUND'))
      })
      expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
      await flushMicrotasks()
      expect(mockWin.destroy).toHaveBeenCalledTimes(1)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('clears authorized sender URL when the dashboard closes', async () => {
    const { intel, mockWin, listeners } = await setupWindowMock()
    expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
    expect(intel.isIntelligenceSender(mockWin.webContents as unknown as Electron.WebContents)).toBe(true)
    listeners.get('closed')?.()
    expect(intel.isIntelligenceSender(mockWin.webContents as unknown as Electron.WebContents)).toBe(false)
  })
})

describe('startIntelligenceWork unhandled-rejection safety', () => {
  it('does not emit an unhandled rejection when backfill() returns a rejected promise', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const { startIntelligenceWork } = await import('./brain/intelligence-work')
      const run = startIntelligenceWork(
        {
          list: async () => [],
          generate: async () => undefined,
          save: async () => ({ ok: true }),
          backfill: () => Promise.reject(new Error('disk locked')),
          logFailure: () => undefined
        },
        'click'
      )
      await expect(run.completion).rejects.toThrow('disk locked')
      await flushMicrotasks()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
