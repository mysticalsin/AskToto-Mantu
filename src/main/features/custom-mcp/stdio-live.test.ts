import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createStdioSupervisor } from './stdio-live'
import { StdioTransport, type StdioChild, type StdioSpawn } from './stdio-transport'
import { killTreeNow } from './win-spawn'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

class FakeChild extends EventEmitter implements StdioChild {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  constructor(readonly pid: number) {
    super()
  }
}

function setup() {
  const children: FakeChild[] = []
  let pid = 100
  const spawn: StdioSpawn = () => {
    const c = new FakeChild(++pid)
    children.push(c)
    return c
  }
  const killTree = vi.fn()
  const killNow = vi.fn()
  let quit: () => void = () => undefined
  const sup = createStdioSupervisor({ spawn, killTree, killNow, onWillQuit: (l) => (quit = l) })
  const opts = {
    shell: false,
    windowsHide: true,
    env: {},
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsVerbatimArguments: false
  } as never
  return { children, sup, killTree, killNow, quit: () => quit(), opts }
}

describe('F5: live stdio children are swept on app will-quit', () => {
  it('kills every live child (hard, whole tree) when the app quits', () => {
    const t = setup()
    const a = t.sup.spawn('x', [], t.opts)
    const b = t.sup.spawn('y', [], t.opts)
    expect(t.sup.liveCount()).toBe(2)
    t.quit()
    expect(t.killNow).toHaveBeenCalledTimes(2)
    expect(t.killNow).toHaveBeenCalledWith(a)
    expect(t.killNow).toHaveBeenCalledWith(b)
    expect(t.sup.liveCount()).toBe(0)
  })

  it('a child that exited cleanly but was never tree-killed is still swept (orphans stay reachable)', () => {
    const t = setup()
    const a = t.sup.spawn('x', [], t.opts) as FakeChild
    a.exitCode = 0
    a.emit('exit', 0, null)
    t.quit()
    expect(t.killNow).toHaveBeenCalledWith(a)
  })

  it('a child whose tree was already killed is released and not swept again', () => {
    const t = setup()
    const a = t.sup.spawn('x', [], t.opts)
    const b = t.sup.spawn('y', [], t.opts)
    t.sup.killTree(a)
    expect(t.killTree).toHaveBeenCalledWith(a)
    expect(t.sup.liveCount()).toBe(1)
    t.quit()
    expect(t.killNow).toHaveBeenCalledTimes(1)
    expect(t.killNow).toHaveBeenCalledWith(b)
  })

  it('a failing kill does not stop the sweep', () => {
    const t = setup()
    t.killNow.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    t.sup.spawn('x', [], t.opts)
    const b = t.sup.spawn('y', [], t.opts)
    expect(() => t.quit()).not.toThrow()
    expect(t.killNow).toHaveBeenCalledWith(b)
  })

  it('the sweep is idempotent', () => {
    const t = setup()
    t.sup.spawn('x', [], t.opts)
    t.quit()
    t.quit()
    expect(t.killNow).toHaveBeenCalledTimes(1)
  })

  it('a transport closed after the child exited cleanly still signals the process group', async () => {
    const t = setup()
    const transport = new StdioTransport({
      command: 'x',
      args: [],
      env: {},
      spawn: t.sup.spawn,
      killTree: t.sup.killTree,
      graceMs: 5
    })
    await transport.start()
    const child = t.children[0]
    child.exitCode = 0
    child.emit('exit', 0, null)
    await transport.close()
    expect(t.killTree).toHaveBeenCalledWith(child)
    expect(t.sup.liveCount()).toBe(0)
  })
})

describe('killTreeNow', () => {
  it('posix: SIGKILLs the process group immediately, falling back to the pid', () => {
    const kill = vi.fn((pid: number) => {
      if (pid < 0) throw new Error('ESRCH')
    })
    killTreeNow({ pid: 55 }, { platform: 'linux', killWindowsProcessTree: vi.fn(), kill, setTimer: vi.fn() })
    expect(kill).toHaveBeenNthCalledWith(1, -55, 'SIGKILL')
    expect(kill).toHaveBeenNthCalledWith(2, 55, 'SIGKILL')
  })

  it('win32: taskkill tree', () => {
    const tree = vi.fn()
    killTreeNow({ pid: 56 }, { platform: 'win32', killWindowsProcessTree: tree, kill: vi.fn(), setTimer: vi.fn() })
    expect(tree).toHaveBeenCalledWith(56)
  })
})
