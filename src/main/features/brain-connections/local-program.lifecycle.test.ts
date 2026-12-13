import { afterAll, describe, expect, it, vi } from 'vitest'
import type { StdioSpawn } from '../custom-mcp'
import { connectCustomMcp, stopLocalProgram, type CustomConnectDeps } from './connect'
import { readSavedBrainConnection } from './read-live'
import { crash, scriptedChild } from '../../../test-helpers/local-program.fixtures'

const NOW = Date.UTC(2026, 10, 29, 18, 5)
const A = 'aabbccddeeff0011'
const B = 'bbccddeeff001122'
const spy = vi.spyOn(process, 'once')
afterAll(() => spy.mockRestore())

const input = {
  label: 'Notes',
  endpointUrl: '',
  apiKey: '',
  authHeaderName: '',
  commandArgv: ['node', 'server.mjs'],
  commandConfirmed: true
}

function deps(spawn: unknown, hex: string, onExit?: (id: string) => void): CustomConnectDeps {
  return {
    connect: vi.fn(async () => ({ ok: true, tools: [] })),
    observeHost: async (host: string) => host,
    now: () => NOW,
    newId: () => hex,
    spawn: spawn as StdioSpawn,
    ...(onExit ? { onExit } : {})
  }
}

describe('a local program belongs to its own connection row', () => {
  it('connecting B leaves A running and readable', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const first = await connectCustomMcp(input, deps(a.spawn, A))
    const second = await connectCustomMcp(input, deps(b.spawn, B))
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(a.child.kill).not.toHaveBeenCalled()
    expect(b.child.kill).not.toHaveBeenCalled()
    expect((await readSavedBrainConnection(first.entry, 'x')).join('\n')).toContain('Alpha')
    expect((await readSavedBrainConnection(second.entry, 'x')).join('\n')).toContain('Beta')
    stopLocalProgram(first.entry.id)
    expect(a.child.kill).toHaveBeenCalledTimes(1)
    expect(b.child.kill).not.toHaveBeenCalled()
    expect((await readSavedBrainConnection(second.entry, 'x')).join('\n')).toContain('Beta')
    stopLocalProgram(second.entry.id)
  })

  it('a second connect whose program fails to start does not kill the running one', async () => {
    const a = scriptedChild('Alpha')
    const first = await connectCustomMcp(input, deps(a.spawn, A))
    expect(first.ok).toBe(true)
    const bad = scriptedChild('Beta')
    bad.spawn.mockImplementation(() => {
      queueMicrotask(() => crash(bad.child))
      return bad.child
    })
    const second = await connectCustomMcp(input, deps(bad.spawn, B))
    expect(second.ok).toBe(false)
    expect(a.child.kill).not.toHaveBeenCalled()
    if (first.ok) stopLocalProgram(first.entry.id)
  })

  it('reports that row once when its own program exits, and then reads nothing from it', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const gone = vi.fn()
    const first = await connectCustomMcp(input, deps(a.spawn, A, gone))
    const second = await connectCustomMcp(input, deps(b.spawn, B, gone))
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    crash(a.child)
    crash(a.child)
    expect(gone).toHaveBeenCalledTimes(1)
    expect(gone).toHaveBeenCalledWith(first.entry.id)
    expect(await readSavedBrainConnection(first.entry, 'x')).toEqual([])
    expect((await readSavedBrainConnection(second.entry, 'x')).join('\n')).toContain('Beta')
    stopLocalProgram(second.entry.id)
  })

  it('a disconnect is not reported as an exit', async () => {
    const a = scriptedChild('Alpha')
    const gone = vi.fn()
    const first = await connectCustomMcp(input, deps(a.spawn, A, gone))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    stopLocalProgram(first.entry.id)
    expect(a.child.kill).toHaveBeenCalledTimes(1)
    expect(gone).not.toHaveBeenCalled()
  })
})
