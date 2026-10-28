import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

import { createDescendantTracker, descendantsOf, parseLinks } from './descendant-tracker'
import type { ProcessIdentity } from './registry'

const ident = (pid: number): ProcessIdentity => ({
  pid,
  osStartTime: '2026-01-01T00:00:00.000Z',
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
    const getIdentity = vi.fn(async (pid: number) => ident(pid))
    const tracker = createDescendantTracker({
      registry: {
        recordObserved: (_n, i) => void observed.push(i.pid),
        recordExited: (_n, pid) => void exited.push(pid)
      },
      name: 'custom-mcp-stdio-descendant',
      rootPid: 1,
      adapters: { listLinks: async () => links, getIdentity }
    })
    await tracker.poll()
    links = [...links, { pid: 3, ppid: 2 }, { pid: 50, ppid: 49 }]
    await tracker.poll()
    await tracker.poll()
    expect(observed).toEqual([2, 3])
    expect(getIdentity).toHaveBeenCalledTimes(2)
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
        listLinks: async () => [
          { pid: 2, ppid: 1 },
          { pid: 3, ppid: 1 },
          { pid: 4, ppid: 1 }
        ],
        getIdentity: async (pid) => {
          if (pid === 2) return null
          if (pid === 3) return ident(99)
          throw new Error('boom')
        }
      }
    })
    await expect(tracker.poll()).resolves.toBeUndefined()
    expect(observed).toEqual([])
  })
})
