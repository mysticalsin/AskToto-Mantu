import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app as electronApp } from 'electron'
import { decryptToTemp } from '../transcripts'
import { QUIT_FLUSH_CEILING_MS, installAppQuitLifecycle } from './app-quit-lifecycle'
import { installExitPaths } from './exit-paths'
import { createQuitTrace } from './quit-trace'

vi.mock('electron')

/**
 * BUG-H-T1131-010. hardExit calls app.exit, which skips will-quit, so an in-flight quit-flush
 * can still call app.quit and a tracked decrypted temp can survive. The 4s emergency grace and
 * the 12s flush ceiling stay as they are; this does not claim a Soft-max PASS.
 */
class QuitApp extends EventEmitter {
  quits = 0
  exits: number[] = []
  trackedPath = ''
  trackedAliveAtExit: boolean | null = null

  quit(): void {
    this.quits += 1
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.emit('before-quit', event)
    if (event.defaultPrevented) return
    this.emit('will-quit')
    this.emit('quit')
  }

  exit(exitCode: number): void {
    this.trackedAliveAtExit = this.trackedPath.length > 0 ? existsSync(this.trackedPath) : null
    this.exits.push(exitCode)
  }

  relaunch(): void {
    this.emit('relaunch')
  }

  isReady(): boolean {
    return true
  }

  getPath(): string {
    return '/private-test-profile'
  }
}

describe('hardExit settles an in-flight quit-flush without changing quit timing', () => {
  let tempDir: string

  afterEach(() => {
    vi.useRealTimers()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('cancels the flush continuation and unlinks only tracked decrypted temps before app.exit', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    tempDir = mkdtempSync(join(tmpdir(), 'asktoto-hard-exit-flush-'))
    vi.mocked(electronApp.getPath).mockImplementation((name: string) =>
      name === 'temp' ? tempDir : join(tempDir, name)
    )
    const source = join(tempDir, 'meeting.md')
    writeFileSync(source, 'CLEARTEXT-MEETING')
    const tracked = decryptToTemp(source)
    const untracked = join(tempDir, 'asktoto-abcdef-untracked.md')
    writeFileSync(untracked, 'leave-this-untracked-file')

    const app = new QuitApp()
    app.trackedPath = tracked
    let flushDone = false
    const lifecycle = installAppQuitLifecycle(app, {
      speechPackDesktop: () => null,
      beginInputShutdown: () => undefined,
      quitTrace: createQuitTrace(false, () => undefined),
      isQuitFlushDone: () => flushDone,
      markQuitFlushDone: () => {
        flushDone = true
      },
      meetingFlushPending: () => true,
      window: () => ({
        isDestroyed: () => false,
        webContents: { send: () => undefined }
      }),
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
    const { forceQuit } = installExitPaths(app, {
      stopAll: () => undefined,
      closeBootWatch: () => undefined,
      warn: () => undefined
    })

    expect(QUIT_FLUSH_CEILING_MS).toBe(12_000)
    expect(existsSync(tracked)).toBe(true)
    forceQuit()
    expect(app.quits).toBe(1)
    expect(app.exits).toEqual([])
    vi.advanceTimersByTime(3_999)
    expect(app.exits).toEqual([])
    vi.advanceTimersByTime(1)
    expect(app.exits).toEqual([0])
    expect(app.trackedAliveAtExit).toBe(false)
    expect(existsSync(tracked)).toBe(false)
    expect(existsSync(untracked)).toBe(true)
    vi.advanceTimersByTime(QUIT_FLUSH_CEILING_MS)
    lifecycle.acknowledgeQuitFlush()
    expect(app.quits).toBe(1)
  })
})
