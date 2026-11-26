import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

import { createDescendantPoller } from '../../infra/process/descendant-poller'
import { createRegisteredStdioSpawn } from './stdio-registered-spawn'

function fakeChild(pid?: number): ChildProcess {
  return Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess
}

function fakeRegistry() {
  return {
    sessionId: 's',
    path: '/x',
    recordIntent: vi.fn(),
    recordSpawned: vi.fn(async () => undefined),
    recordSupervisedSpawned: vi.fn(async () => undefined),
    recordObserved: vi.fn(),
    recordExited: vi.fn()
  }
}

describe('createRegisteredStdioSpawn', () => {
  it('registers the child on start, tracks descendants, and closes the records on exit', async () => {
    const registry = fakeRegistry()
    const child = fakeChild(10)
    const spawn = createRegisteredStdioSpawn({
      registry: () => registry,
      spawn: () => child,
      poller: createDescendantPoller({
        listLinks: async () => [{ pid: 11, ppid: 10 }],
        // Only the first (immediate) tick runs; a re-armed timer never fires in this test.
        schedule: (run, ms) => {
          if (ms === 0) queueMicrotask(run)
          return () => undefined
        }
      }),
      adapters: {
        getIdentity: async (pid) => ({
          pid,
          ppid: pid === 11 ? 10 : 1,
          osStartTime: '2026-01-01T00:00:00.000Z',
          exeRealpath: 'C:\\p.exe',
          args: []
        })
      }
    })
    expect(spawn('C:\\s.exe', ['a'], {})).toBe(child)
    expect(registry.recordSpawned).toHaveBeenCalledWith('custom-mcp-stdio', child, 'C:\\s.exe', ['a'])
    await vi.waitFor(() => expect(registry.recordObserved).toHaveBeenCalledTimes(1))
    child.emit('exit', 0)
    await vi.waitFor(() => expect(registry.recordExited).toHaveBeenCalledWith('custom-mcp-stdio', 10))
    expect(registry.recordExited).toHaveBeenCalledWith('custom-mcp-stdio-descendant', 11)
  })
  it('is a plain spawn when no registry is configured or the child has no pid', () => {
    const child = fakeChild(undefined)
    expect(createRegisteredStdioSpawn({ registry: () => null, spawn: () => child })('c', [], {})).toBe(child)
    const registry = fakeRegistry()
    createRegisteredStdioSpawn({ registry: () => registry, spawn: () => child })('c', [], {})
    expect(registry.recordSpawned).not.toHaveBeenCalled()
  })
})
