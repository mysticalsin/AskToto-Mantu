import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const taskkillCalls = vi.hoisted(() => ({ list: [] as unknown[][] }))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const run = actual.execFile as unknown as (...inner: unknown[]) => unknown
  const execFile = ((...args: unknown[]) => {
    const file = String(args[0] ?? '')
    if (file.includes('taskkill')) {
      taskkillCalls.list.push(args)
      const last = args[args.length - 1]
      if (typeof last === 'function') {
        const done = last as (err: null, stdout: string, stderr: string) => void
        done(null, '', '')
      }
      return undefined
    }
    return run(...args)
  }) as unknown as typeof actual.execFile
  return { ...actual, execFile }
})

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import { CLI_CONFIGS } from './cli'
import { WARM_IDLE_MS, WarmCli, warmTarget, type WarmGate } from './cli-warm'
import type { RunCliStreamOpts } from './cli'
import { killWarmProcessTree, WarmSession, type WarmTarget } from './infra/process/warm-claude'

/**
 * A stand-in for `claude -p --input-format stream-json`: it speaks the same line protocol, remembers the user
 * messages of the current conversation, and answers `seen=<n>` so a test can see whether anything carried over.
 * Prompt words steer it: CRASH (exits at once), HANG (silence), LIMIT (usage-limit result), MIDDIE (exits after
 * one text delta). FAKE_MODE=noreset makes `/clear` keep the old session id.
 */
const FAKE = String.raw`
const rl = require('readline').createInterface({ input: process.stdin })
const mode = process.env.FAKE_MODE || ''
let n = 0
let cur = ''
let history = []
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
rl.on('line', (l) => {
  const text = JSON.parse(l).message.content
  if (text === '/clear') {
    if (mode !== 'noreset' || !cur) cur = 'sid-' + ++n + '-' + process.pid
    history = []
    out({ type: 'conversation_reset', session_id: cur })
    out({ type: 'result', subtype: 'success', is_error: false, result: '', local_command: 'clear', session_id: cur, num_turns: 0 })
    return
  }
  history.push(text)
  out({ type: 'system', subtype: 'init', session_id: mode === 'initdrift' ? 'other-conversation' : cur })
  if (text.includes('CRASH')) process.exit(1)
  if (text.includes('HANG')) return
  if (text.includes('LIMIT')) {
    out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your weekly limit · resets Nov 27 at 4pm (America/Sao_Paulo)", session_id: cur })
    return
  }
  const reply = 'seen=' + history.length
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: reply } } })
  if (text.includes('MIDDIE')) process.exit(1)
  out({ type: 'stream_event', event: { type: 'message_stop' } })
  out({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: cur })
})
`
let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'warm-fake-'))
  writeFileSync(join(dir, 'fake-claude.cjs'), FAKE)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

interface Rig {
  cli: WarmCli
  gate: { eligible: boolean; generation: string }
  oneShot: ReturnType<typeof vi.fn>
  launches: string[]
}
const rigs: WarmCli[] = []
afterEach(() => {
  for (const c of rigs.splice(0)) c.stop()
})

function rig(
  over: {
    mode?: string
    platform?: NodeJS.Platform
    timer?: (run: () => void, ms: number) => () => void
    killTree?: (pid: number | undefined) => void
  } = {}
): Rig {
  const gate = { eligible: true, generation: 'g1' }
  const launches: string[] = []
  const oneShot = vi.fn((_o: RunCliStreamOpts) => ({ abort: () => {} }))
  const g: WarmGate = { eligible: () => gate.eligible, generation: () => gate.generation }
  const killTree = over.killTree
  const cli = new WarmCli({
    gate: g,
    platform: over.platform ?? 'darwin',
    timer: over.timer,
    oneShot,
    launch: async (model): Promise<WarmTarget | null> => {
      launches.push(model)
      return {
        command: process.execPath,
        args: [join(dir, 'fake-claude.cjs')],
        env: { ...process.env, FAKE_MODE: over.mode ?? '' },
        windowsVerbatimArguments: over.platform === 'win32'
      }
    },
    ...(killTree
      ? {
          createSession: (o: { model: string; target: WarmTarget }): WarmSession => new WarmSession({ ...o, killTree })
        }
      : {})
  })
  rigs.push(cli)
  return { cli, gate, oneShot, launches }
}

// Each launch is a real child process: a loaded Windows runner needs far more than a few seconds to start one.
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}

interface Outcome {
  text: string
  done: boolean
  error: string | null
}
function ask(
  cli: WarmCli,
  prompt: string,
  model = 'haiku',
  idleMs?: number
): { out: Outcome; handle: { abort: () => void } | null } {
  const out: Outcome = { text: '', done: false, error: null }
  const handle = cli.tryAsk({
    providerId: 'claude-cli',
    model,
    system: 'sys',
    prompt,
    idleMs,
    handlers: {
      onDelta: (t) => (out.text += t),
      onDone: () => (out.done = true),
      onError: (m) => (out.error = m)
    }
  })
  return { out, handle }
}

const held = (cli: WarmCli): WarmSession | null => (cli as unknown as { session: WarmSession | null }).session

/**
 * The child is spawned and has proved its reset. `hasSession()` is already true while it is still starting, and an
 * ask then waits only WARM_READY_WAIT_MS before running one-shot, so it would depend on how fast node starts.
 * Waits on the session itself with no limit of its own; the test timeout is the backstop.
 */
async function ready(cli: WarmCli): Promise<void> {
  await until(() => held(cli) !== null)
  expect(await held(cli)?.whenReady(2 ** 31 - 1)).toBe(true)
}

/** The ask has the child. A cancel before this has no turn to end, so the child is rightly kept. */
async function turnRunning(cli: WarmCli): Promise<void> {
  await until(() => held(cli)?.phase() === 'busy')
}

async function warmed(r: Rig, model = 'haiku'): Promise<void> {
  r.cli.prewarm(model)
  await ready(r.cli)
}

describe('warm claude-cli session', () => {
  it('answers an ask from the warm child without the one-shot spawn', async () => {
    const r = rig()
    await warmed(r)
    const { out, handle } = ask(r.cli, 'hello')
    expect(handle).not.toBeNull()
    await until(() => out.done)
    expect(out.text).toBe('seen=1')
    expect(out.error).toBeNull()
    expect(r.oneShot).not.toHaveBeenCalled()
    expect(r.launches).toEqual(['haiku'])
  })

  it('carries nothing from one ask into the next (reset proved before reuse)', async () => {
    const r = rig()
    await warmed(r)
    const first = ask(r.cli, 'meeting A secret')
    await until(() => first.out.done)
    await ready(r.cli)
    const second = ask(r.cli, 'meeting B question')
    expect(second.handle).not.toBeNull()
    await until(() => second.out.done)
    expect(first.out.text).toBe('seen=1')
    expect(second.out.text).toBe('seen=1') // would be seen=2 if the first ask's message were still in the conversation
    expect(r.oneShot).not.toHaveBeenCalled()
  })

  it('refuses a child whose reset does not give a new session id, and runs the ask one-shot', async () => {
    const r = rig({ mode: 'noreset' })
    await warmed(r)
    const first = ask(r.cli, 'one')
    await until(() => first.out.done)
    // the second reset repeats the session id: the child is ended (and replaced), never reused for another ask
    await until(() => r.launches.length > 1)
    const second = ask(r.cli, 'two')
    await new Promise((x) => setTimeout(x, 700))
    expect(second.out.text).not.toBe('seen=2')
  })

  it('refuses a turn that starts in a conversation other than the freshly reset one', async () => {
    const r = rig({ mode: 'initdrift' })
    await warmed(r)
    const { out } = ask(r.cli, 'drift')
    await until(() => r.oneShot.mock.calls.length === 1)
    expect(out.text).toBe('')
    expect(out.done).toBe(false)
    expect(out.error).toBeNull()
  })

  it('hands the ask to the one-shot spawn, unchanged, when the child dies before any text', async () => {
    const r = rig()
    await warmed(r)
    const { out } = ask(r.cli, 'CRASH now')
    await until(() => r.oneShot.mock.calls.length === 1)
    const passed = r.oneShot.mock.calls[0][0] as RunCliStreamOpts
    expect(passed.prompt).toBe('CRASH now')
    expect(passed.system).toBe('sys')
    expect(passed.model).toBe('haiku')
    expect(out.error).toBeNull()
    expect(out.done).toBe(false)
  })

  it('fails (no retry) when the child dies after text was already shown', async () => {
    const r = rig()
    await warmed(r)
    const { out } = ask(r.cli, 'MIDDIE')
    await until(() => out.error !== null)
    expect(out.text).toBe('seen=1')
    expect(out.error).toContain('Claude Code')
    expect(r.oneShot).not.toHaveBeenCalled()
  })

  it('reports a usage limit like the one-shot does and stops warming', async () => {
    const r = rig()
    await warmed(r)
    const { out } = ask(r.cli, 'LIMIT please')
    await until(() => out.error !== null)
    expect(out.error).toContain('weekly limit')
    expect(out.done).toBe(false)
    await until(() => !r.cli.hasSession())
  })

  it('cancel ends the running turn, stays silent, and starts a replacement', async () => {
    const r = rig()
    await warmed(r)
    const { out, handle } = ask(r.cli, 'HANG')
    await turnRunning(r.cli)
    handle?.abort()
    await until(() => r.launches.length === 2)
    await new Promise((x) => setTimeout(x, 100))
    expect(out.error).toBeNull()
    expect(out.done).toBe(false)
    await ready(r.cli)
    const next = ask(r.cli, 'after cancel')
    await until(() => next.out.done)
    expect(next.out.text).toBe('seen=1')
    expect(r.oneShot).not.toHaveBeenCalled()
  })

  it('a silent child times out like the one-shot and is replaced', async () => {
    const r = rig()
    await warmed(r)
    const { out } = ask(r.cli, 'HANG', 'haiku', 150)
    await until(() => out.error !== null)
    expect(out.error).toContain('timed out')
    await until(() => r.launches.length === 2)
  })

  it('does not warm Opus, another model, or an ask that arrives while busy', async () => {
    const r = rig()
    await warmed(r, 'haiku')
    expect(ask(r.cli, 'x', 'opus').handle).toBeNull()
    expect(r.cli.hasSession()).toBe(false) // an Opus ask also ends the warm child: nothing user-waiting may use it
    const r2 = rig()
    await warmed(r2, 'haiku')
    expect(ask(r2.cli, 'x', 'sonnet').handle).toBeNull() // step-up: one-shot, beside the warm Haiku child
    await new Promise((x) => setTimeout(x, 100))
    expect(r2.launches).toEqual(['haiku'])
    expect(r2.cli.hasSession()).toBe(true)
    const base = ask(r2.cli, 'next ordinary question')
    expect(base.handle).not.toBeNull() // still warm
    await until(() => base.out.done)
    const r3 = rig()
    await warmed(r3)
    const busy = ask(r3.cli, 'HANG', 'haiku', 60_000)
    expect(busy.handle).not.toBeNull()
    await turnRunning(r3.cli)
    expect(ask(r3.cli, 'second at once').handle).toBeNull()
    busy.handle?.abort()
  })

  it('warms the base model when no model is named', async () => {
    const r = rig()
    r.cli.prewarm('')
    await until(() => r.cli.hasSession())
    expect(r.launches).toEqual(['haiku'])
    const { out } = ask(r.cli, 'x', '')
    await until(() => out.done)
  })

  it('never warms when signed out, disconnected or parked (gate), or with the kill switch', async () => {
    const r = rig()
    await warmed(r)
    r.gate.eligible = false
    expect(ask(r.cli, 'x').handle).toBeNull()
    expect(r.cli.hasSession()).toBe(false)
    vi.stubEnv('METIS_WARM_CLI', '0')
    const k = rig()
    k.cli.prewarm('haiku')
    await new Promise((x) => setTimeout(x, 50))
    expect(k.launches).toEqual([])
    vi.unstubAllEnvs()
  })

  it('warms on Windows, resolves a .cmd shim, answers, and killTree on stop', async () => {
    const shim = 'C:\\Users\\metis\\AppData\\Roaming\\npm\\claude.cmd'
    const resolved = warmTarget(shim, 'haiku')
    expect(resolved?.windowsVerbatimArguments).toBe(true)
    expect(resolved?.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(resolved?.args[3]).toContain('claude.cmd')
    const killed: number[] = []
    const r = rig({
      platform: 'win32',
      killTree: (pid) => {
        if (typeof pid === 'number' && pid > 0) killed.push(pid)
      }
    })
    await warmed(r)
    expect(r.launches).toEqual(['haiku'])
    const { out, handle } = ask(r.cli, 'hello')
    expect(handle).not.toBeNull()
    await until(() => out.done)
    expect(out.text).toBe('seen=1')
    expect(out.error).toBeNull()
    expect(r.oneShot).not.toHaveBeenCalled()
    r.cli.stop()
    expect(r.cli.hasSession()).toBe(false)
    expect(killed.length).toBeGreaterThan(0)

    vi.stubEnv('METIS_WARM_CLI', '0')
    const blocked = rig({ platform: 'win32' })
    blocked.cli.prewarm('haiku')
    await new Promise((x) => setTimeout(x, 50))
    expect(blocked.launches).toEqual([])
    vi.unstubAllEnvs()

    const opus = rig({ platform: 'win32' })
    opus.cli.prewarm('opus')
    await new Promise((x) => setTimeout(x, 50))
    expect(opus.launches).toEqual([])

    const gated = rig({ platform: 'win32' })
    gated.gate.eligible = false
    gated.cli.prewarm('haiku')
    await new Promise((x) => setTimeout(x, 50))
    expect(gated.launches).toEqual([])
  })

  it('stops Windows warming after three crashes instead of respawning forever', async () => {
    const launches: string[] = []
    const dying = new WarmCli({
      gate: { eligible: () => true, generation: () => 'g' },
      platform: 'win32',
      launch: async () => {
        launches.push('x')
        return { command: process.execPath, args: ['-e', 'process.exit(1)'], env: process.env }
      }
    })
    rigs.push(dying)
    dying.prewarm('haiku')
    await new Promise((x) => setTimeout(x, 50))
    expect(launches.length).toBeGreaterThan(0)
    await until(() => launches.length >= 3)
    await new Promise((x) => setTimeout(x, 300))
    expect(launches.length).toBe(3)
  })

  it('killTree runs when a Windows warm ask is aborted or times out', async () => {
    const killed: number[] = []
    const note = (pid: number | undefined): void => {
      if (typeof pid === 'number' && pid > 0) killed.push(pid)
    }
    const r = rig({ platform: 'win32', killTree: note })
    await warmed(r)
    expect(r.launches).toEqual(['haiku'])
    const hanging = ask(r.cli, 'HANG', 'haiku', 60_000)
    expect(hanging.handle).not.toBeNull()
    await turnRunning(r.cli)
    hanging.handle?.abort()
    await until(() => killed.length >= 1)

    const quiet = rig({ platform: 'win32', killTree: note })
    await warmed(quiet)
    const before = killed.length
    const timed = ask(quiet.cli, 'HANG', 'haiku', 150)
    await until(() => timed.out.error !== null)
    await until(() => killed.length > before)
  })

  it('replaces the child when the owner changes', async () => {
    const r = rig()
    await warmed(r)
    r.gate.generation = 'g2'
    expect(ask(r.cli, 'x').handle).toBeNull()
    await until(() => r.launches.length === 2)
  })

  it('ends an idle child after 10 minutes', async () => {
    const fired: Array<{ run: () => void; ms: number }> = []
    const r = rig({
      timer: (run, ms) => {
        const e = { run, ms }
        fired.push(e)
        return () => fired.splice(fired.indexOf(e), 1)
      }
    })
    await warmed(r)
    const idle = fired.find((f) => f.ms === WARM_IDLE_MS)
    expect(idle).toBeDefined()
    idle?.run()
    await until(() => !r.cli.hasSession())
  })

  it('stops after three crashes in a row instead of respawning forever', async () => {
    const r = rig()
    // a child that dies as it starts
    const dying = new WarmCli({
      gate: { eligible: () => true, generation: () => 'g' },
      platform: 'darwin',
      launch: async () => {
        r.launches.push('x')
        return { command: process.execPath, args: ['-e', 'process.exit(1)'], env: process.env }
      }
    })
    rigs.push(dying)
    dying.prewarm('haiku')
    await until(() => r.launches.length >= 3)
    await new Promise((x) => setTimeout(x, 300))
    expect(r.launches.length).toBe(3)
  })

  it('stop() ends the child (sign-out, quit)', async () => {
    const r = rig()
    await warmed(r)
    r.cli.stop()
    expect(r.cli.hasSession()).toBe(false)
  })
})

describe('Windows warm tree kill', () => {
  const realPlatform = process.platform
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  it('does not spawn taskkill off Windows', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const exec = vi.fn()
    expect(killWarmProcessTree(4242, exec as never)).toBeUndefined()
    expect(exec).not.toHaveBeenCalled()
  })

  it('waits for taskkill /T /F and rejects when it fails', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const exec = vi.fn((...args: unknown[]) => {
      const cb = args[3] as (err: Error | null) => void
      cb(Object.assign(new Error('taskkill failed'), { code: 1 }))
    })
    await expect(Promise.resolve(killWarmProcessTree(4242, exec as never))).rejects.toThrow(/taskkill failed/)
    expect(String(exec.mock.calls[0]?.[0])).toMatch(/System32\\taskkill\.exe$/)
    expect(exec.mock.calls[0]?.[1]).toEqual(['/pid', '4242', '/T', '/F'])
    const opts = exec.mock.calls[0]?.[2] as { windowsHide?: boolean; shell?: boolean; timeout?: number }
    expect(opts.windowsHide).toBe(true)
    expect(opts.shell).toBeUndefined()
    expect(opts.timeout).toBeGreaterThan(0)
  })

  it('resolves after a successful taskkill and ignores a non-positive pid', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const exec = vi.fn((...args: unknown[]) => {
      const cb = args[3] as (err: Error | null) => void
      cb(null)
    })
    await expect(Promise.resolve(killWarmProcessTree(7, exec as never))).resolves.toBeUndefined()
    expect(killWarmProcessTree(0, exec as never)).toBeUndefined()
    expect(killWarmProcessTree(undefined, exec as never)).toBeUndefined()
    expect(killWarmProcessTree(1.5, exec as never)).toBeUndefined()
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('uses that tree kill for the default Windows session', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    taskkillCalls.list.length = 0
    const r = rig({ platform: 'win32' })
    await warmed(r)
    r.cli.stop()
    expect(taskkillCalls.list.length).toBeGreaterThan(0)
    expect(String(taskkillCalls.list[0]?.[0])).toMatch(/System32\\taskkill\.exe$/)
    expect(taskkillCalls.list[0]?.[1]).toEqual(['/pid', expect.any(String), '/T', '/F'])
    const opts = taskkillCalls.list[0]?.[2] as { windowsHide?: boolean; shell?: boolean }
    expect(opts.windowsHide).toBe(true)
    expect(opts.shell).toBeUndefined()
  })
})

describe('warm target', () => {
  it('keeps the locked-down claude args, adds streaming input, and keeps the env scrubbing', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'tok')
    vi.stubEnv('CLAUDE_CODE_SSE_PORT', '1234')
    const t = warmTarget('/usr/local/bin/claude', 'haiku')
    expect(t).not.toBeNull()
    const base = CLI_CONFIGS['claude-cli']?.buildArgs({ model: 'haiku' }) ?? []
    expect(t?.args).toEqual(expect.arrayContaining(base))
    const args = [...(t?.args ?? [])]
    expect(args[args.indexOf('--input-format') + 1]).toBe('stream-json')
    expect(args).toContain('--disallowedTools')
    expect(args).not.toContain('--bare')
    expect(args.join(' ')).not.toMatch(/Reply|prompt/i)
    expect(t?.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(t?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(t?.env.CLAUDE_CODE_SSE_PORT).toBeUndefined()
    expect(t?.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1')
    vi.unstubAllEnvs()
  })
})
