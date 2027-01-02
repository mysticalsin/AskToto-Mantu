import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'
import { scheduleImportRecovery } from '../import-jobs'
import { QUIT_FLUSH_CEILING_MS, installAppQuitLifecycle } from './app-quit-lifecycle'
import { createQuitTrace } from './quit-trace'

class TestApp extends EventEmitter {
  quits = 0
  lastBeforeQuitEvent: { defaultPrevented: boolean; preventDefault(): void } | null = null

  quit(): void {
    this.quits += 1
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.lastBeforeQuitEvent = event
    this.emit('before-quit', event)
    if (event.defaultPrevented) return
    this.emit('will-quit')
    this.emit('quit')
  }

  isReady(): boolean {
    return true
  }

  getPath(): string {
    return '/private-test-profile'
  }
}

describe('app quit lifecycle', () => {
  afterEach(() => vi.useRealTimers())

  it('stops the boot power-save blocker before clearing the watch with current userData', () => {
    const app = new TestApp()
    const lifecycleOrder: string[] = []
    const wrappedNames: string[] = []
    const invokedNames: string[] = []
    installAppQuitLifecycle(app, {
      speechPackDesktop: () => ({
        beforeQuit: () => lifecycleOrder.push('pack:before-quit')
      }),
      beginInputShutdown: () => lifecycleOrder.push('inputs:begin'),
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => true,
      markQuitFlushDone: () => undefined,
      meetingFlushPending: () => false,
      window: () => null,
      hotkeyChannel: 'hotkey',
      speechDesktop: () => null,
      invalidateCloudSttOwner: () => lifecycleOrder.push('cloud:invalidate'),
      shutdownInputSessions: () => lifecycleOrder.push('inputs:shutdown'),
      setBootPowerSaveBlock: (active) => lifecycleOrder.push(`power:${String(active)}`),
      endBootWatch: (userData) => lifecycleOrder.push(`watch:${userData}`),
      globalShortcut: { unregisterAll: () => undefined },
      notifTimer: () => null,
      backgroundTimers: [],
      observability: () => null,
      uptime: () => 1,
      wrapLifecycleListener: (name, listener) => {
        wrappedNames.push(name)
        return () => {
          invokedNames.push(name)
          listener()
        }
      },
      warn: () => undefined
    })

    app.quit()

    expect(wrappedNames).toEqual(['app_quit'])
    expect(invokedNames).toEqual(['app_quit'])
    expect(lifecycleOrder).toEqual([
      'inputs:begin',
      'pack:before-quit',
      'cloud:invalidate',
      'inputs:shutdown',
      'power:false',
      'watch:/private-test-profile'
    ])
  })

  it('keeps a prevented pack quit alive, resumes once, then runs will-quit cleanup', async () => {
    const app = new TestApp()
    const lines: string[] = []
    const lifecycleOrder: string[] = []
    const quitTrace = createQuitTrace(true, (line) => lines.push(line))
    let packReady = false
    let shutdownCalls = 0
    let beginCalls = 0
    const backgroundTimers: ReturnType<typeof setInterval>[] = []
    installAppQuitLifecycle(app, {
      speechPackDesktop: () => ({
        beforeQuit(event, quit) {
          lifecycleOrder.push('pack:before-quit')
          if (packReady) return
          event.preventDefault()
          queueMicrotask(() => {
            packReady = true
            quitTrace.mark('PACK_QUIT_RESUME')
            quitTrace.call('PACK_RESUME', quit)
          })
        }
      }),
      beginInputShutdown: () => {
        beginCalls += 1
        lifecycleOrder.push('inputs:begin')
      },
      quitTrace,
      isQuitFlushDone: () => true,
      markQuitFlushDone: () => undefined,
      meetingFlushPending: () => false,
      window: () => null,
      hotkeyChannel: 'hotkey',
      speechDesktop: () => null,
      invalidateCloudSttOwner: () => lifecycleOrder.push('cloud:invalidate'),
      shutdownInputSessions: () => {
        shutdownCalls += 1
        lifecycleOrder.push('inputs:shutdown')
      },
      setBootPowerSaveBlock: () => lifecycleOrder.push('power:cleanup'),
      endBootWatch: () => lifecycleOrder.push('watch:cleanup'),
      globalShortcut: { unregisterAll: () => undefined },
      notifTimer: () => null,
      backgroundTimers,
      observability: () => ({ shutdownClean: () => undefined }),
      uptime: () => 1,
      wrapLifecycleListener: (_name, listener) => listener,
      warn: () => undefined
    })

    app.quit()
    expect(app.quits).toBe(1)
    expect(beginCalls).toBe(1)
    expect(shutdownCalls).toBe(0)
    expect(lifecycleOrder.slice(0, 2)).toEqual(['inputs:begin', 'pack:before-quit'])
    await Promise.resolve()
    expect(app.quits).toBe(1) // not yet: the request that was refused may still be open
    await new Promise((done) => setImmediate(done))
    expect(app.quits).toBe(2)
    expect(beginCalls).toBe(1)
    expect(shutdownCalls).toBe(1)
    expect(lifecycleOrder).toEqual([
      'inputs:begin',
      'pack:before-quit',
      'pack:before-quit',
      'cloud:invalidate',
      'inputs:shutdown',
      'power:cleanup',
      'watch:cleanup'
    ])
    expect(lines.map((line) => line.replace('[METIS_QUIT_TRACE] ', ''))).toEqual([
      'BEFORE_QUIT_ENTER',
      'BEFORE_QUIT_PREVENTED',
      'PACK_QUIT_RESUME',
      'QUIT_CALL_ENTER_PACK_RESUME',
      'QUIT_CALL_RETURNED_PACK_RESUME',
      'BEFORE_QUIT_ENTER',
      'BEFORE_QUIT_ALLOWED',
      'WILL_QUIT_CLEANUP_ENTER',
      'WILL_QUIT_CLEANUP_EXIT',
      'APP_QUIT'
    ])
  })

  describe('a quit that macOS or a termination signal asks for', () => {
    /** Electron's own quit: whether it goes on is noted when the request returns, and windows close after that. */
    class NativeApp extends EventEmitter {
      private quitting = false
      ends: string[] = []
      constructor() {
        super()
        this.on('will-quit', () => this.ends.push('ended'))
        this.on('window-all-closed', () => this.ends.push('left without a window'))
      }
      private allowed(): boolean {
        const event = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true
          }
        }
        this.emit('before-quit', event)
        return !event.defaultPrevented
      }
      private note(allowed: boolean): void {
        this.quitting = allowed
        if (allowed) setImmediate(() => this.emit(this.quitting ? 'will-quit' : 'window-all-closed'))
      }
      /** Asked by our own code: noted before any promise callback runs. */
      quit(): void {
        if (!this.quitting) this.note(this.allowed())
      }
      /** Asked by native code: the promise callbacks run first. */
      async quitFromOutside(): Promise<void> {
        const callbacksRan = new Promise((done) => setImmediate(done))
        const allowed = this.allowed()
        await callbacksRan
        this.note(allowed)
      }
      isReady(): boolean {
        return true
      }
      getPath(): string {
        return '/private-test-profile'
      }
    }

    it.each([
      'speech pack',
      'speech service',
      'both',
      'speech that still waits'
    ] as const)('ends the app when the %s held it back and let go at once', async (held) => {
      const app = new NativeApp()
      let packReady = false
      const waiting = held === 'speech that still waits'
      installAppQuitLifecycle(app, {
        speechPackDesktop: () => ({
          beforeQuit(event, quit) {
            if (packReady || (held !== 'speech pack' && held !== 'both')) return
            event.preventDefault()
            void Promise.allSettled([Promise.resolve()]).then(() => {
              packReady = true
              quit()
            })
          }
        }),
        beginInputShutdown: () => undefined,
        quitTrace: createQuitTrace(false, () => undefined),
        isQuitFlushDone: () => true,
        markQuitFlushDone: () => undefined,
        meetingFlushPending: () => waiting,
        window: () =>
          waiting
            ? ({ isDestroyed: () => false, webContents: { send: vi.fn(), executeJavaScript: async () => 0 } } as never)
            : null,
        hotkeyChannel: 'hotkey',
        speechDesktop: () =>
          held === 'speech service' || held === 'both' ? { dispose: () => Promise.resolve() } : null,
        invalidateCloudSttOwner: () => undefined,
        shutdownInputSessions: () => undefined,
        setBootPowerSaveBlock: () => undefined,
        endBootWatch: () => undefined,
        globalShortcut: { unregisterAll: () => undefined },
        notifTimer: () => null,
        backgroundTimers: [],
        observability: () => null,
        uptime: () => 1,
        wrapLifecycleListener: (_name, listener) => listener,
        warn: () => undefined
      })

      await app.quitFromOutside()
      await vi.waitFor(() => expect(app.ends).not.toEqual([]), { timeout: 15_000 })

      expect(app.ends).toEqual(['ended'])
    })
  })

  describe('before-quit waits for the renderer flush ack, with a 12 s ceiling', () => {
    function flushHarness() {
      vi.useFakeTimers()
      const app = new TestApp()
      const counts = { shutdown: 0, begin: 0, requests: 0, marks: 0 }
      let flushDone = false
      const flushMessages: { channel: string; args: unknown[] }[] = []
      const flushEvents: string[] = []
      const lifecycle = installAppQuitLifecycle(app, {
        speechPackDesktop: () => null,
        beginInputShutdown: () => {
          counts.begin += 1
        },
        quitTrace: createQuitTrace(false, () => undefined),
        isQuitFlushDone: () => {
          flushEvents.push(`done:${String(flushDone)}`)
          return flushDone
        },
        markQuitFlushDone: () => {
          expect(app.lastBeforeQuitEvent?.defaultPrevented).toBe(true)
          counts.marks += 1
          flushDone = true
          flushEvents.push('mark')
        },
        meetingFlushPending: () => {
          flushEvents.push('pending')
          return true
        },
        window: () => ({
          isDestroyed: () => false,
          webContents: {
            send: (channel, ...args) => {
              counts.requests += 1
              flushMessages.push({ channel, args })
              expect(flushDone).toBe(true)
              expect(vi.getTimerCount()).toBe(0)
              flushEvents.push('send')
            }
          }
        }),
        hotkeyChannel: 'hotkey',
        speechDesktop: () => null,
        invalidateCloudSttOwner: () => undefined,
        shutdownInputSessions: () => {
          counts.shutdown += 1
        },
        setBootPowerSaveBlock: () => undefined,
        endBootWatch: () => undefined,
        globalShortcut: { unregisterAll: () => undefined },
        notifTimer: () => null,
        backgroundTimers: [],
        observability: () => null,
        uptime: () => 1,
        wrapLifecycleListener: (_name, listener) => listener,
        warn: () => undefined
      })
      return { app, counts, flushMessages, flushEvents, lifecycle }
    }

    it('asks the renderer for quit-flush, not reset, and does not quit at the old 2 s mark', async () => {
      const { app, counts, flushMessages, flushEvents } = flushHarness()
      app.quit()
      expect(app.quits).toBe(1)
      expect(counts.begin).toBe(1)
      expect(flushMessages).toEqual([{ channel: 'hotkey', args: ['quit-flush'] }])
      expect(flushEvents).toEqual(['done:false', 'pending', 'mark', 'send'])
      expect(counts.shutdown).toBe(0)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(2000)
      expect(app.quits).toBe(1)
      await vi.advanceTimersByTimeAsync(QUIT_FLUSH_CEILING_MS - 2001)
      expect(app.quits).toBe(1)
      expect(counts.shutdown).toBe(0)
    })

    it('quits immediately on the renderer ack, once, and clears the ceiling timer', async () => {
      const { app, counts, lifecycle } = flushHarness()
      app.quit()
      expect(app.quits).toBe(1)
      lifecycle.acknowledgeQuitFlush()
      expect(app.quits).toBe(2)
      expect(counts.begin).toBe(1)
      expect(counts.shutdown).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
      // Idempotent: a duplicate ack (or the ceiling) never quits a second time.
      lifecycle.acknowledgeQuitFlush()
      await vi.advanceTimersByTimeAsync(QUIT_FLUSH_CEILING_MS)
      expect(app.quits).toBe(2)
      expect(counts.shutdown).toBe(1)
    })

    it('quits at the 12 s ceiling when the renderer never acks', async () => {
      const { app, counts, lifecycle } = flushHarness()
      expect(QUIT_FLUSH_CEILING_MS).toBe(12_000)
      app.quit()
      await vi.advanceTimersByTimeAsync(QUIT_FLUSH_CEILING_MS - 1)
      expect(app.quits).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(app.quits).toBe(2)
      expect(counts.shutdown).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
      lifecycle.acknowledgeQuitFlush() // a late ack after the ceiling is ignored
      expect(app.quits).toBe(2)
    })

    it('ignores an ack when no quit flush is pending', () => {
      const { app, lifecycle } = flushHarness()
      lifecycle.acknowledgeQuitFlush()
      expect(app.quits).toBe(0)
    })

    it('a second quit while the flush is in flight does not skip the flush or reach will-quit', () => {
      const { app, counts, flushMessages, lifecycle } = flushHarness()
      app.quit()
      expect(app.quits).toBe(1)
      expect(counts.shutdown).toBe(0)
      app.quit()
      expect(app.quits).toBe(2)
      expect(counts.shutdown).toBe(0)
      expect(app.lastBeforeQuitEvent?.defaultPrevented).toBe(true)
      expect(flushMessages).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(1)
      lifecycle.acknowledgeQuitFlush()
      expect(app.quits).toBe(3)
      expect(counts.shutdown).toBe(1)
      expect(counts.begin).toBe(1)
    })
  })

  it('does not hang forever when speech dispose never settles', async () => {
    vi.useFakeTimers()
    const app = new TestApp()
    let shutdowns = 0
    installAppQuitLifecycle(app, {
      speechPackDesktop: () => null,
      beginInputShutdown: () => undefined,
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => true,
      markQuitFlushDone: () => undefined,
      meetingFlushPending: () => false,
      window: () => null,
      hotkeyChannel: 'hotkey',
      speechDesktop: () => ({
        dispose: () => new Promise<void>(() => undefined)
      }),
      invalidateCloudSttOwner: () => undefined,
      shutdownInputSessions: () => {
        shutdowns += 1
      },
      setBootPowerSaveBlock: () => undefined,
      endBootWatch: () => undefined,
      globalShortcut: { unregisterAll: () => undefined },
      notifTimer: () => null,
      backgroundTimers: [],
      observability: () => null,
      uptime: () => 1,
      wrapLifecycleListener: (_name, listener) => listener,
      warn: () => undefined
    })

    app.quit()
    expect(app.quits).toBe(1)
    expect(shutdowns).toBe(0)
    await vi.advanceTimersByTimeAsync(QUIT_FLUSH_CEILING_MS - 1)
    expect(app.quits).toBe(1)
    expect(shutdowns).toBe(0)
    await vi.advanceTimersByTimeAsync(2) // the ceiling, then the quit in a task of its own
    expect(app.quits).toBe(2)
    expect(shutdowns).toBe(1)
  })

  it('registers one before-quit and one will-quit listener, and a second install does not stack them', () => {
    const app = new TestApp()
    const deps = {
      speechPackDesktop: () => null,
      beginInputShutdown: () => undefined,
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => true,
      markQuitFlushDone: () => undefined,
      meetingFlushPending: () => false,
      window: () => null,
      hotkeyChannel: 'hotkey',
      speechDesktop: () => null,
      invalidateCloudSttOwner: () => undefined,
      shutdownInputSessions: () => undefined,
      setBootPowerSaveBlock: () => undefined,
      endBootWatch: () => undefined,
      globalShortcut: { unregisterAll: () => undefined },
      notifTimer: () => null,
      backgroundTimers: [],
      observability: () => null,
      uptime: () => 1,
      wrapLifecycleListener: (_name: string, listener: () => void) => listener,
      warn: () => undefined
    }
    installAppQuitLifecycle(app, deps)
    installAppQuitLifecycle(app, deps)
    expect(app.listenerCount('before-quit')).toBe(1)
    expect(app.listenerCount('will-quit')).toBe(1)
    expect(app.listenerCount('window-all-closed')).toBe(1)
    expect(app.listenerCount('quit')).toBe(1)

    let shutdowns = 0
    installAppQuitLifecycle(app, {
      ...deps,
      shutdownInputSessions: () => {
        shutdowns += 1
      }
    })
    app.quit()
    expect(app.quits).toBe(1)
    expect(shutdowns).toBe(1)
  })

  it.each([
    {
      state: 'missing',
      window: () => null
    },
    {
      state: 'destroyed',
      window: () => ({ isDestroyed: () => true, webContents: { send: vi.fn() } })
    }
  ])('runs final cleanup without a flush timer when the window is $state', ({ window: getWindow }) => {
    vi.useFakeTimers()
    const app = new TestApp()
    const lifecycleOrder: string[] = []
    const send = vi.fn()
    let beginCalls = 0
    let shutdownCalls = 0
    let flushDoneCalls = 0

    const window = getWindow()
    if (window) window.webContents.send = send

    installAppQuitLifecycle(app, {
      speechPackDesktop: () => null,
      beginInputShutdown: () => {
        beginCalls += 1
        lifecycleOrder.push('inputs:begin')
      },
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => false,
      markQuitFlushDone: () => {
        flushDoneCalls += 1
      },
      meetingFlushPending: () => true,
      window: () => window,
      hotkeyChannel: 'hotkey',
      speechDesktop: () => null,
      invalidateCloudSttOwner: () => lifecycleOrder.push('cloud:invalidate'),
      shutdownInputSessions: () => {
        shutdownCalls += 1
        lifecycleOrder.push('inputs:shutdown')
      },
      setBootPowerSaveBlock: () => lifecycleOrder.push('power:cleanup'),
      endBootWatch: () => lifecycleOrder.push('watch:cleanup'),
      globalShortcut: { unregisterAll: () => undefined },
      notifTimer: () => null,
      backgroundTimers: [],
      observability: () => null,
      uptime: () => 1,
      wrapLifecycleListener: (_name, listener) => listener,
      warn: () => undefined
    })

    app.quit()

    expect(app.quits).toBe(1)
    expect(beginCalls).toBe(1)
    expect(flushDoneCalls).toBe(0)
    expect(send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(shutdownCalls).toBe(1)
    expect(lifecycleOrder).toEqual([
      'inputs:begin',
      'cloud:invalidate',
      'inputs:shutdown',
      'power:cleanup',
      'watch:cleanup'
    ])
  })

  it('quit clears the signed-out import retry, and a later sign-in still recovers', async () => {
    vi.useFakeTimers()
    try {
      const app = new TestApp()
      const backgroundTimers: Array<ReturnType<typeof setTimeout>> = []
      const pending: { current: ReturnType<typeof setTimeout> | null } = { current: null }
      const recovered: string[] = []
      let signedIn = false
      const run = (): Promise<unknown> | undefined =>
        scheduleImportRecovery({
          signedIn: () => signedIn,
          recover: () => {
            recovered.push('recover')
            return Promise.resolve(['job'])
          },
          timers: backgroundTimers,
          pending,
          warn: () => undefined,
          delayMs: 1_000
        })
      run()
      expect(backgroundTimers).toHaveLength(1)
      installAppQuitLifecycle(app, {
        speechPackDesktop: () => null,
        beginInputShutdown: () => undefined,
        quitTrace: createQuitTrace(false, () => undefined),
        isQuitFlushDone: () => true,
        markQuitFlushDone: () => undefined,
        meetingFlushPending: () => false,
        window: () => null,
        hotkeyChannel: 'hotkey',
        speechDesktop: () => null,
        invalidateCloudSttOwner: () => undefined,
        shutdownInputSessions: () => undefined,
        setBootPowerSaveBlock: () => undefined,
        endBootWatch: () => undefined,
        globalShortcut: { unregisterAll: () => undefined },
        notifTimer: () => null,
        backgroundTimers: backgroundTimers as ReturnType<typeof setInterval>[],
        observability: () => null,
        uptime: () => 1,
        wrapLifecycleListener: (_name, listener) => listener,
        warn: () => undefined
      })
      app.quit()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(recovered).toEqual([])
      signedIn = true
      run()
      expect(recovered).toEqual(['recover'])
      expect(backgroundTimers).toHaveLength(0)
      const index = readModuleSource(__dirname, '../index').text
      expect(index).toContain('scheduleImportRecovery(')
      expect(index).toContain('importRecoverRetry')
    } finally {
      vi.useRealTimers()
    }
  })
})
