import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

// On GitHub's Windows machine the program is really there: these tests say themselves whether there is one.
const winHelperMock = vi.hoisted(() => ({ winHelperSpec: vi.fn(), refuseWinHelper: vi.fn() }))
vi.mock('./win-helper', () => winHelperMock)
const execMock = vi.hoisted(() => vi.fn())
vi.mock('./registry', () => ({ execFileAsync: execMock, getProcessIdentity: vi.fn() }))

import {
  createDescendantTracker,
  descendantsOf,
  listProductionLinks,
  parseLinks,
  WINDOWS_LINKS_SCRIPT
} from './descendant-tracker'
import type { ProcessIdentity } from './registry'

const ident = (pid: number, ppid = 1, osStartTime = '2026-01-01T00:00:00.000Z'): ProcessIdentity => ({
  pid,
  ppid,
  osStartTime,
  exeRealpath: `C:\\x\\p${pid}.exe`,
  args: ['a']
})

describe('descendantsOf', () => {
  it('follows nested grandchildren and ignores unrelated processes, even ones sharing a parent pid elsewhere', () => {
    const links = [
      { pid: 2, ppid: 1 },
      { pid: 3, ppid: 2 },
      { pid: 4, ppid: 3 },
      { pid: 9, ppid: 8 },
      { pid: 10, ppid: 9 },
      { pid: 5, ppid: 1000 }
    ]
    expect(descendantsOf(1, links).sort()).toEqual([2, 3, 4])
  })
  it('does not loop on a self parent or a cycle', () => {
    expect(
      descendantsOf(1, [
        { pid: 1, ppid: 1 },
        { pid: 2, ppid: 1 },
        { pid: 3, ppid: 2 },
        { pid: 2, ppid: 3 }
      ]).sort()
    ).toEqual([2, 3])
  })
  it('parses `pid ppid` lines only', () => {
    expect(parseLinks('1 0\r\nbad\n 2   1 \n')).toEqual([
      { pid: 1, ppid: 0 },
      { pid: 2, ppid: 1 }
    ])
  })
})

describe('createDescendantTracker', () => {
  it('records each new descendant once with its own identity and closes them on stop', async () => {
    const observed: number[] = []
    const exited: number[] = []
    let links = [{ pid: 2, ppid: 1 }]
    const getIdentity = vi.fn(async (pid: number) => ident(pid, pid === 3 ? 2 : 1))
    const tracker = createDescendantTracker({
      registry: {
        recordObserved: (_n, i) => void observed.push(i.pid),
        recordExited: (_n, pid) => void exited.push(pid)
      },
      name: 'custom-mcp-stdio-descendant',
      rootPid: 1,
      adapters: { getIdentity }
    })
    await tracker.poll(links)
    links = [...links, { pid: 3, ppid: 2 }, { pid: 50, ppid: 49 }]
    await tracker.poll(links)
    await tracker.poll(links)
    expect(observed).toEqual([2, 3])
    expect(getIdentity).toHaveBeenCalledTimes(3) // the root once, then each new descendant once
    tracker.stop()
    expect(exited).toEqual([2, 3])
  })
  it('skips a descendant whose identity cannot be read or does not match, and never throws', async () => {
    const observed: number[] = []
    const tracker = createDescendantTracker({
      registry: { recordObserved: (_n, i) => void observed.push(i.pid), recordExited: () => undefined },
      name: 'n',
      rootPid: 1,
      adapters: {
        getIdentity: async (pid) => {
          if (pid === 2) return null
          if (pid === 3) return ident(99)
          throw new Error('boom')
        }
      }
    })
    await expect(
      tracker.poll([
        { pid: 2, ppid: 1 },
        { pid: 3, ppid: 1 },
        { pid: 4, ppid: 1 }
      ])
    ).resolves.toBeUndefined()
    expect(observed).toEqual([])
  })

  it('QA-2121 rejects a pid reused by an unrelated process or one that started before the root', async () => {
    const observed: number[] = []
    const tracker = createDescendantTracker({
      registry: { recordObserved: (_n, i) => void observed.push(i.pid), recordExited: () => undefined },
      name: 'n',
      rootPid: 1,
      adapters: {
        getIdentity: async (pid) => {
          if (pid === 1) return ident(1, 0, '2026-01-01T00:00:10.000Z')
          if (pid === 2) return ident(2, 777, '2026-01-01T00:00:11.000Z') // parent is not in the tree
          if (pid === 3) return ident(3, 1, '2026-01-01T00:00:05.000Z') // older than the root
          return ident(4, 1, '2026-01-01T00:00:11.000Z') // genuine child
        }
      }
    })
    await tracker.poll([
      { pid: 2, ppid: 1 },
      { pid: 3, ppid: 1 },
      { pid: 4, ppid: 1 }
    ])
    expect(observed).toEqual([4])
  })
  it('QA-2121 records nothing for a poll that is still in flight when stop() is called', async () => {
    const observed: number[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const tracker = createDescendantTracker({
      registry: { recordObserved: (_n, i) => void observed.push(i.pid), recordExited: () => undefined },
      name: 'n',
      rootPid: 1,
      adapters: {
        getIdentity: async (pid) => {
          if (pid === 2) await gate
          return ident(pid)
        }
      }
    })
    const polled = tracker.poll([{ pid: 2, ppid: 1 }])
    await Promise.resolve()
    tracker.stop()
    release()
    await polled
    expect(observed).toEqual([])
  })
})

describe('listProductionLinks on Windows', () => {
  const PROGRAM = { command: 'metis-win-helper.exe', args: ['process-links'] }
  const realPlatform = process.platform
  const setPlatform = (value: string): void =>
    void Object.defineProperty(process, 'platform', { value, configurable: true })
  const answer = (program: () => Promise<{ stdout: string }>): void =>
    void execMock.mockImplementation((command: string) =>
      command === PROGRAM.command ? program() : Promise.resolve({ stdout: '7 1\n' })
    )

  beforeEach(() => {
    setPlatform('win32')
    execMock.mockReset()
    winHelperMock.winHelperSpec.mockReset().mockReturnValue(PROGRAM)
    winHelperMock.refuseWinHelper.mockReset()
  })

  afterEach(() => {
    setPlatform(realPlatform)
  })

  it('takes the listing of the program', async () => {
    answer(async () => ({ stdout: '2 1\n3 2\n' }))
    expect(await listProductionLinks()).toEqual([
      { pid: 2, ppid: 1 },
      { pid: 3, ppid: 2 }
    ])
    expect(execMock).toHaveBeenCalledTimes(1)
    expect(winHelperMock.refuseWinHelper).not.toHaveBeenCalled()
  })

  it.each([
    ['fails', () => Promise.reject(Object.assign(new Error('boom'), { code: 3 }))],
    ['answers no process', () => Promise.resolve({ stdout: '' })]
  ])('refuses a program that %s and asks PowerShell', async (_label, program) => {
    answer(program)
    expect(await listProductionLinks()).toEqual([{ pid: 7, ppid: 1 }])
    expect(winHelperMock.refuseWinHelper).toHaveBeenCalledWith('process-links', expect.any(String))
    expect(execMock.mock.calls[1][1]).toContain(WINDOWS_LINKS_SCRIPT)
  })

  it('asks PowerShell alone when there is no program', async () => {
    winHelperMock.winHelperSpec.mockReturnValue(null)
    answer(async () => ({ stdout: '' }))
    expect(await listProductionLinks()).toEqual([{ pid: 7, ppid: 1 }])
    expect(execMock).toHaveBeenCalledTimes(1)
  })
})
