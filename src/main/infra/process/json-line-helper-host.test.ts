import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createJsonLineHelperHost, type JsonLineChild } from './json-line-helper-host'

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
    return true
  }
  reply(text: string): void {
    this.stdout.write(text)
  }
}

function harness(
  overrides: { spec?: () => { command: string; args: readonly string[] } | null; maxReplyChars?: number } = {}
) {
  const children: FakeChild[] = []
  const calls: Array<{ command: string; args: readonly string[]; options: Record<string, unknown> }> = []
  const host = createJsonLineHelperHost({
    spec: overrides.spec ?? (() => ({ command: '/synthetic/helper', args: ['ax-control'] })),
    maxReplyChars: overrides.maxReplyChars,
    spawn: (command, args, options) => {
      const child = new FakeChild()
      children.push(child)
      calls.push({ command, args, options: options as Record<string, unknown> })
      return child
    }
  })
  return { host, children, calls }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createJsonLineHelperHost', () => {
  it('starts nothing until the first send, then spawns argv directly with no shell and a stdin pipe', async () => {
    const { host, children, calls } = harness()
    expect(children).toHaveLength(0)
    expect(host.generation).toBe(0)
    const sent = host.send('{"a":1}', 1_000)
    children[0].reply('{"ok":1}\n')
    expect(await sent).toEqual({ kind: 'reply', line: '{"ok":1}' })
    expect(calls[0]).toMatchObject({ command: '/synthetic/helper', args: ['ax-control'] })
    expect(calls[0].options).toMatchObject({ windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    expect(calls[0].options.shell).not.toBe(true)
    expect(children[0].written).toEqual(['{"a":1}\n'])
    expect(host.generation).toBe(1)
  })

  it('reuses the child for later requests and answers them in order, tolerating split chunks and CRLF', async () => {
    const { host, children } = harness()
    const first = host.send('one', 1_000)
    children[0].reply('{"n"')
    children[0].reply(':1}\r\n')
    expect(await first).toEqual({ kind: 'reply', line: '{"n":1}' })
    const second = host.send('two', 1_000)
    children[0].reply('{"n":2}\n')
    expect(await second).toEqual({ kind: 'reply', line: '{"n":2}' })
    expect(children).toHaveLength(1)
    expect(host.generation).toBe(1)
  })

  it('refuses a second request while one is in flight, without writing it', async () => {
    const { host, children } = harness()
    const first = host.send('one', 1_000)
    expect(await host.send('two', 1_000)).toEqual({ kind: 'unavailable' })
    expect(children[0].written).toEqual(['one\n'])
    children[0].reply('{}\n')
    await first
  })

  it('has nothing to run on a machine without the helper: unavailable, no spawn', async () => {
    const { host, children } = harness({ spec: () => null })
    expect(await host.send('x', 1_000)).toEqual({ kind: 'unavailable' })
    expect(children).toHaveLength(0)
  })

  it('a spawn that throws is unavailable', async () => {
    const host = createJsonLineHelperHost({
      spec: () => ({ command: '/x', args: [] }),
      spawn: () => {
        throw new Error('EACCES')
      }
    })
    expect(await host.send('x', 1_000)).toEqual({ kind: 'unavailable' })
  })

  it('kills the child on a timeout so its tokens die with it, and the next send starts a new generation', async () => {
    vi.useFakeTimers()
    const { host, children } = harness()
    const sent = host.send('x', 500)
    vi.advanceTimersByTime(500)
    expect(await sent).toEqual({ kind: 'timeout' })
    expect(children[0].signals).toEqual(['SIGKILL'])
    const next = host.send('y', 500)
    children[1].reply('{}\n')
    expect(await next).toEqual({ kind: 'reply', line: '{}' })
    expect(host.generation).toBe(2)
  })

  it('a child that exits mid-request settles it as exited', async () => {
    const { host, children } = harness()
    const sent = host.send('x', 1_000)
    children[0].emit('exit', 1, null)
    expect(await sent).toEqual({ kind: 'exited' })
  })

  it('a spawn error mid-request settles it as exited', async () => {
    const { host, children } = harness()
    const sent = host.send('x', 1_000)
    children[0].emit('error', new Error('boom'))
    expect(await sent).toEqual({ kind: 'exited' })
  })

  it('an over-long reply is not accepted and ends the child', async () => {
    const { host, children } = harness({ maxReplyChars: 16 })
    const sent = host.send('x', 1_000)
    children[0].reply(`${'a'.repeat(40)}\n`)
    expect(await sent).toEqual({ kind: 'exited' })
    expect(children[0].signals).toEqual(['SIGKILL'])
  })

  it('an unterminated flood past the limit is not buffered forever', async () => {
    const { host, children } = harness({ maxReplyChars: 16 })
    const sent = host.send('x', 1_000)
    children[0].reply('b'.repeat(64))
    expect(await sent).toEqual({ kind: 'exited' })
  })

  it('a line nobody asked for is dropped, not delivered to the next request', async () => {
    const { host, children } = harness()
    const first = host.send('x', 1_000)
    children[0].reply('{"n":1}\n')
    await first
    children[0].reply('{"unsolicited":true}\n')
    const second = host.send('y', 1_000)
    children[0].reply('{"n":2}\n')
    expect(await second).toEqual({ kind: 'reply', line: '{"n":2}' })
  })

  it('stop ends the child, settles an in-flight request as exited, is idempotent and a later send restarts', async () => {
    const { host, children } = harness()
    const sent = host.send('x', 1_000)
    host.stop()
    host.stop()
    expect(await sent).toEqual({ kind: 'exited' })
    expect(children[0].signals).toEqual(['SIGKILL'])
    const again = host.send('y', 1_000)
    children[1].reply('{}\n')
    expect(await again).toEqual({ kind: 'reply', line: '{}' })
    expect(host.generation).toBe(2)
  })

  it('output from a child that was already replaced is ignored', async () => {
    const { host, children } = harness()
    const first = host.send('x', 1_000)
    host.stop()
    await first
    const second = host.send('y', 1_000)
    children[0].reply('{"stale":true}\n')
    children[1].reply('{"fresh":true}\n')
    expect(await second).toEqual({ kind: 'reply', line: '{"fresh":true}' })
  })
})
