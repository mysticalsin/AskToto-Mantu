import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import type { Browser } from 'playwright'
import { describe, expect, it } from 'vitest'

type BrowserStop = {
  platform: NodeJS.Platform
  killGroup: (pid: number) => void
  killPid: (pid: number) => void
  taskkill: (pid: number) => void
}

const browserStop: BrowserStop = {
  platform: process.platform,
  killGroup: (pid) => process.kill(-pid, 'SIGKILL'),
  killPid: (pid) => process.kill(pid, 'SIGKILL'),
  taskkill: (pid) => {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
  }
}

function processExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null
}

function forceStopBrowserProcess(proc: ChildProcess | null, stop: BrowserStop = browserStop): void {
  const pid = proc?.pid
  if (!proc || pid === undefined || processExited(proc)) return
  if (stop.platform === 'win32') {
    stop.taskkill(pid)
    return
  }
  try {
    stop.killGroup(pid)
  } catch {
    try {
      stop.killPid(pid)
    } catch {
      // Exited between the check and the signal.
    }
  }
}

function waitForProcessExit(proc: ChildProcess | null): Promise<void> {
  if (!proc || processExited(proc)) return Promise.resolve()
  return new Promise((resolve) => proc.once('exit', () => resolve()))
}

type LaunchedBrowser = Browser & {
  process?: (() => ChildProcess | null) | null
  _channel?: { killForTests?: (params?: object) => Promise<unknown> }
}

function launchedProcess(target: LaunchedBrowser): ChildProcess | null {
  if (typeof target.process !== 'function') return null
  return target.process() ?? null
}

// Browser.close and the Vitest hook share a 30s budget. Playwright 1.61's Browser has no
// process(), so ask the driver to kill, which SIGKILLs instead of waiting on that budget.
export async function releaseLaunchedBrowser(
  target: Browser | undefined,
  stop: BrowserStop = browserStop
): Promise<void> {
  if (!target) return
  const launched = target as LaunchedBrowser
  const killForTests = launched._channel?.killForTests
  if (typeof killForTests === 'function') {
    try {
      await killForTests.call(launched._channel, {})
    } catch (error) {
      if (target.isConnected()) throw error
    }
    if (!target.isConnected()) return
  }
  const proc = launchedProcess(launched)
  forceStopBrowserProcess(proc, stop)
  await waitForProcessExit(proc)
  try {
    await target.close()
  } catch (error) {
    // A killed browser can still look connected until Playwright observes the exit.
    if (target.isConnected() && !(proc && processExited(proc))) throw error
  }
}

function asBrowser(value: {
  process: () => ChildProcess | null
  isConnected: () => boolean
  close: () => Promise<void>
}): Browser {
  return value as unknown as Browser
}

const quietStop: BrowserStop = { platform: 'darwin', killGroup() {}, killPid() {}, taskkill() {} }

describe('SpeechPack browser process release', () => {
  it('kills through the driver before a graceful close can hang', async () => {
    let killed = false
    let closed = false
    await releaseLaunchedBrowser({
      isConnected: () => !killed,
      _channel: {
        killForTests: async () => {
          killed = true
        }
      },
      close: async () => {
        closed = true
        return new Promise<void>(() => undefined)
      }
    } as unknown as Browser)
    expect(killed).toBe(true)
    expect(closed).toBe(false)
  })

  it('stops a live process before close waits on that exit', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], {
      detached: true,
      stdio: 'ignore'
    })
    const killChild = (): void => {
      if (!child.pid || processExited(child)) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    let closed = false
    const release = releaseLaunchedBrowser(
      asBrowser({
        process: () => child,
        isConnected: () => false,
        close: () => {
          closed = true
          return Promise.resolve()
        }
      })
    )
    try {
      await Promise.race([
        release,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('release hung')), 15_000))
      ])
      expect(processExited(child)).toBe(true)
      expect(closed).toBe(true)
    } finally {
      killChild()
    }
  })

  it('uses taskkill on Windows and falls back when the process group signal fails', () => {
    const killed: string[] = []
    const stopOf = (platform: NodeJS.Platform, killGroup: (pid: number) => void): BrowserStop => ({
      platform,
      killGroup,
      killPid: (pid) => killed.push(`pid:${pid}`),
      taskkill: (pid) => killed.push(`taskkill:${pid}`)
    })
    forceStopBrowserProcess(
      { pid: 77, exitCode: null, signalCode: null } as ChildProcess,
      stopOf('win32', () => killed.push('group'))
    )
    expect(killed).toEqual(['taskkill:77'])
    killed.length = 0
    forceStopBrowserProcess(
      { pid: 88, exitCode: null, signalCode: null } as ChildProcess,
      stopOf('darwin', () => {
        throw new Error('not a group')
      })
    )
    expect(killed).toEqual(['pid:88'])
  })

  it('does not signal an exited process, a missing pid, or a browser that was never launched', async () => {
    const killed: string[] = []
    const stop: BrowserStop = {
      platform: 'linux',
      killGroup: () => killed.push('group'),
      killPid: () => killed.push('pid'),
      taskkill: () => killed.push('taskkill')
    }
    forceStopBrowserProcess({ pid: 9, exitCode: 0, signalCode: null } as ChildProcess, stop)
    forceStopBrowserProcess({ exitCode: null, signalCode: null } as ChildProcess, stop)
    forceStopBrowserProcess(null, stop)
    await releaseLaunchedBrowser(undefined, stop)
    await releaseLaunchedBrowser(
      asBrowser({ process: () => null, isConnected: () => false, close: async () => undefined }),
      stop
    )
    expect(killed).toEqual([])
  })

  it('rethrows a close failure when no process exited and the browser is connected', async () => {
    await expect(
      releaseLaunchedBrowser(
        asBrowser({
          process: () => null,
          isConnected: () => true,
          close: async () => {
            throw new Error('close failed')
          }
        }),
        quietStop
      )
    ).rejects.toThrow('close failed')
  })

  it('ignores a close error after the process has exited even if the browser still looks connected', async () => {
    const proc = { pid: 5, exitCode: null, signalCode: 'SIGKILL' } as ChildProcess
    await releaseLaunchedBrowser(
      asBrowser({
        process: () => proc,
        isConnected: () => true,
        close: async () => {
          throw new Error('target closed')
        }
      }),
      quietStop
    )
  })

  it('ignores a close error once the browser has disconnected', async () => {
    const proc = { pid: 4, exitCode: null, signalCode: 'SIGKILL' } as ChildProcess
    await releaseLaunchedBrowser(
      asBrowser({
        process: () => proc,
        isConnected: () => false,
        close: async () => {
          throw new Error('target closed')
        }
      }),
      quietStop
    )
  })
})
