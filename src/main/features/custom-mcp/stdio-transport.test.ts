import { spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResponseTooLargeError } from '../../mcp/mcpClient'
import { StdioTransport, type StdioChild, type StdioSpawn, type StdioSpawnOptions } from './stdio-transport'

class FakeChild extends EventEmitter implements StdioChild {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = 4242
  exitCode: number | null = null
}

function fakeSpawn() {
  const child = new FakeChild()
  const calls: Array<{ command: string; args: readonly string[]; options: StdioSpawnOptions }> = []
  const spawn: StdioSpawn = (command, args, options) => {
    calls.push({ command, args, options })
    return child
  }
  return { child, calls, spawn }
}

const FIXTURE = fileURLToPath(new URL('./__fixtures__/fake-stdio-server.mjs', import.meta.url))

function realTransport(mode: string, extra: { maxLineBytes?: number } = {}) {
  return new StdioTransport({
    command: process.execPath,
    args: [FIXTURE, mode],
    env: { PATH: process.env.PATH ?? '' },
    spawn: (c, a, o) => nodeSpawn(c, [...a], o) as unknown as StdioChild,
    killTree: (child) => {
      try {
        process.kill(child.pid as number, 'SIGKILL')
      } catch {
        /* already gone */
      }
    },
    graceMs: 500,
    ...extra
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('StdioTransport (injected spawn)', () => {
  it('spawns with shell:false, windowsHide:true and an argument array', async () => {
    const f = fakeSpawn()
    const t = new StdioTransport({
      command: '/abs/server',
      args: ['--a', 'b c'],
      env: { PATH: '/bin' },
      spawn: f.spawn,
      killTree: vi.fn()
    })
    await t.start()
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].command).toBe('/abs/server')
    expect(Array.isArray(f.calls[0].args)).toBe(true)
    expect(f.calls[0].args).toEqual(['--a', 'b c'])
    expect(f.calls[0].options.shell).toBe(false)
    expect(f.calls[0].options.windowsHide).toBe(true)
    expect(f.calls[0].options.env).toEqual({ PATH: '/bin' })
  })

  it('send writes a newline-framed JSON-RPC message and onmessage parses stdout', async () => {
    const f = fakeSpawn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree: vi.fn() })
    const got: unknown[] = []
    t.onmessage = (m) => got.push(m)
    await t.start()
    const written: string[] = []
    f.child.stdin.on('data', (d) => written.push(d.toString()))
    await t.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(written.join('')).toBe('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
    f.child.stdout.write('{"jsonrpc":"2.0","id":1,"result":{}}\n{"jsonrpc":"2.0",')
    f.child.stdout.write('"id":2,"result":{}}\n')
    await new Promise((r) => setImmediate(r))
    expect(got).toHaveLength(2)
  })

  it('a stdout line over the cap raises ResponseTooLargeError and closes', async () => {
    const f = fakeSpawn()
    const killTree = vi.fn()
    const t = new StdioTransport({
      command: 'x',
      args: [],
      env: {},
      spawn: f.spawn,
      killTree,
      maxLineBytes: 1024 * 1024,
      graceMs: 10
    })
    const errors: unknown[] = []
    const onclose = vi.fn()
    t.onerror = (e) => errors.push(e)
    t.onclose = onclose
    await t.start()
    f.child.stdout.write(Buffer.alloc(1024 * 1024 + 1, 0x61))
    await new Promise((r) => setTimeout(r, 30))
    expect(errors.some((e) => e instanceof ResponseTooLargeError)).toBe(true)
    expect(onclose).toHaveBeenCalledTimes(1)
    expect(killTree).toHaveBeenCalled()
  })

  it('counts and discards stderr, never logging it', async () => {
    const f = fakeSpawn()
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    ]
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree: vi.fn() })
    const errors: unknown[] = []
    t.onerror = (e) => errors.push(e)
    await t.start()
    f.child.stderr.write('secret-ish stderr text')
    await new Promise((r) => setImmediate(r))
    expect(t.stderrBytes).toBe('secret-ish stderr text'.length)
    expect(errors).toHaveLength(0)
    for (const s of spies) expect(s).not.toHaveBeenCalled()
    for (const s of spies) s.mockRestore()
  })

  it('close ends stdin, waits 2s, then calls killTree', async () => {
    vi.useFakeTimers()
    const f = fakeSpawn()
    const killTree = vi.fn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree })
    await t.start()
    const ended = vi.fn()
    f.child.stdin.on('finish', ended)
    const closing = t.close()
    await vi.advanceTimersByTimeAsync(1999)
    expect(ended).toHaveBeenCalled()
    expect(killTree).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    await closing
    expect(killTree).toHaveBeenCalledTimes(1)
    expect(killTree).toHaveBeenCalledWith(f.child)
  })

  it('close still signals the process group when the child exits cleanly within the grace period (F5 orphans)', async () => {
    const f = fakeSpawn()
    const killTree = vi.fn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree })
    await t.start()
    const closing = t.close()
    f.child.exitCode = 0
    f.child.emit('exit', 0, null)
    await closing
    expect(killTree).toHaveBeenCalledTimes(1)
    expect(killTree).toHaveBeenCalledWith(f.child)
  })

  it('close after an unrequested clean exit also signals the group, once', async () => {
    const f = fakeSpawn()
    const killTree = vi.fn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree })
    await t.start()
    f.child.exitCode = 0
    f.child.emit('exit', 0, null)
    await t.close()
    await t.close()
    expect(killTree).toHaveBeenCalledTimes(1)
  })

  it('never signals when nothing was spawned', async () => {
    const f = fakeSpawn()
    const killTree = vi.fn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree })
    await t.close()
    expect(killTree).not.toHaveBeenCalled()
  })

  it('passes the cwd to spawn only when given (F3)', async () => {
    const f = fakeSpawn()
    const t = new StdioTransport({
      command: 'x',
      args: [],
      env: {},
      spawn: f.spawn,
      killTree: vi.fn(),
      cwd: '/opt/srv'
    })
    await t.start()
    expect(f.calls[0].options.cwd).toBe('/opt/srv')
    const g = fakeSpawn()
    await new StdioTransport({ command: 'x', args: [], env: {}, spawn: g.spawn, killTree: vi.fn() }).start()
    expect('cwd' in g.calls[0].options).toBe(false)
  })

  it('a spawn error surfaces through onerror', async () => {
    const f = fakeSpawn()
    const t = new StdioTransport({ command: 'x', args: [], env: {}, spawn: f.spawn, killTree: vi.fn() })
    const errors: unknown[] = []
    t.onerror = (e) => errors.push(e)
    await t.start()
    f.child.emit('error', new Error('ENOENT'))
    expect(errors).toHaveLength(1)
  })
})

describe('StdioTransport against the fixture server', () => {
  it('initialize, tools/list and tools/call succeed', async () => {
    const client = new Client({ name: 't', version: '0' })
    await client.connect(realTransport('ok'))
    const list = await client.listTools()
    expect(list.tools[0].name).toBe('search')
    const res = await client.callTool({ name: 'search', arguments: { query: 'q' } })
    expect(JSON.stringify(res)).toContain('pong')
    await client.close()
  }, 20000)

  it('hang mode times out', async () => {
    const client = new Client({ name: 't', version: '0' })
    await client.connect(realTransport('hang'))
    await expect(client.callTool({ name: 'search', arguments: {} }, undefined, { timeout: 300 })).rejects.toThrow(
      /timed out/i
    )
    await client.close()
  }, 20000)

  it('crash mode errors the pending call', async () => {
    const client = new Client({ name: 't', version: '0' })
    await client.connect(realTransport('crash'))
    await expect(client.callTool({ name: 'search', arguments: {} })).rejects.toThrow()
    await client.close()
  }, 20000)

  it('flood mode is capped with ResponseTooLargeError', async () => {
    const t = realTransport('flood')
    const errors: unknown[] = []
    const client = new Client({ name: 't', version: '0' })
    await client.connect(t)
    const prev = t.onerror
    t.onerror = (e) => {
      errors.push(e)
      prev?.(e)
    }
    await expect(client.callTool({ name: 'search', arguments: {} })).rejects.toThrow()
    expect(errors.some((e) => e instanceof ResponseTooLargeError)).toBe(true)
    await client.close()
  }, 20000)
})
