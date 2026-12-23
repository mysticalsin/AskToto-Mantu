import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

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

function rig(weakPc = false) {
  const gate = { eligible: true, generation: 'g1' }
  const killed: number[] = []
  const launches: string[] = []
  const cold: Array<{ opts: RunCliStreamOpts; aborted: boolean }> = []
  const cli = new WarmCli({
    weakPc,
    gate: { eligible: () => gate.eligible, generation: () => gate.generation },
    oneShot: (opts) => {
      const spawned = { opts, aborted: false }
      cold.push(spawned)
      return { abort: () => void (spawned.aborted = true) }
    },
    launch: async (model): Promise<WarmTarget> => {
      launches.push(model)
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

function ask(cli: WarmCli, prompt: string, model = 'haiku') {
  const out = { done: 0, errors: [] as string[] }
  const handle = cli.tryAsk({
    providerId: 'claude-cli',
    model,
    system: '',
    prompt,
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
    expect(first.out.errors).toEqual(['Claude Code: this answer was stopped because Métis is quitting.'])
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
