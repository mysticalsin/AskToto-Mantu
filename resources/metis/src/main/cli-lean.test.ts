import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

// Same harness shape as cli.test.ts: a controllable spawn, a mocked temp dir, no real CLI is ever run.
const h = vi.hoisted(() => ({ execFileImpl: vi.fn(), spawnImpl: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

const fsp = vi.hoisted(() => ({ mkdtemp: vi.fn(), rm: vi.fn() }))
vi.mock('node:fs/promises', async (importActual) => {
  const actual = await importActual<typeof import('node:fs/promises')>()
  return { ...actual, mkdtemp: fsp.mkdtemp, rm: fsp.rm }
})

vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { execFile, spawn: h.spawnImpl }
})

import { CLI_CONFIGS, clearBinCache, cmdShimSpawn, runCliStream } from './cli'

let liveStream: { abort: () => void } | undefined
afterEach(() => {
  try {
    liveStream?.abort()
  } catch {
    /* already settled */
  }
  liveStream = undefined
})

function fakeChild() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdin: { on: vi.fn(), write: vi.fn(), end: vi.fn() },
    stdout,
    stderr,
    pid: 4242,
    kill: vi.fn()
  })
  return { child, stdout, stderr }
}

const line = (obj: unknown): string => `${JSON.stringify(obj)}\n`
const hasPair = (args: string[], flag: string, value: string): boolean =>
  args.some((a, i) => a === flag && args[i + 1] === value)

const CODEX_BASE = 'gpt-6-luna'
const CODEX_THINK = 'gpt-6.1-terra'
const NEUTRAL_CWD = '/tmp/asktoto-cli-neutral'

describe('claude-cli lean spawn', () => {
  const REAL_PLATFORM = process.platform
  const savedEnv = { ...process.env }
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
    fsp.mkdtemp.mockReset()
    fsp.rm.mockReset()
    h.execFileImpl.mockResolvedValue({ stdout: '/usr/local/bin/claude\n', stderr: '' })
    fsp.mkdtemp.mockResolvedValue(NEUTRAL_CWD)
    fsp.rm.mockResolvedValue(undefined)
  })
  afterEach(() => {
    process.env = { ...savedEnv }
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })

  it('skips the user MCP servers, settings sources and session files', () => {
    const args = CLI_CONFIGS['claude-cli']!.buildArgs({ model: 'haiku' })
    expect(args).toContain('--strict-mcp-config')
    expect(hasPair(args, '--setting-sources', '')).toBe(true)
    expect(args).toContain('--no-session-persistence')
  })

  it('keeps the tool lockdown and the model flag next to the lean flags', () => {
    const args = CLI_CONFIGS['claude-cli']!.buildArgs({ model: 'haiku' })
    expect(hasPair(args, '--allowedTools', '')).toBe(true)
    expect(hasPair(args, '--disallowedTools', '*')).toBe(true)
    expect(hasPair(args, '--model', 'haiku')).toBe(true)
  })

  it('spawns in an app-owned empty directory, never the inherited cwd', async () => {
    const { child } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    liveStream = runCliStream({
      providerId: 'claude-cli',
      model: 'haiku',
      system: '',
      prompt: 'hi',
      handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
    const spawnOpts = h.spawnImpl.mock.calls[0][2] as { cwd?: string }
    expect(spawnOpts.cwd).toBe(NEUTRAL_CWD)
    expect(spawnOpts.cwd).not.toBe(process.cwd())
  })

  it('leaves authentication alone: HOME is kept and the API key variables are still stripped', async () => {
    process.env.ANTHROPIC_API_KEY = 'fake-anthropic-key-for-test'
    process.env.ANTHROPIC_AUTH_TOKEN = 'fake-anthropic-token-for-test'
    const { child } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    liveStream = runCliStream({
      providerId: 'claude-cli',
      model: 'haiku',
      system: '',
      prompt: 'hi',
      handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
    const env = (h.spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.HOME).toBe(process.env.HOME)
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  })
})

describe('codex-cli args per tier', () => {
  it('base: the fast model with low reasoning effort and no MCP servers', () => {
    const args = CLI_CONFIGS['codex-cli']!.buildArgs({ model: CODEX_BASE })
    expect(hasPair(args, '-m', CODEX_BASE)).toBe(true)
    expect(hasPair(args, '-c', 'model_reasoning_effort=low')).toBe(true)
    expect(hasPair(args, '-c', 'mcp_servers={}')).toBe(true)
  })

  it('think and deep: the next tier up with medium reasoning effort and no MCP servers', () => {
    const args = CLI_CONFIGS['codex-cli']!.buildArgs({ model: CODEX_THINK })
    expect(hasPair(args, '-m', CODEX_THINK)).toBe(true)
    expect(hasPair(args, '-c', 'model_reasoning_effort=medium')).toBe(true)
    expect(hasPair(args, '-c', 'mcp_servers={}')).toBe(true)
  })

  it('keeps the MCP override when no model is set, and keeps the shell tool off', () => {
    const args = CLI_CONFIGS['codex-cli']!.buildArgs({ model: '' })
    expect(args).not.toContain('-m')
    expect(hasPair(args, '-c', 'mcp_servers={}')).toBe(true)
    expect(args).toContain('features.shell_tool=false')
  })

  it('stays launchable through a Windows .cmd shim (no quote characters in any arg)', () => {
    for (const model of [CODEX_BASE, CODEX_THINK]) {
      const args = CLI_CONFIGS['codex-cli']!.buildArgs({ model })
      expect(() => cmdShimSpawn('C:\\npm\\codex.cmd', args)).not.toThrow()
    }
  })
})

describe('codex-cli retries once without -m when the model is not supported', () => {
  const REAL_PLATFORM = process.platform
  const NOT_SUPPORTED = "The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT account."
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
    fsp.mkdtemp.mockReset()
    fsp.rm.mockReset()
    h.execFileImpl.mockResolvedValue({ stdout: '/usr/local/bin/codex\n', stderr: '' })
    fsp.mkdtemp.mockResolvedValue('/tmp/asktoto-cli-codex')
    fsp.rm.mockResolvedValue(undefined)
  })
  afterEach(() => Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true }))

  function start(model = CODEX_BASE) {
    const first = fakeChild()
    const second = fakeChild()
    h.spawnImpl.mockReturnValueOnce(first.child).mockReturnValueOnce(second.child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({ providerId: 'codex-cli', model, system: '', prompt: 'hi', handlers })
    return { first, second, handlers }
  }

  it('retries on a turn.failed that names the model as not supported, keeping effort and MCP overrides', async () => {
    const { first, second, handlers } = start()
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))
    expect(hasPair(h.spawnImpl.mock.calls[0][1] as string[], '-m', CODEX_BASE)).toBe(true)

    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))

    const retryArgs = h.spawnImpl.mock.calls[1][1] as string[]
    expect(retryArgs).not.toContain('-m')
    expect(hasPair(retryArgs, '-c', 'model_reasoning_effort=low')).toBe(true)
    expect(hasPair(retryArgs, '-c', 'mcp_servers={}')).toBe(true)
    expect(handlers.onError).not.toHaveBeenCalled()

    second.stdout.write(line({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }))
    second.child.emit('close', 0)
    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1))
    expect(handlers.onDelta).toHaveBeenCalledWith('ok')
    expect(handlers.onError).not.toHaveBeenCalled()
  })

  it('retries on an error event that names the model as not supported', async () => {
    const { first } = start(CODEX_THINK)
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(line({ type: 'error', message: NOT_SUPPORTED }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))

    const retryArgs = h.spawnImpl.mock.calls[1][1] as string[]
    expect(retryArgs).not.toContain('-m')
    expect(hasPair(retryArgs, '-c', 'model_reasoning_effort=medium')).toBe(true)
  })

  it('does not retry on any other failure', async () => {
    const { first, handlers } = start()
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stderr.write('network unreachable')
    first.stdout.write(line({ type: 'turn.failed', error: { message: 'rate limit reached' } }))
    first.child.emit('close', 1)
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(h.spawnImpl).toHaveBeenCalledTimes(1)
    expect(handlers.onDone).not.toHaveBeenCalled()
  })

  it('retries only once: a second not-supported failure is reported', async () => {
    const { first, second, handlers } = start()
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))
    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))

    second.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(h.spawnImpl).toHaveBeenCalledTimes(2)
    expect(handlers.onError.mock.calls[0][0]).toContain('not supported')
  })

  it('does not retry once answer text has already reached the stream', async () => {
    const { first, handlers } = start()
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(line({ type: 'item.completed', item: { type: 'agent_message', text: 'partial' } }))
    await vi.waitFor(() => expect(handlers.onDelta).toHaveBeenCalledWith('partial'))
    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(h.spawnImpl).toHaveBeenCalledTimes(1)
  })
})
