import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { JsonLineChild } from './infra/process/json-line-helper-host'
import { createWinAxServer, winAxServeLine } from './win-ax-server'

class FakeChild extends EventEmitter implements JsonLineChild {
  readonly stdout = new PassThrough()
  readonly written: string[] = []
  readonly signals: Array<NodeJS.Signals | undefined> = []
  readonly stdin = {
    write: (data: string, callback?: (error?: Error | null) => void) => {
      this.written.push(data)
      callback?.(null)
      return true
    },
    on: () => undefined
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal)
    this.emit('exit', null, signal ?? null)
    return true
  }
  reply(text: string): void {
    this.stdout.write(text)
  }
}

const SNAPSHOT = {
  status: 'ok',
  pid: 5150,
  bundleId: 'win:synthetic-editor',
  processStartMs: 1,
  windowId: 'w1',
  role: 'Edit',
  subrole: null,
  token: '1.2',
  secure: false,
  editable: true,
  terminal: false,
  valueHash: 'a'.repeat(64),
  valueLength: 0,
  valueTooLarge: false,
  selection: { location: 0, length: 0 }
}
const REQUEST = {
  pid: 5150,
  processStartMs: 1,
  windowId: 'w1',
  token: '1.2',
  valueHash: 'a'.repeat(64),
  valueLength: 0,
  selectionLocation: 0,
  selectionLength: 0,
  text: 'synthetic dictated sentence',
  allowPaste: false
}
const tick = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function harness(spec: (() => { command: string; args: string[] } | null) | undefined = undefined) {
  const children: FakeChild[] = []
  const calls: Array<{ command: string; args: readonly string[] }> = []
  const server = createWinAxServer({
    spec: spec ?? (() => ({ command: 'C:\\synthetic\\powershell.exe', args: ['-File', 'metis-win-ax.ps1', 'serve'] })),
    snapshotTimeoutMs: 1_000,
    insertTimeoutMs: 1_000,
    pingTimeoutMs: 1_000,
    spawn: (command, args) => {
      const child = new FakeChild()
      children.push(child)
      calls.push({ command, args })
      return child
    }
  })
  return { server, children, calls }
}

describe('winAxServeLine', () => {
  it('is the bare word for ping and snapshot, and `ax-insert <json>` on one line for an insert', () => {
    expect(winAxServeLine('ping')).toBe('ping')
    expect(winAxServeLine('ax-focus-snapshot')).toBe('ax-focus-snapshot')
    expect(winAxServeLine('ax-insert', '{"text":"a\\nb"}')).toBe('ax-insert {"text":"a\\nb"}')
  })

  it('refuses an insert body that would break the line protocol', () => {
    expect(() => winAxServeLine('ax-insert')).toThrow()
    expect(() => winAxServeLine('ax-insert', '{"a":\n1}')).toThrow()
  })
})

describe('the persistent Windows insertion helper', () => {
  it('spawns once and serves several requests from the same child', async () => {
    const { server, children, calls } = harness()
    const warm = server.warm()
    await tick()
    children[0]!.reply('{"pong":true}\n')
    expect(await warm).toBe(true)
    const first = server.snapshot()
    await tick()
    children[0]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await first).toMatchObject({ status: 'ok', pid: 5150 })
    const insert = server.insert(REQUEST)
    await tick()
    children[0]!.reply(
      '{"outcome":"verified","reason":null,"method":"ax","terminal":false,"sanitized":false,"textHash":"' +
        'b'.repeat(64) +
        '","textLength":27,"clipboard":"not_used","attempted":true}\n'
    )
    expect(await insert).toMatchObject({ outcome: 'verified' })
    expect(children).toHaveLength(1)
    expect(calls[0]!.args.at(-1)).toBe('serve')
    expect(children[0]!.written[0]).toBe('ping\n')
    expect(children[0]!.written[1]).toBe('ax-focus-snapshot\n')
    expect(children[0]!.written[2]).toMatch(/^ax-insert \{.*synthetic dictated sentence.*\}\n$/)
    // The text is on stdin only.
    expect(JSON.stringify(calls)).not.toContain('synthetic dictated')
  })

  it('queues overlapping requests instead of refusing the second', async () => {
    const { server, children } = harness()
    const a = server.snapshot()
    const b = server.snapshot()
    await tick()
    expect(children[0]!.written).toEqual(['ax-focus-snapshot\n'])
    children[0]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    await a
    await tick()
    children[0]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await b).toMatchObject({ status: 'ok' })
    expect(children).toHaveLength(1)
  })

  it('restarts after the child exits and never replays an insert', async () => {
    const { server, children } = harness()
    const insert = server.insert(REQUEST)
    await tick()
    children[0]!.emit('exit', 1, null)
    expect(await insert).toBeNull()
    expect(children).toHaveLength(1)
    const next = server.snapshot()
    await tick()
    expect(children).toHaveLength(2)
    children[1]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await next).toMatchObject({ status: 'ok' })
    expect(children[1]!.written).toEqual(['ax-focus-snapshot\n'])
  })

  it('retries a read-only snapshot once when the child died between requests', async () => {
    const { server, children } = harness()
    const snap = server.snapshot()
    await tick()
    children[0]!.emit('exit', 1, null)
    await tick()
    expect(children).toHaveLength(2)
    children[1]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await snap).toMatchObject({ status: 'ok' })
  })

  it('answers null for a malformed reply and for no helper at all', async () => {
    const { server, children } = harness()
    const bad = server.snapshot()
    await tick()
    children[0]!.reply('not json\n')
    expect(await bad).toBeNull()
    const none = harness(() => null)
    expect(await none.server.insert(REQUEST)).toBeNull()
    expect(none.children).toHaveLength(0)
  })

  it('a timeout kills the child (so no late reply can answer the next request) and the next call starts a new one', async () => {
    const children: FakeChild[] = []
    const slow = createWinAxServer({
      spec: () => ({ command: 'x', args: ['serve'] }),
      snapshotTimeoutMs: 5,
      insertTimeoutMs: 5,
      spawn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      }
    })
    expect(await slow.insert(REQUEST)).toBeNull()
    expect(children[0]!.signals).toContain('SIGKILL')
  })

  it('release ends an idle child, and the next request starts a new one', async () => {
    const { server, children } = harness()
    const warm = server.warm()
    await tick()
    children[0]!.reply('{"pong":true}\n')
    await warm
    server.release()
    await tick()
    expect(children[0]!.signals).toEqual(['SIGKILL'])
    const next = server.snapshot()
    await tick()
    expect(children).toHaveLength(2)
    children[1]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await next).toMatchObject({ status: 'ok' })
  })

  it('release waits for an insert in flight, and a request made after it gets a new child', async () => {
    const { server, children } = harness()
    const insert = server.insert(REQUEST)
    await tick()
    server.release()
    const next = server.snapshot()
    await tick()
    // The person's clipboard is only in this child until it answers.
    expect(children[0]!.signals).toEqual([])
    children[0]!.reply(
      '{"outcome":"unverified","reason":null,"method":"paste","terminal":false,"sanitized":false,"textHash":null,' +
        '"textLength":0,"clipboard":"restored","attempted":true}\n'
    )
    expect(await insert).toMatchObject({ outcome: 'unverified', clipboard: 'restored' })
    await tick()
    expect(children[0]!.signals).toEqual(['SIGKILL'])
    expect(children).toHaveLength(2)
    expect(children[1]!.written).toEqual(['ax-focus-snapshot\n'])
    children[1]!.reply(JSON.stringify(SNAPSHOT) + '\n')
    expect(await next).toMatchObject({ status: 'ok' })
  })

  it('release with no child starts none', async () => {
    const { server, children } = harness()
    server.release()
    await tick()
    expect(children).toHaveLength(0)
  })

  it('stop ends the child', async () => {
    const { server, children } = harness()
    const warm = server.warm()
    await tick()
    server.stop()
    expect(await warm).toBe(false)
    expect(children[0]!.signals).toContain('SIGKILL')
  })
})
