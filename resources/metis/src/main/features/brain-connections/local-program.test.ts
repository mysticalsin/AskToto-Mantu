import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { McpConnection } from '@shared/mcp-connections'
import type { StdioSpawn } from '../custom-mcp'
import { createCoachSources } from '../live-coach'
import * as connectApi from './connect'
import { connectCustomMcp, type CustomConnectDeps } from './connect'
import { readSavedBrainConnection } from './read-live'

const TOKEN = 'fixture-token-9f3a-not-a-real-secret'
const NOW = Date.UTC(2026, 10, 29, 18, 5)
const exitOnce = vi.spyOn(process, 'once')
afterAll(() => exitOnce.mockRestore())

interface Rpc {
  id?: number
  method?: string
  params?: { protocolVersion?: string }
}

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  kill = vi.fn(() => {
    this.exitCode = 0
    this.emit('exit', 0, null)
    this.emit('close', 0, null)
    return true
  })
}

function scriptedChild(text: string): { child: FakeChild; spawn: ReturnType<typeof vi.fn> } {
  const child = new FakeChild()
  let buf = ''
  child.stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim()) answer(JSON.parse(line) as Rpc)
      nl = buf.indexOf('\n')
    }
  })
  const answer = (msg: Rpc): void => {
    if (msg.id === undefined) return
    let result: unknown
    if (msg.method === 'initialize') {
      result = {
        protocolVersion: msg.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '0' }
      }
    } else if (msg.method === 'tools/list') {
      result = {
        tools: [
          {
            name: 'search',
            description: 'fake',
            inputSchema: { type: 'object', properties: { query: { type: 'string' } } }
          }
        ]
      }
    } else if (msg.method === 'tools/call') {
      result = { content: [{ type: 'text', text }] }
    } else return
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`)
  }
  return { child, spawn: vi.fn(() => child) }
}

function failingChild(event: 'error' | 'exit'): { spawn: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> } {
  const kill = vi.fn(() => true)
  const handlers: Record<string, Array<(...args: unknown[]) => void>> = {}
  const child = {
    stdin: {
      write(_chunk: string, cb?: (err?: Error | null) => void) {
        cb?.()
        return true
      },
      end() {},
      on() {
        return child
      },
      once(_event: string, listener: () => void) {
        listener()
        return child
      }
    },
    stdout: {
      on() {
        return child
      }
    },
    stderr: {
      on() {
        return child
      }
    },
    exitCode: null as number | null,
    on(name: string, listener: (...args: unknown[]) => void) {
      ;(handlers[name] ??= []).push(listener)
      return child
    },
    kill
  }
  const spawn = vi.fn(() => {
    queueMicrotask(() => {
      if (event === 'error') {
        for (const listener of handlers.error ?? []) listener(new Error(`spawn failed ${TOKEN}`))
      } else {
        for (const listener of handlers.exit ?? []) listener(1)
      }
    })
    return child
  })
  return { spawn, kill }
}

function deps(spawn: unknown, newId = () => 'aabbccddeeff0011'): CustomConnectDeps {
  return {
    connect: vi.fn(async () => ({ ok: true, tools: ['search'] })),
    observeHost: async (host: string) => host,
    now: () => NOW,
    newId,
    spawn: spawn as StdioSpawn
  }
}

const localInput = {
  label: 'Notes',
  endpointUrl: 'https://typed.example.test/mcp',
  apiKey: TOKEN,
  authHeaderName: '',
  commandArgv: ['node', 'server.mjs'],
  commandConfirmed: true
}

describe('a confirmed local program is the connection', () => {
  it('returns ok false and kills the child when spawn emits error on the next turn', async () => {
    const { spawn, kill } = failingChild('error')
    const result = await connectCustomMcp(localInput, deps(spawn))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).not.toContain(TOKEN)
    expect(kill).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(
      'node',
      ['server.mjs'],
      expect.objectContaining({ shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    )
  })

  it('returns ok false and kills the child when it exits before the tool list', async () => {
    const { spawn, kill } = failingChild('exit')
    const result = await connectCustomMcp(localInput, deps(spawn))
    expect(result.ok).toBe(false)
    expect(kill).toHaveBeenCalledTimes(1)
  })

  it('speaks MCP on the pipes and puts the tool text in coach tips without an https probe', async () => {
    const { spawn } = scriptedChild('Northwind')
    const live = deps(spawn)
    const started = await connectCustomMcp(localInput, live)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith(
      'node',
      ['server.mjs'],
      expect.objectContaining({ shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    )
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.entry.endpointUrl).toBe('')
    expect(started.entry.tools).toContain('search')
    expect(started.entry.commandArgv).toEqual(['node', 'server.mjs'])
    expect(JSON.stringify(started.entry)).not.toContain(TOKEN)
    expect(live.connect).not.toHaveBeenCalled()

    const httpsRead = vi.fn()
    const texts = await readSavedBrainConnection(started.entry, 'Northwind', { httpsRead })
    expect(texts.join('\n')).toContain('Northwind')
    expect(httpsRead).not.toHaveBeenCalled()

    const probe = vi.fn()
    const sources = createCoachSources({
      registry: { list: async () => [] },
      service: { callTool: probe } as never,
      settings: () => ({
        liveCoach: true,
        liveCoachSources: { [started.entry.id]: true },
        redactSensitive: true,
        mcpConnections: [started.entry]
      }),
      redact: (value: string) => value,
      readBrain: (conn, query) => readSavedBrainConnection(conn, query, { httpsRead: probe })
    })
    const tips = await sources.query({ meetingStartedAt: 1000, company: 'Northwind', topics: [] })
    expect(tips.map((tip) => tip.title)).toContain('Northwind')
    expect(probe).not.toHaveBeenCalled()
  })

  it('disconnect kills that child once, and app exit kills a live one', async () => {
    const { child, spawn } = scriptedChild('Northwind')
    const started = await connectCustomMcp(localInput, deps(spawn))
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const stop = (connectApi as { stopLocalProgram?: (id: string) => void }).stopLocalProgram
    const onExit = (connectApi as { onLocalProgramExit?: () => void }).onLocalProgramExit
    expect(typeof stop).toBe('function')
    expect(typeof onExit).toBe('function')
    if (!stop || !onExit) return
    stop(started.entry.id)
    stop(started.entry.id)
    expect(child.kill).toHaveBeenCalledTimes(1)

    const again = scriptedChild('Northwind')
    const second = await connectCustomMcp(
      localInput,
      deps(again.spawn, () => 'bbccddeeff001122')
    )
    expect(second.ok).toBe(true)
    onExit()
    onExit()
    expect(again.child.kill).toHaveBeenCalledTimes(1)
    expect(exitOnce).toHaveBeenCalledWith('exit', connectApi.onLocalProgramExit)
  })

  it('passes a validated Windows SystemRoot and strips parent secrets on win32', async () => {
    const realPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('SystemRoot', 'C:\\Users\\Public\\evil')
    vi.stubEnv('WINDIR', 'C:\\Users\\Public\\evil')
    vi.stubEnv('SystemDrive', 'C:')
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent-secret')
    try {
      const { spawn } = scriptedChild('Northwind')
      const started = await connectCustomMcp(
        localInput,
        deps(spawn, () => 'ccddeeff00112233')
      )
      expect(started.ok).toBe(true)
      const options = spawn.mock.calls[0]?.[2] as { env?: Record<string, string> } | undefined
      expect(options?.env?.SystemRoot).toBe('C:\\Windows')
      expect(options?.env?.WINDIR).toBe('C:\\Windows')
      expect(options?.env?.OPENAI_API_KEY).toBeUndefined()
      connectApi.stopLocalProgram('ccddeeff00112233')
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
      vi.unstubAllEnvs()
    }
  })
})

describe('the card saves the endpoint main probed', () => {
  it('says the program starts on Connect and stops on Disconnect', () => {
    const doc = readFileSync(new URL('../../../../docs/design/BRAIN-CONNECTORS.md', import.meta.url), 'utf8')
    expect(doc).toContain('stops on Disconnect')
    expect(doc).not.toContain('The app does not start that program.')
  })
})

describe('an https custom server does not spawn', () => {
  it('keeps the pinned client when argv is empty', async () => {
    const spawn = vi.fn()
    const live = deps(spawn)
    const saved = await connectCustomMcp(
      { ...localInput, endpointUrl: 'https://mcp.example.test/mcp', commandArgv: [], commandConfirmed: false },
      live
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.entry.endpointUrl).toBe('https://mcp.example.test/mcp')
    expect(spawn).not.toHaveBeenCalled()
    expect(live.connect).toHaveBeenCalledTimes(1)
  })
})
