import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAIN_CONNECTOR_IPC } from '@shared/brain-connectors'
import type { McpConnection } from '@shared/mcp-connections'
import type { StdioSpawn } from '../features/custom-mcp'
import { isLocalProgramRunning, onLocalProgramExit, stopLocalProgram } from '../features/brain-connections/connect'
import { crash, scriptedChild } from '../features/brain-connections/local-program.fixtures'
import { readSavedBrainConnection } from '../features/brain-connections/read-live'
import { idleLocalPrograms, migrateLegacyBidstackConnection } from '@shared/settings-migrations'
import { readModuleSource } from '../../test-helpers/module-source'
import { registerBrainConnectorIpc, type BrainConnectorIpcDeps } from './brain-connectors'

const spy = vi.spyOn(process, 'once')
const ids = ['aabbccddeeff0011', 'bbccddeeff001122', 'ccddeeff00112233']
const live = new Set<string>()
afterEach(() => {
  for (const id of live) stopLocalProgram(id)
  live.clear()
  spy.mockClear()
})

const payload = {
  label: 'Notes',
  endpointUrl: '',
  apiKey: '',
  authHeaderName: '',
  commandArgv: ['node', 'server.mjs'],
  commandConfirmed: true
}

function row(id: string): McpConnection {
  return {
    id,
    kind: 'custom',
    label: id,
    endpointUrl: 'https://x.example.test/mcp',
    connected: true,
    tools: ['t'],
    extraHeaders: {}
  }
}

function harness(opts: {
  rows?: McpConnection[]
  spawns: unknown[]
  setMcpApiKey?: () => void
  firstId?: number
  rule?: () => string | null
}) {
  let rows: McpConnection[] = opts.rows ?? []
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<any>>()
  const writes: McpConnection[][] = []
  let n = 0
  let made = opts.firstId ?? 0
  const spawn = ((...args: unknown[]) => (opts.spawns[n++] as (...a: unknown[]) => unknown)(...args)) as StdioSpawn
  const deps: BrainConnectorIpcDeps = {
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) } as never,
    assertMainWindow: () => undefined,
    requireAuth: () => true,
    getSettings: () => ({ mcpConnections: rows }),
    setSettings: (patch) => {
      rows = patch.mcpConnections
      writes.push(rows)
    },
    setMcpApiKey: opts.setMcpApiKey ?? (() => undefined),
    connectMcp: vi.fn(async () => ({ ok: true, tools: [] })),
    auditLog: () => undefined,
    // As the real one: whoever asks while there is a rule stops what still runs.
    ownServersRule: async () => {
      const rule = opts.rule?.() ?? null
      if (rule) onLocalProgramExit()
      return rule
    },
    spawn,
    newId: () => ids[made++ % ids.length] as string
  }
  registerBrainConnectorIpc(deps)
  const connect = async (extra: Record<string, unknown> = {}) => {
    const result = await handlers.get(BRAIN_CONNECTOR_IPC.customConnect)!({}, { ...payload, ...extra })
    if (result.ok) live.add(result.id)
    return result
  }
  const drop = (id: string): void => {
    rows = rows.filter((saved) => saved.id !== id)
  }
  return { connect, rows: () => rows, drop, writes, askedServer: deps.connectMcp }
}

describe('Connect while the company decides which tool servers run', () => {
  const REFUSED = { ok: false, error: 'Blocked by your organisation. (rule: customMcp.serverNotListed)' }

  it('starts no program, asks no server and saves nothing', async () => {
    const program = scriptedChild('Alpha')
    const h = harness({ spawns: [program.spawn], rule: () => 'customMcp.serverNotListed' })
    expect(await h.connect()).toEqual(REFUSED)
    expect(await h.connect({ endpointUrl: 'https://x.example.test/mcp', commandArgv: [] })).toEqual(REFUSED)
    expect(program.spawn).not.toHaveBeenCalled()
    expect(h.askedServer).not.toHaveBeenCalled()
    expect(h.writes).toEqual([])
  })

  it('does not start a program again that was saved before', async () => {
    const program = scriptedChild('Alpha')
    const saved = { ...row(`c-${ids[0]}`), endpointUrl: '', connected: false, commandArgv: ['node', 'server.mjs'] }
    const h = harness({ rows: [saved], spawns: [program.spawn], rule: () => 'customMcp.serverNotListed' })
    expect(await h.connect({ connectionId: saved.id })).toEqual(REFUSED)
    expect(program.spawn).not.toHaveBeenCalled()
    expect(h.rows()).toEqual([saved])
  })

  it('counts a rule that arrives while it connects: the program ends again and nothing is saved', async () => {
    const program = scriptedChild('Alpha')
    const started = () => program.spawn.mock.calls.length > 0
    const h = harness({ spawns: [program.spawn], rule: () => (started() ? 'customMcp.serverNotListed' : null) })
    expect(await h.connect()).toEqual(REFUSED)
    expect(program.child.kill).toHaveBeenCalled()
    expect(isLocalProgramRunning(`c-${ids[0]}`)).toBe(false)
    expect(h.writes).toEqual([])
  })

  it('counts it for a server on the network as well, and stores no token', async () => {
    const setMcpApiKey = vi.fn()
    const asked = () => vi.mocked(h.askedServer).mock.calls.length > 0
    const h = harness({
      spawns: [],
      setMcpApiKey,
      rule: () => (asked() ? 'customMcp.serverNotListed' : null)
    })
    const server = { endpointUrl: 'https://x.example.test/mcp', commandArgv: [], apiKey: 'synthetic-token' }
    expect(await h.connect(server)).toEqual(REFUSED)
    expect(h.askedServer).toHaveBeenCalledTimes(1)
    expect(setMcpApiKey).not.toHaveBeenCalled()
    expect(h.writes).toEqual([])
  })
})

describe('Connect on a local program keeps the row and the process together', () => {
  it('returns the saved list with the new row connected, and the first row stays connected', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const h = harness({ spawns: [a.spawn, b.spawn] })
    const first = await h.connect()
    const second = await h.connect()
    expect(first.ok && second.ok).toBe(true)
    expect(a.child.kill).not.toHaveBeenCalled()
    expect(second.connections).toEqual(h.rows())
    expect(h.rows().map((r) => [r.id, r.connected])).toEqual([
      [first.id, true],
      [second.id, true]
    ])
    expect(second.connections.every((r: McpConnection) => r.endpointUrl === '')).toBe(true)
  })

  it('kills only the new child and does not change settings when the 10-connection cap refuses the save', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const h = harness({ spawns: [a.spawn, b.spawn] })
    const first = await h.connect()
    expect(first.ok).toBe(true)
    const full = [...h.rows(), ...Array.from({ length: 9 }, (_, i) => row(`c-00000000000000${i}${i}`))]
    const h2 = harness({ rows: full, spawns: [b.spawn], firstId: 1 })
    const refused = await h2.connect()
    expect(refused.ok).toBe(false)
    expect(b.child.kill).toHaveBeenCalledTimes(1)
    expect(a.child.kill).not.toHaveBeenCalled()
    expect(h2.writes).toEqual([])
    expect((await readSavedBrainConnection(h.rows()[0]!, 'x')).join('\n')).toContain('Alpha')
  })

  it('kills only the new child and saves nothing when the key write throws', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const h = harness({ spawns: [a.spawn, b.spawn] })
    expect((await h.connect()).ok).toBe(true)
    const writes = h.writes.length
    const h2 = harness({
      rows: h.rows(),
      spawns: [b.spawn],
      firstId: 1,
      setMcpApiKey: () => {
        throw new Error('keychain locked secret-token-1234')
      }
    })
    const failed = await h2.connect({ apiKey: 'secret-token-1234' })
    expect(failed.ok).toBe(false)
    expect(JSON.stringify(failed)).not.toContain('secret-token-1234')
    expect(b.child.kill).toHaveBeenCalledTimes(1)
    expect(a.child.kill).not.toHaveBeenCalled()
    expect(h2.writes).toEqual([])
    expect(h.writes.length).toBe(writes)
  })

  it('saves that row as disconnected with no tools, once, when its own program exits', async () => {
    const a = scriptedChild('Alpha')
    const b = scriptedChild('Beta')
    const h = harness({ spawns: [a.spawn, b.spawn] })
    const first = await h.connect()
    const second = await h.connect()
    const before = h.writes.length
    crash(a.child)
    crash(a.child)
    expect(h.writes.length).toBe(before + 1)
    const byId = Object.fromEntries(h.rows().map((r) => [r.id, r]))
    expect(byId[first.id]).toMatchObject({ connected: false, tools: [] })
    expect(byId[second.id]).toMatchObject({ connected: true, tools: ['search'] })
    expect(await readSavedBrainConnection(byId[first.id]!, 'x')).toEqual([])
  })

  it('does not save connected when the program exits before the row is saved', async () => {
    const a = scriptedChild('Alpha')
    const h = harness({ spawns: [a.spawn] })
    // The handler reads the clock once the program has listed its tools and before it saves the row.
    // The program exits at exactly that point.
    let exited = false
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
      if (!exited && isLocalProgramRunning(`c-${ids[0]}`)) {
        exited = true
        crash(a.child)
      }
      return 1_700_000_000_000
    })
    try {
      const result = await h.connect()
      expect(exited).toBe(true)
      expect(result.ok).toBe(false)
      expect(h.rows().some((r) => r.connected)).toBe(false)
      expect(h.writes).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })

  it('Connect on a saved disconnected local row reuses that row: one spawn, same id, same list length', async () => {
    const a = scriptedChild('Alpha')
    const saved: McpConnection = {
      id: `c-${ids[0]}`,
      kind: 'custom',
      label: 'Notes',
      endpointUrl: '',
      connected: false,
      tools: [],
      extraHeaders: {},
      commandArgv: ['node', 'server.mjs']
    }
    const h = harness({ rows: [row(`c-${ids[1]}`), saved], spawns: [a.spawn], firstId: 2 })
    const result = await h.connect({ connectionId: saved.id, commandArgv: [], commandConfirmed: false })
    expect(result.ok).toBe(true)
    expect(a.spawn).toHaveBeenCalledTimes(1)
    expect(a.spawn.mock.calls[0]?.slice(0, 2)).toEqual(['node', ['server.mjs']])
    expect(result.id).toBe(saved.id)
    expect(h.rows()).toHaveLength(2)
    expect(h.rows().map((r) => r.id)).toEqual([`c-${ids[1]}`, saved.id])
    expect(h.rows()[1]).toMatchObject({ connected: true, label: 'Notes', tools: ['search'] })
  })

  it('a row that is removed while it connects stays away, and its program ends', async () => {
    const program = scriptedChild('Alpha')
    const saved = { ...row(`c-${ids[0]}`), endpointUrl: '', connected: false, commandArgv: ['node', 'server.mjs'] }
    const spawnAfterRemove = (...args: unknown[]): unknown => {
      h.drop(saved.id)
      return (program.spawn as unknown as (...a: unknown[]) => unknown)(...args)
    }
    const h = harness({ rows: [saved], spawns: [spawnAfterRemove] })
    expect(await h.connect({ connectionId: saved.id })).toEqual({
      ok: false,
      error: 'That connection is not saved. Add it again.'
    })
    expect(program.child.kill).toHaveBeenCalled()
    expect(isLocalProgramRunning(saved.id)).toBe(false)
    expect(h.rows()).toEqual([])
    expect(h.writes).toEqual([])
  })

  it('refuses a reconnect id that is not a saved local row, and spawns nothing', async () => {
    const a = scriptedChild('Alpha')
    const h = harness({ rows: [row(`c-${ids[1]}`)], spawns: [a.spawn] })
    const result = await h.connect({ connectionId: `c-${ids[1]}` })
    expect(result.ok).toBe(false)
    expect(a.spawn).not.toHaveBeenCalled()
  })

  it('reads connected on every settings load in this process, and disconnected after a relaunch', async () => {
    const a = scriptedChild('Alpha')
    const h = harness({ spawns: [a.spawn] })
    const first = await h.connect()
    expect(first.ok).toBe(true)
    for (let i = 0; i < 3; i++) {
      const raw: Record<string, unknown> = { mcpConnections: structuredClone(h.rows()) }
      migrateLegacyBidstackConnection(raw)
      expect((raw.mcpConnections as McpConnection[])[0]).toMatchObject({ connected: true, tools: ['search'] })
    }
    // A relaunch starts with an empty registry. Nothing spawns while settings load.
    const relaunched: Record<string, unknown> = { mcpConnections: structuredClone(h.rows()) }
    idleLocalPrograms(relaunched, new Set())
    expect((relaunched.mcpConnections as McpConnection[])[0]).toMatchObject({ connected: false, tools: [] })
    expect(a.spawn).toHaveBeenCalledTimes(1)
  })

  it('in the app, Connect gets the rule of the owner wiring, and Disconnect keeps a row whose key is still there', () => {
    const index = readModuleSource(__dirname, '../index').text
    const part = (start: string): string =>
      index.slice(index.indexOf(start), index.indexOf('\n  })', index.indexOf(start)))
    expect(part('registerBrainConnectorIpc({')).toContain('ownServersRule: owners.ownServersRule')
    const disconnect = part('ipcMain.handle(IPC.mcpDisconnect,')
    expect(disconnect).toContain('remove: remove && keyRemoved && refreshRemoved')
    expect(disconnect).toContain('mcpConnections: afterDisconnect(getSettings().mcpConnections, gone)')
  })
})
