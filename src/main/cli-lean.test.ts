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
import { cliAskIdleMs, codexModelArgs, codexStepModel } from './cli-lean'
import { resetModelMemory } from '@shared/model-ladder'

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
    resetModelMemory()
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

  it('loads no tools at all: an answer needs none, and the tool set costs startup time', () => {
    const args = CLI_CONFIGS['claude-cli']!.buildArgs({ model: 'haiku' })
    expect(hasPair(args, '--tools', '')).toBe(true)
    expect(args).not.toContain('--bare')
  })

  it('stays launchable through a Windows .cmd shim with the empty tools value', () => {
    const args = CLI_CONFIGS['claude-cli']!.buildArgs({ model: 'haiku' })
    const target = cmdShimSpawn('C:\\npm\\claude.cmd', args)
    expect(target.args[3]).toContain('"--tools" ""')
  })

  it('turns off the CLI non-essential network traffic for the spawned child only', async () => {
    process.env.CLAUDE_CODE_SESSION = 'inherited-session'
    for (const providerId of ['claude-cli', 'codex-cli'] as const) {
      h.spawnImpl.mockReset()
      const { child } = fakeChild()
      h.spawnImpl.mockReturnValue(child)
      const stream = runCliStream({
        providerId,
        model: 'haiku',
        system: '',
        prompt: 'hi',
        handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
      })
      await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
      const env = (h.spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
      expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe(providerId === 'claude-cli' ? '1' : undefined)
      if (providerId === 'claude-cli') expect(env.CLAUDE_CODE_SESSION).toBeUndefined()
      stream.abort()
    }
  })

  it('hands every text delta to the caller as its line arrives, before the answer finishes', async () => {
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const onDelta = vi.fn()
    const onDone = vi.fn()
    liveStream = runCliStream({
      providerId: 'claude-cli',
      model: 'haiku',
      system: '',
      prompt: 'hi',
      handlers: { onDelta, onDone, onError: vi.fn() }
    })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
    const delta = (text: string) =>
      line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
    stdout.write(delta('The sky '))
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledTimes(1))
    expect(onDone).not.toHaveBeenCalled()
    stdout.write(delta('is blue.'))
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledTimes(2))
    expect(onDone).not.toHaveBeenCalled()
    stdout.write(line({ type: 'stream_event', event: { type: 'message_stop' } }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(onDelta.mock.calls.map((c) => c[0])).toEqual(['The sky ', 'is blue.'])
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
    process.env.ANTHROPIC_API_KEY = 'sk-not-a-real-key'
    process.env.ANTHROPIC_AUTH_TOKEN = 'token-not-real'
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

describe('codex-cli step-up needs CLI 0.159.0 or later', () => {
  it('keeps Terra on a new CLI and uses Luna with medium effort on an old or unknown one', () => {
    for (const v of ['codex-cli 0.159.0', 'codex-cli 0.167.0', 'codex-cli 1.2.0']) {
      expect(codexStepModel(CODEX_THINK, v)).toBe(CODEX_THINK)
    }
    for (const v of ['codex-cli 0.158.9', 'installed', '', undefined]) {
      const args = codexModelArgs(codexStepModel(CODEX_THINK, v))
      expect(hasPair(args, '-m', CODEX_BASE)).toBe(true)
      expect(hasPair(args, '-c', 'model_reasoning_effort=medium')).toBe(true)
    }
    expect(codexStepModel(CODEX_BASE, undefined)).toBe(CODEX_BASE)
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

  it('skips the owner config, session files, rules and hooks, which make the CLI hang after its answer', () => {
    const args = CLI_CONFIGS['codex-cli']!.buildArgs({ model: CODEX_BASE })
    expect(args).toContain('--ignore-user-config')
    expect(args).toContain('--ephemeral')
    expect(args).toContain('--ignore-rules')
    expect(hasPair(args, '-c', 'features.hooks=false')).toBe(true)
    expect(args).toContain('--json')
    expect(hasPair(args, '-c', 'features.shell_tool=false')).toBe(true)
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

describe('codex-cli retries once with the sibling approved model when the model is not supported', () => {
  const REAL_PLATFORM = process.platform
  const NOT_SUPPORTED = "The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT account."
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    resetModelMemory()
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
    const { first, second, handlers } = start(CODEX_THINK)
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))
    expect(hasPair(h.spawnImpl.mock.calls[0][1] as string[], '-m', CODEX_THINK)).toBe(true)

    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))

    const retryArgs = h.spawnImpl.mock.calls[1][1] as string[]
    expect(hasPair(retryArgs, '-m', CODEX_BASE)).toBe(true) // a step-up retries on the cheap model
    expect(hasPair(retryArgs, '-c', 'model_reasoning_effort=medium')).toBe(true)
    expect(hasPair(retryArgs, '-c', 'mcp_servers={}')).toBe(true)
    expect(handlers.onError).not.toHaveBeenCalled()

    second.stdout.write(line({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }))
    second.child.emit('close', 0)
    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1))
    expect(handlers.onDelta).toHaveBeenCalledWith('ok')
    expect(handlers.onDone.mock.calls[0][1]).toEqual({ status: 'complete', model: CODEX_BASE })
    expect(handlers.onError).not.toHaveBeenCalled()
  })

  it('a refused base model has no second candidate: the refusal goes to the caller', async () => {
    const { first, handlers } = start()
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(h.spawnImpl).toHaveBeenCalledTimes(1)
  })

  it('retries on an error event that names the model as not supported', async () => {
    const { first } = start(CODEX_THINK)
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(line({ type: 'error', message: NOT_SUPPORTED }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))

    const retryArgs = h.spawnImpl.mock.calls[1][1] as string[]
    expect(hasPair(retryArgs, '-m', CODEX_BASE)).toBe(true)
    expect(hasPair(retryArgs, '-c', 'model_reasoning_effort=medium')).toBe(true) // still the step-up question
  })

  it('a model with no approved sibling is not retried: the refusal goes to the caller', async () => {
    const { first, handlers } = start('some-other-model')
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(line({ type: 'turn.failed', error: { message: NOT_SUPPORTED } }))
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(h.spawnImpl).toHaveBeenCalledTimes(1)
    expect(handlers.onDone).not.toHaveBeenCalled()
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
    const { first, second, handlers } = start(CODEX_THINK)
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

describe('codex-cli refused model: the exact lines the CLI printed', () => {
  const REAL_PLATFORM = process.platform
  const REFUSED = "The 'gpt-6-terra' model is not supported when using Codex with a ChatGPT account."
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    resetModelMemory()
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
    fsp.mkdtemp.mockReset()
    fsp.rm.mockReset()
    h.execFileImpl.mockResolvedValue({ stdout: '/usr/local/bin/codex\n', stderr: '' })
    fsp.mkdtemp.mockResolvedValue('/tmp/asktoto-cli-codex')
    fsp.rm.mockResolvedValue(undefined)
  })
  afterEach(() => Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true }))

  it('an error event then a turn.failed in one chunk retries once with the sibling model and the retry answers', async () => {
    const first = fakeChild()
    const second = fakeChild()
    h.spawnImpl.mockReturnValueOnce(first.child).mockReturnValueOnce(second.child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({ providerId: 'codex-cli', model: CODEX_THINK, system: '', prompt: 'hi', handlers })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))

    first.stdout.write(
      line({ type: 'error', message: REFUSED }) + line({ type: 'turn.failed', error: { message: REFUSED } })
    )
    first.child.emit('close', 1)
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))
    expect(hasPair(h.spawnImpl.mock.calls[1][1] as string[], '-m', CODEX_BASE)).toBe(true)
    expect(handlers.onError).not.toHaveBeenCalled()

    second.stdout.write(line({ type: 'item.completed', item: { type: 'agent_message', text: '51' } }))
    second.stdout.write(line({ type: 'turn.completed', usage: {} }))
    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1))
    expect(handlers.onDelta).toHaveBeenCalledWith('51')
    expect(handlers.onError).not.toHaveBeenCalled()
  })

  it('a turn.failed alone (no error event) retries once with the sibling model', async () => {
    const first = fakeChild()
    const second = fakeChild()
    h.spawnImpl.mockReturnValueOnce(first.child).mockReturnValueOnce(second.child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({ providerId: 'codex-cli', model: CODEX_THINK, system: '', prompt: 'hi', handlers })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(1))
    first.stdout.write(line({ type: 'turn.failed', error: { message: REFUSED } }))
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalledTimes(2))
    expect(hasPair(h.spawnImpl.mock.calls[1][1] as string[], '-m', CODEX_BASE)).toBe(true)
    expect(handlers.onError).not.toHaveBeenCalled()
  })
})

describe('codex-cli delivers the answer as it arrives and never loses it', () => {
  const REAL_PLATFORM = process.platform
  const ANSWER = line({ type: 'item.completed', item: { type: 'agent_message', text: '51' } })
  const tick = async (turns = 80): Promise<void> => {
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  const waitForSpawn = async (): Promise<void> => {
    const deadline = Date.now() + 5_000
    while (h.spawnImpl.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const id = setInterval(() => {
          clearInterval(id)
          resolve()
        }, 5)
      })
    }
    expect(h.spawnImpl).toHaveBeenCalled()
  }
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    resetModelMemory()
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
    fsp.mkdtemp.mockReset()
    fsp.rm.mockReset()
    h.execFileImpl.mockResolvedValue({ stdout: '/usr/local/bin/codex\n', stderr: '' })
    fsp.mkdtemp.mockResolvedValue('/tmp/asktoto-cli-codex')
    fsp.rm.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })

  it('emits the delta when the agent_message line arrives, before any exit', async () => {
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({ providerId: 'codex-cli', model: CODEX_BASE, system: '', prompt: 'hi', handlers })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
    stdout.write(ANSWER)
    await vi.waitFor(() => expect(handlers.onDelta).toHaveBeenCalledWith('51'))
    expect(handlers.onDone).not.toHaveBeenCalled()
  })

  it('finishes on turn.completed and kills the child without waiting for it to exit', async () => {
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({ providerId: 'codex-cli', model: CODEX_BASE, system: '', prompt: 'hi', handlers })
    await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
    stdout.write(ANSWER + line({ type: 'turn.completed', usage: {} }))
    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1))
    expect(child.kill).toHaveBeenCalled()
    expect(handlers.onError).not.toHaveBeenCalled()
  })

  it('a delivered answer still completes the ask when the child then hangs past the idle budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({
      providerId: 'codex-cli',
      model: CODEX_BASE,
      system: '',
      prompt: 'hi',
      idleMs: 25_000,
      handlers
    })
    await waitForSpawn()
    stdout.write(ANSWER)
    await tick()
    expect(handlers.onDelta).toHaveBeenCalledWith('51')

    vi.advanceTimersByTime(25_000)
    expect(handlers.onError).not.toHaveBeenCalled()
    expect(handlers.onDone).toHaveBeenCalledTimes(1)
    expect(child.kill).toHaveBeenCalled()
  })

  it('a stall after a partial message fails over when more work started after it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({
      providerId: 'codex-cli',
      model: CODEX_THINK,
      system: '',
      prompt: 'hi',
      idleMs: 25_000,
      handlers
    })
    await waitForSpawn()
    stdout.write(ANSWER)
    await tick()
    expect(handlers.onDelta).toHaveBeenCalledWith('51')
    stdout.write(line({ type: 'item.started', item: { type: 'reasoning' } }))
    await tick()

    vi.advanceTimersByTime(25_000)
    expect(handlers.onDone).not.toHaveBeenCalled()
    expect(handlers.onError).toHaveBeenCalledTimes(1)
    expect(handlers.onError.mock.calls[0][0]).toContain('timed out')
  })

  it('a stall after a partial message and a reasoning line fails over too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({
      providerId: 'codex-cli',
      model: CODEX_THINK,
      system: '',
      prompt: 'hi',
      idleMs: 25_000,
      handlers
    })
    await waitForSpawn()
    stdout.write(ANSWER + line({ type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } }))
    await tick()

    vi.advanceTimersByTime(25_000)
    expect(handlers.onDone).not.toHaveBeenCalled()
    expect(handlers.onError).toHaveBeenCalledTimes(1)
  })

  it('a later message completes the ask again after the work that followed the first one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child, stdout } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({
      providerId: 'codex-cli',
      model: CODEX_THINK,
      system: '',
      prompt: 'hi',
      idleMs: 25_000,
      handlers
    })
    await waitForSpawn()
    stdout.write(ANSWER + line({ type: 'item.started', item: { type: 'reasoning' } }) + ANSWER)
    await tick()

    vi.advanceTimersByTime(25_000)
    expect(handlers.onError).not.toHaveBeenCalled()
    expect(handlers.onDone).toHaveBeenCalledTimes(1)
  })

  it('a hang with no answer delivered still times out so the ask can fail over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { child } = fakeChild()
    h.spawnImpl.mockReturnValue(child)
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    liveStream = runCliStream({
      providerId: 'codex-cli',
      model: CODEX_BASE,
      system: '',
      prompt: 'hi',
      idleMs: 25_000,
      handlers
    })
    await waitForSpawn()
    vi.advanceTimersByTime(25_000)
    expect(handlers.onError).toHaveBeenCalledTimes(1)
    expect(handlers.onError.mock.calls[0][0]).toContain('timed out')
    expect(handlers.onDone).not.toHaveBeenCalled()
  })
})

describe('cliAskIdleMs: a base-tier CLI ask fails over after 25 s of silence', () => {
  it('caps a base-model answer ask at 25 s', () => {
    expect(cliAskIdleMs({ mode: 'answer', model: CODEX_BASE, idleMs: 45_000 })).toBe(25_000)
    expect(cliAskIdleMs({ mode: 'answer', model: 'haiku', idleMs: 45_000 })).toBe(25_000)
  })
  it('never raises a smaller budget', () => {
    expect(cliAskIdleMs({ mode: 'answer', model: 'haiku', idleMs: 20_000 })).toBe(20_000)
    expect(cliAskIdleMs({ mode: 'suggest', model: 'haiku', idleMs: 15_000 })).toBe(15_000)
  })
  it('leaves think and deep models, recaps, summaries and vision at the caller budget', () => {
    expect(cliAskIdleMs({ mode: 'answer', model: CODEX_THINK, idleMs: 90_000 })).toBe(90_000)
    expect(cliAskIdleMs({ mode: 'answer', model: 'sonnet', idleMs: 120_000 })).toBe(120_000)
    expect(cliAskIdleMs({ mode: 'recap', model: 'haiku', idleMs: 120_000 })).toBe(120_000)
    expect(cliAskIdleMs({ mode: 'summary', model: CODEX_BASE, idleMs: 120_000 })).toBe(120_000)
    expect(cliAskIdleMs({ mode: 'vision', model: 'haiku', idleMs: 60_000 })).toBe(60_000)
  })
  it('passes an unset budget through', () => {
    expect(cliAskIdleMs({ mode: 'answer', model: 'haiku', idleMs: undefined })).toBe(25_000)
  })
})
