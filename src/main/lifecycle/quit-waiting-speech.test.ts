/** A tray or keyboard quit with speech still waiting asks before anything is torn down. */
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { installAppQuitLifecycle } from './app-quit-lifecycle'
import { createQuitTrace } from './quit-trace'

const box = vi.hoisted(() => ({ choice: 0, asked: [] as string[] }))
// The question that lets the app go on: speech is still transcribed while it is open, on a Mac too.
vi.mock('./overlay-native-dialog', () => ({
  showOverlayMessageBox: async (options: { message: string }) => {
    box.asked.push(options.message)
    return { response: box.choice }
  }
}))

class TestApp extends EventEmitter {
  prevented = false
  quit(): void {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.emit('before-quit', event)
    this.prevented = event.defaultPrevented
  }
  isReady(): boolean {
    return true
  }
  getPath(): string {
    return '/private-test-profile'
  }
}

describe('quit with speech waiting', () => {
  it('asks how much would be lost and stays open when the person keeps Métis open', async () => {
    const app = new TestApp()
    const sent: string[] = []
    let shutdown = 0
    installAppQuitLifecycle(app, {
      speechPackDesktop: () => null,
      beginInputShutdown: () => void (shutdown += 1),
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => false,
      markQuitFlushDone: () => undefined,
      meetingFlushPending: () => true,
      window: () =>
        ({
          isDestroyed: () => false,
          webContents: { send: (c: string) => void sent.push(c), executeJavaScript: async () => 42 }
        }) as never,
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
      wrapLifecycleListener: (_name, listener) => listener,
      warn: () => undefined
    })
    app.quit()
    await new Promise((r) => setTimeout(r, 20))
    expect(box.asked.join(' ')).toContain('About 42 seconds')
    expect(app.prevented).toBe(true)
    expect(shutdown).toBe(0)
    expect(sent).toEqual([])
  })
})
