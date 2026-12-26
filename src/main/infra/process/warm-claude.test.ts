import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WarmSession, type WarmTarget } from './warm-claude'

const spawnMock = vi.hoisted(() => vi.fn())
const rmMock = vi.hoisted(() => vi.fn())
const realRm = vi.hoisted(() => ({
  current: (..._args: unknown[]): Promise<void> => Promise.resolve()
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: spawnMock }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  realRm.current = (...args: unknown[]) => actual.rm(...(args as Parameters<typeof actual.rm>))
  rmMock.mockImplementation((...args: unknown[]) => realRm.current(...args))
  return {
    ...actual,
    rm: (...args: Parameters<typeof actual.rm>) => rmMock(...args)
  }
})

const REAL_PLATFORM = process.platform
const setPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

afterEach(() => {
  setPlatform(REAL_PLATFORM)
  spawnMock.mockReset()
  rmMock.mockReset()
  rmMock.mockImplementation((...args: unknown[]) => realRm.current(...args))
})

interface FakeChild {
  proc: ChildProcess
  kill: ReturnType<typeof vi.fn<(...args: unknown[]) => boolean>>
  writes: string[]
  stdout: PassThrough
}

interface FakeStdin {
  destroyed: boolean
  writableEnded: boolean
  write: (...args: unknown[]) => boolean
  end: () => void
  on: (event: string, listener: (...args: unknown[]) => void) => FakeStdin
}

function fakeChild(opts?: {
  pid?: number
  omitPid?: boolean
  stdinDestroyed?: boolean
  write?: (...args: unknown[]) => boolean
  endThrows?: boolean
}): FakeChild {
  const writes: string[] = []
  const stdin: FakeStdin = {
    destroyed: opts?.stdinDestroyed === true,
    writableEnded: false,
    write: (...args: unknown[]): boolean => {
      if (opts?.write) return opts.write(...args)
      writes.push(String(args[0]))
      return true
    },
    end: (): void => {
      if (opts?.endThrows) throw Object.assign(new Error('epipe'), { code: 'EPIPE' })
      stdin.writableEnded = true
    },
    on: () => stdin
  }
  const kill = vi.fn((..._args: unknown[]): boolean => true)
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const proc = Object.assign(new EventEmitter(), {
    pid: opts?.omitPid ? undefined : (opts?.pid ?? 4242),
    stdin,
    stdout,
    stderr,
    kill,
    killed: false,
    // Node leaves these null until the child has actually exited. Undefined would look "already exited".
    exitCode: null,
    signalCode: null
  }) as unknown as ChildProcess
  return { proc, kill, writes, stdout }
}

function markExited(proc: ChildProcess, exitCode: number | null, signalCode: NodeJS.Signals | null): void {
  Object.assign(proc, { exitCode, signalCode })
}

const SHIM: WarmTarget = {
  command: 'C:\\Windows\\System32\\cmd.exe',
  args: ['/d', '/s', '/c', '"C:\\npm\\claude.cmd" -p'],
  env: { PATH: 'C:\\Windows\\System32' },
  windowsVerbatimArguments: true
}

function boot(opts?: {
  pid?: number
  omitPid?: boolean
  stdinDestroyed?: boolean
  write?: (...args: unknown[]) => boolean
  endThrows?: boolean
  killTree?: (pid: number | undefined) => void | Promise<void>
}): { session: WarmSession; fake: FakeChild; fireGrace: () => void } {
  const fake = fakeChild(opts)
  spawnMock.mockImplementation(() => fake.proc)
  let grace: (() => void) | null = null
  const session = new WarmSession({
    model: 'haiku',
    target: SHIM,
    killTree: opts?.killTree,
    timer: (run) => {
      grace = run
      return () => {
        grace = null
      }
    }
  })
  return { session, fake, fireGrace: () => grace?.() }
}

async function untilSpawned(): Promise<void> {
  await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled())
}

function spawnOptions(): Record<string, unknown> {
  const call = spawnMock.mock.calls[0] as unknown as [string, string[], Record<string, unknown>]
  return call[2]
}

function clearLine(id: string): string {
  return `${JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    local_command: 'clear',
    session_id: id,
    num_turns: 0
  })}\n`
}

describe('WarmSession Windows process tree', () => {
  it('spawns a hidden shell-less shim and killTree survives EBUSY cleanup on win32', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    expect(spawnMock.mock.calls[0]?.[0]).toBe(SHIM.command)
    expect(spawnOptions()).toMatchObject({
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: true
    })
    expect(fake.writes[0]?.endsWith('\n')).toBe(true)
    expect(fake.writes[0]).not.toContain('\r')
    rmMock.mockImplementationOnce(() => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    })
    expect(() => session.kill()).not.toThrow()
    expect(killTree).toHaveBeenCalledWith(4242)
    expect(fake.kill).toHaveBeenCalledTimes(1)
    expect(session.phase()).toBe('dead')

    const again = boot({ killTree: vi.fn() })
    await vi.waitFor(() => expect(spawnMock.mock.calls.length).toBeGreaterThan(1))
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown): void => {
      unhandled.push(err)
    }
    process.on('unhandledRejection', onUnhandled)
    rmMock.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('perm'), { code: 'EPERM' })))
    try {
      expect(() => again.session.kill()).not.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
      expect(again.session.phase()).toBe('dead')
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('calls killTree for a positive pid and still signals the child off Windows', async () => {
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    expect(fake.writes[0]?.endsWith('\n')).toBe(true)
    expect(fake.writes[0]).not.toContain('\r')
    session.kill()
    expect(killTree).toHaveBeenCalledWith(4242)
    expect(fake.kill).toHaveBeenCalled()
    expect(session.phase()).toBe('dead')
  })

  it('does not call killTree when the pid is missing and still kills the child', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ omitPid: true, killTree })
    await untilSpawned()
    session.kill()
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).toHaveBeenCalled()
    expect(session.phase()).toBe('dead')
  })

  it('does not call killTree for pid 0', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ pid: 0, killTree })
    await untilSpawned()
    session.kill()
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).toHaveBeenCalled()
  })

  it('signals the child when killTree throws on Windows', async () => {
    setPlatform('win32')
    const order: string[] = []
    const { session, fake } = boot({
      killTree: () => {
        order.push('tree')
        throw new Error('taskkill failed')
      }
    })
    await untilSpawned()
    fake.kill.mockImplementation(() => {
      order.push('child')
      return true
    })
    expect(() => session.kill()).not.toThrow()
    expect(order).toEqual(['tree', 'child'])
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })

  it('signals a live Windows child after a void tree kill returns', async () => {
    setPlatform('win32')
    const order: string[] = []
    const { session, fake } = boot({
      killTree: () => {
        order.push(`tree:${fake.kill.mock.calls.length}`)
      }
    })
    await untilSpawned()
    fake.kill.mockImplementation(() => {
      order.push('child')
      return true
    })
    session.kill()
    expect(order).toEqual(['tree:0', 'child'])
    expect(session.phase()).toBe('dead')
  })

  it('signals the child only after an async tree kill settles', async () => {
    setPlatform('win32')
    let settle: (error: Error | null) => void = () => {}
    const { session, fake } = boot({
      killTree: () =>
        new Promise<void>((resolve, reject) => {
          settle = (error) => (error ? reject(error) : resolve())
        })
    })
    await untilSpawned()
    session.kill()
    expect(fake.kill).not.toHaveBeenCalled()
    settle(null)
    await vi.waitFor(() => expect(fake.kill).toHaveBeenCalledTimes(1))
    expect(session.phase()).toBe('dead')

    const failed = boot({
      killTree: () => Promise.reject(new Error('taskkill failed'))
    })
    await vi.waitFor(() => expect(spawnMock.mock.calls.length).toBeGreaterThan(1))
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown): void => {
      unhandled.push(err)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      failed.session.kill()
      expect(failed.fake.kill).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(failed.fake.kill).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
      expect(failed.session.phase()).toBe('dead')
      expect(rmMock).toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('calls killTree when the reset grace timer fires', async () => {
    const killTree = vi.fn()
    const { session, fireGrace } = boot({ killTree })
    await untilSpawned()
    fireGrace()
    expect(session.phase()).toBe('dead')
    expect(killTree).toHaveBeenCalledWith(4242)
  })

  it('calls killTree when a leased ask is aborted', async () => {
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    fake.stdout.write(clearLine('sid-1'))
    await vi.waitFor(() => expect(session.phase()).toBe('ready'))
    const lease = session.lease({ onLine: () => {}, onLost: () => {} })
    expect(lease).not.toBeNull()
    lease?.abandon()
    expect(killTree).toHaveBeenCalledWith(4242)
    expect(session.phase()).toBe('dead')
  })

  it('dies without a successful write when stdin is destroyed or raises EPIPE', async () => {
    const killTree = vi.fn()
    const destroyed = boot({
      stdinDestroyed: true,
      write: () => true,
      killTree
    })
    await untilSpawned()
    expect(destroyed.session.phase()).toBe('dead')
    expect(killTree).toHaveBeenCalledWith(4242)

    const epipe = boot({
      write: () => {
        throw Object.assign(new Error('epipe'), { code: 'EPIPE' })
      }
    })
    await vi.waitFor(() => expect(spawnMock.mock.calls.length).toBeGreaterThan(1))
    expect(epipe.session.phase()).toBe('dead')
  })

  it('does not kill a Windows child that has already exited', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    markExited(fake.proc, 0, null)
    fake.proc.emit('close', 0, null)
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).not.toHaveBeenCalled()
    expect(fake.proc.stdin?.writableEnded).toBe(true)
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
    fake.proc.emit('close', 0, null)
    expect(killTree).not.toHaveBeenCalled()
  })

  it('does not kill a child that ended on a signal', async () => {
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    markExited(fake.proc, null, 'SIGTERM')
    fake.proc.emit('close', null, 'SIGTERM')
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).not.toHaveBeenCalled()
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })

  it('does not killTree when stop runs after the child has already exited', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    markExited(fake.proc, 0, null)
    session.kill()
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).not.toHaveBeenCalled()
    expect(fake.proc.stdin?.writableEnded).toBe(true)
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })

  it('does not kill when a spawn error arrives after the child has exited', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree })
    await untilSpawned()
    markExited(fake.proc, 1, null)
    fake.proc.emit('error', new Error('spawn failed'))
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).not.toHaveBeenCalled()
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })

  it('still skips the tree kill when closing stdin throws after exit', async () => {
    setPlatform('win32')
    const killTree = vi.fn()
    const { session, fake } = boot({ killTree, endThrows: true })
    await untilSpawned()
    markExited(fake.proc, 0, null)
    expect(() => fake.proc.emit('close', 0, null)).not.toThrow()
    expect(killTree).not.toHaveBeenCalled()
    expect(fake.kill).not.toHaveBeenCalled()
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })

  it('retries temp directory removal when the shim still holds it', async () => {
    const { session } = boot()
    await untilSpawned()
    session.kill()
    expect(rmMock).toHaveBeenCalledWith(expect.stringContaining('asktoto-cli-'), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100
    })
  })

  it('still removes the temp cwd when child.kill throws', async () => {
    const { session, fake } = boot()
    await untilSpawned()
    fake.kill.mockImplementation(() => {
      throw new Error('ESRCH')
    })
    rmMock.mockClear()
    expect(() => session.kill()).not.toThrow()
    expect(session.phase()).toBe('dead')
    expect(rmMock).toHaveBeenCalled()
  })
})
