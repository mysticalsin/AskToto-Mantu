import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import { PROVIDERS } from '@shared/providers'
import { WarmCli } from './cli-warm'
import type { RunCliStreamOpts } from './cli'
import { WarmSession, type WarmTarget } from './infra/process/warm-claude'

/** Stand-in CLI. `WAIT <file>` answers once the file exists, so a test decides when a running answer ends. */
const FAKE = String.raw`
const fs = require('fs')
const rl = require('readline').createInterface({ input: process.stdin })
let n = 0
let cur = ''
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const answer = () => {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'answer' } } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'answer', session_id: cur })
}
rl.on('line', (l) => {
  const text = JSON.parse(l).message.content
  if (text === '/clear') {
    cur = 'sid-' + ++n
    out({ type: 'conversation_reset', session_id: cur })
    out({ type: 'result', subtype: 'success', is_error: false, result: '', local_command: 'clear', session_id: cur })
    return
  }
  out({ type: 'system', subtype: 'init', session_id: cur })
  if (text === 'BREAK') {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'part' } } })
    process.stderr.write('proxy http://fabrikam:hunter2@gate.example:3128 refused\\n')
    return setTimeout(() => process.exit(1), 100)
  }
  const file = text.split('WAIT ')[1]
  if (!file) return answer()
  const poll = setInterval(() => fs.existsSync(file) && (clearInterval(poll), answer()), 10)
})
`
let dir = ''
let files = 0
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'warm-settle-'))
  writeFileSync(join(dir, 'fake-claude.cjs'), FAKE)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const rigs: WarmCli[] = []
afterEach(() => {
  for (const c of rigs.splice(0)) c.stop()
})

function rig(
  weakPc = false,
  timer?: (run: () => void, ms: number) => () => void,
  start?: () => Promise<WarmTarget | null>
) {
  const gate = { eligible: true, paused: false, generation: 'g1' }
  const killed: number[] = []
  const launches: string[] = []
  const cold: Array<{ opts: RunCliStreamOpts; aborted: boolean }> = []
  const cli = new WarmCli({
    weakPc,
    timer,
    gate: { eligible: () => gate.eligible, paused: () => gate.paused, generation: () => gate.generation },
    oneShot: (opts) => {
      const spawned = { opts, aborted: false }
      cold.push(spawned)
      return { abort: () => void (spawned.aborted = true) }
    },
    launch: async (model): Promise<WarmTarget | null> => {
      launches.push(model)
      if (start) return start()
      return { command: process.execPath, args: [join(dir, 'fake-claude.cjs')], env: process.env }
    },
    createSession: (o) => new WarmSession({ ...o, killTree: (pid) => void (pid && killed.push(pid)) })
  })
  rigs.push(cli)
  return { cli, gate, killed, launches, cold }
}

async function until(cond: () => boolean): Promise<void> {
  while (!cond()) await new Promise((r) => setTimeout(r, 5))
}
const held = (cli: WarmCli): WarmSession | null => (cli as unknown as { session: WarmSession | null }).session
async function ready(cli: WarmCli): Promise<void> {
  await until(() => held(cli) !== null)
  expect(await held(cli)?.whenReady(2 ** 31 - 1)).toBe(true)
}
async function warmed(r: ReturnType<typeof rig>): Promise<void> {
  r.cli.prewarm('haiku')
  await ready(r.cli)
}

function ask(
  cli: WarmCli,
  prompt: string,
  model = 'haiku',
  background = false,
  providerId: 'claude-cli' | 'codex-cli' = 'claude-cli'
) {
  const out = { done: 0, errors: [] as string[] }
  const handle = cli.tryAsk({
    providerId,
    model,
    system: '',
    prompt,
    ...{ background },
    handlers: { onDelta: () => {}, onDone: () => out.done++, onError: (m) => out.errors.push(m) }
  })
  return { out, handle }
}
/** An ask that keeps the warm child busy until `end()`. */
async function running(r: ReturnType<typeof rig>) {
  const file = join(dir, `go-${++files}`)
  const a = ask(r.cli, `WAIT ${file}`)
  await until(() => held(r.cli)?.phase() === 'busy')
  return { ...a, end: () => writeFileSync(file, '') }
}

describe('an ask for another model never ends a running one', () => {
  it('an Opus ask leaves the running Haiku answer to finish', async () => {
    const r = rig()
    await warmed(r)
    const first = await running(r)
    expect(ask(r.cli, 'x', 'opus').handle).toBeNull()
    first.end()
    await until(() => first.out.done === 1)
    expect(first.out.errors).toEqual([])
    expect(r.killed).toEqual([])
  })

  it('a prewarm for another model leaves the running answer to finish', async () => {
    const r = rig()
    await warmed(r)
    const first = await running(r)
    r.cli.prewarm('sonnet')
    first.end()
    await until(() => first.out.done === 1)
    expect(r.launches).toEqual(['haiku'])
  })
})

describe('a stopped ask settles at once', () => {
  it('stop() reports the reason once and kills the process tree', async () => {
    const r = rig()
    await warmed(r)
    const first = await running(r)
    r.cli.stop('Métis is quitting')
    expect(first.out.errors).toEqual([
      `${PROVIDERS['claude-cli'].label}: this answer was stopped because Métis is quitting.`
    ])
    expect(r.killed).toHaveLength(1)
    r.cli.stop()
    expect(first.out.errors).toHaveLength(1)
  })

  it('an ask still waiting for the child is not handed to a new process by stop()', async () => {
    const r = rig()
    r.cli.prewarm('haiku')
    await until(() => held(r.cli) !== null)
    const early = ask(r.cli, 'x')
    r.cli.stop('you signed out')
    expect(early.out.errors).toHaveLength(1)
    await new Promise((x) => setTimeout(x, 700))
    expect(r.cold).toHaveLength(0)
  })

  it.each([
    ['the gate closes', (g: { eligible: boolean }) => (g.eligible = false)],
    ['the owner changes', (g: { generation: string }) => (g.generation = 'g2')]
  ])('when %s, the next ask settles the running one', async (_name, change) => {
    const r = rig()
    await warmed(r)
    const first = await running(r)
    change(r.gate)
    ask(r.cli, 'x')
    expect(first.out.errors).toHaveLength(1)
  })
})

describe('weak PC: at most two CLI children', () => {
  it('three quick asks: warm, one cold, the third takes the warm child when it frees', async () => {
    const r = rig(true)
    await warmed(r)
    const first = await running(r)
    const second = ask(r.cli, 'x', 'sonnet')
    const third = ask(r.cli, 'third')
    expect(second.handle).not.toBeNull()
    expect(third.handle).not.toBeNull()
    expect(r.cold.map((c) => c.opts.model)).toEqual(['sonnet'])
    first.end()
    await until(() => third.out.done === 1)
    expect(r.cold).toHaveLength(1)
    expect(r.launches).toEqual(['haiku'])
  })

  it('a queued ask starts when the cold one ends, and a cancelled one never starts', async () => {
    const r = rig(true)
    await warmed(r)
    await running(r)
    ask(r.cli, 'a', 'sonnet')
    const cancelled = ask(r.cli, 'b', 'sonnet')
    ask(r.cli, 'c', 'opus')
    cancelled.handle?.abort()
    expect(r.cold).toHaveLength(1)
    r.cold[0]?.opts.handlers.onDone({ cacheStatus: 'n/a' })
    expect(r.cold.map((c) => c.opts.prompt)).toEqual(['a', 'c'])
  })

  it('stop in the middle settles all three and aborts the cold child', async () => {
    const r = rig(true)
    await warmed(r)
    const first = await running(r)
    const second = ask(r.cli, 'x', 'sonnet')
    const third = ask(r.cli, 'y', 'sonnet')
    r.cli.stop('you signed out')
    for (const a of [first, second, third]) expect(a.out.errors).toHaveLength(1)
    expect(r.cold.map((c) => c.aborted)).toEqual([true])
    expect(r.killed).toHaveLength(1)
  })
})

describe('weak PC: a person is served before background asks', () => {
  it("a person's ask passes the queued background ones", async () => {
    const r = rig(true)
    await warmed(r)
    await running(r)
    ask(r.cli, 'cold', 'sonnet', true)
    ask(r.cli, 'recap', 'sonnet', true)
    ask(r.cli, 'question', 'sonnet')
    r.cold[0]?.opts.handlers.onDone({ cacheStatus: 'n/a' })
    expect(r.cold.map((c) => c.opts.prompt)).toEqual(['cold', 'question'])
  })

  it('a question that steps up keeps the place its cheap leg held', async () => {
    const r = rig(true)
    await warmed(r)
    await running(r)
    const cheap = ask(r.cli, 'cheap', 'sonnet')
    ask(r.cli, 'recap', 'sonnet', true)
    cheap.handle?.abort()
    ask(r.cli, 'step-up', 'sonnet')
    await Promise.resolve()
    expect(r.cold.map((c) => c.opts.prompt)).toEqual(['cheap', 'step-up'])
  })

  it("a person's queued ask settles with a reason instead of waiting; a background one keeps waiting", async () => {
    const waits: Array<() => void> = []
    const r = rig(true, (run, ms) => {
      if (ms === 20_000) waits.push(run)
      return () => undefined
    })
    await warmed(r)
    await running(r)
    ask(r.cli, 'cold', 'sonnet')
    const background = ask(r.cli, 'recap', 'sonnet', true)
    const person = ask(r.cli, 'question', 'sonnet')
    expect(waits).toHaveLength(1)
    waits[0]?.()
    expect(person.out.errors).toEqual([
      `${PROVIDERS['claude-cli'].label}: busy with other answers on this computer. Ask again in a moment.`
    ])
    expect(background.out.errors).toEqual([])
    r.cold[0]?.opts.handlers.onDone({ cacheStatus: 'n/a' })
    expect(r.cold.map((c) => c.opts.prompt)).toEqual(['cold', 'recap'])
  })
})

describe('a usage-limit pause', () => {
  it('lets the running answer finish, then ends the warm child', async () => {
    const r = rig()
    await warmed(r)
    const first = await running(r)
    r.gate.eligible = false
    r.gate.paused = true
    ask(r.cli, 'x')
    expect(first.out.errors).toEqual([])
    first.end()
    await until(() => first.out.done === 1)
    expect(r.cli.hasSession()).toBe(false)
  })
})

describe('weak PC: a child that dies at start', () => {
  it('gives its place to the queued ask', async () => {
    let fail = (): void => {}
    const r = rig(true, undefined, () => new Promise((resolve) => (fail = () => resolve(null))))
    r.cli.prewarm('haiku')
    ask(r.cli, 'a', 'sonnet')
    ask(r.cli, 'b', 'sonnet')
    expect(r.cold).toHaveLength(1)
    fail()
    await until(() => r.cold.length === 2)
  })
})

describe('weak PC: Codex takes a place too', () => {
  const codex = (r: ReturnType<typeof rig>, prompt: string) => ask(r.cli, prompt, '', false, 'codex-cli')

  it('waits for a free place instead of starting a third child, and never runs on the Claude child', async () => {
    const r = rig(true)
    await warmed(r)
    const first = await running(r)
    expect(codex(r, 'one').handle).not.toBeNull()
    expect(codex(r, 'two').handle).not.toBeNull()
    expect(r.cold.map((c) => c.opts.prompt)).toEqual(['one'])
    first.end()
    await until(() => first.out.done === 1)
    expect(r.cold).toHaveLength(1)
    r.cold[0]?.opts.handlers.onDone({ cacheStatus: 'n/a' })
    expect(r.cold.map((c) => c.opts.providerId)).toEqual(['codex-cli', 'codex-cli'])
  })

  it('is not ended because Claude Code is disconnected', async () => {
    const r = rig(true)
    await warmed(r)
    const other = codex(r, 'one')
    r.gate.eligible = false
    ask(r.cli, 'x')
    expect(other.out.errors).toEqual([])
    expect(r.cold[0]?.aborted).toBe(false)
  })

  it('is left to start by itself on a PC that is not weak', () => {
    expect(codex(rig(), 'one').handle).toBeNull()
  })
})

describe('a new network proxy', () => {
  it('replaces the unused child and leaves a running cold answer alone', async () => {
    const r = rig(true)
    await warmed(r)
    const other = ask(r.cli, 'x', 'sonnet')

    r.cli.stopIfIdle()

    expect(other.out.errors).toEqual([])
    expect(r.cold.map((c) => c.aborted)).toEqual([false])
    expect(r.killed).toHaveLength(1)
  })
})

describe('a child that dies mid-answer', () => {
  it('reports what it printed without the proxy password', async () => {
    const r = rig()
    await warmed(r)
    const first = ask(r.cli, 'BREAK')
    await until(() => first.out.errors.length === 1)
    expect(first.out.errors[0]).toContain('gate.example:3128')
    expect(first.out.errors[0]).not.toContain('hunter2')
  })
})
