import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createJsonLineHelperHost, type JsonLineChild } from '../../infra/process/json-line-helper-host'
import { createMacOcrSession, MAC_OCR_IDLE_MS, MAC_OCR_SERVE_ARGS } from './mac-ocr-session'

const IMAGE = Buffer.from('synthetic-frame').toString('base64')

function line(id: number): string {
  return JSON.stringify({
    id,
    ok: true,
    width: 32,
    height: 32,
    lines: [{ text: 'sample board notes for the session', confidence: 0.99, box: [0.1, 0.2, 0.3, 0.04] }]
  })
}

interface FakeProc extends EventEmitter {
  stdout: EventEmitter
  stdin: {
    write(data: string, callback?: (error?: Error | null) => void): boolean
    on(): void
  }
  kill(): boolean
  exit(): void
}

function fakeChild(): FakeProc {
  const proc = new EventEmitter() as FakeProc
  proc.stdout = new EventEmitter()
  proc.stdin = {
    write(_data: string, callback?: (error?: Error | null) => void) {
      callback?.()
      return true
    },
    on() {
      return undefined
    }
  }
  proc.kill = () => true
  proc.exit = () => {
    proc.emit('exit', 1, null)
    proc.emit('close', 1, null)
  }
  return proc
}

describe('mac OCR session', () => {
  it('keeps one helper for two reads and asks for the long-lived serve mode', async () => {
    const children: Array<ReturnType<typeof fakeChild>> = []
    const spawn = vi.fn(() => {
      const child = fakeChild()
      children.push(child)
      return child as unknown as JsonLineChild
    })
    const host = createJsonLineHelperHost({
      spec: () => ({ command: 'metis-mac-helper', args: [...MAC_OCR_SERVE_ARGS] }),
      spawn
    })
    const session = createMacOcrSession({ host, idleStopMs: MAC_OCR_IDLE_MS })
    const first = session.read(IMAGE)
    const child = children[0]
    expect(child).toBeDefined()
    child?.stdout.emit('data', `${line(1)}\n`)
    expect((await first)?.lines[0]?.text).toContain('sample board')
    const second = session.read(IMAGE)
    child?.stdout.emit('data', `${line(2)}\n`)
    expect((await second)?.width).toBe(32)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(MAC_OCR_SERVE_ARGS).toEqual(['ocr', '--serve'])
    expect(MAC_OCR_IDLE_MS).toBe(60_000)
    session.stop()
  })

  it('starts a new helper after the previous one exits', async () => {
    const children: Array<ReturnType<typeof fakeChild>> = []
    const spawn = vi.fn(() => {
      const child = fakeChild()
      children.push(child)
      return child as unknown as JsonLineChild
    })
    const host = createJsonLineHelperHost({
      spec: () => ({ command: 'metis-mac-helper', args: [...MAC_OCR_SERVE_ARGS] }),
      spawn
    })
    const session = createMacOcrSession({ host })
    const crashed = session.read(IMAGE)
    children[0]?.exit()
    expect(await crashed).toBeNull()
    const again = session.read(IMAGE)
    children[1]?.stdout.emit('data', `${line(1)}\n`)
    expect((await again)?.lines).toHaveLength(1)
    expect(spawn).toHaveBeenCalledTimes(2)
    session.stop()
  })

  it('kills the helper after a timeout so the next request id starts at 1', async () => {
    const sent: string[] = []
    const host = {
      generation: 0,
      stop: vi.fn(),
      send: vi.fn(async (body: string) => {
        sent.push(body)
        if (sent.length === 1) return { kind: 'timeout' as const }
        return { kind: 'reply' as const, line: line(1) }
      })
    }
    const session = createMacOcrSession({ host })
    expect(await session.read(IMAGE)).toBeNull()
    expect(host.stop).toHaveBeenCalledTimes(1)
    expect((await session.read(IMAGE))?.width).toBe(32)
    expect(sent[1]?.startsWith('1\t')).toBe(true)
    session.stop()
  })

  it('backs off after 3 consecutive timeouts instead of respawning in a tight loop', async () => {
    let clock = 1_000
    const host = {
      generation: 0,
      stop: vi.fn(),
      send: vi.fn(async () => ({ kind: 'timeout' as const }))
    }
    const session = createMacOcrSession({ host, backoffMs: 60_000, now: () => clock })
    expect(await session.read(IMAGE)).toBeNull()
    expect(await session.read(IMAGE)).toBeNull()
    expect(await session.read(IMAGE)).toBeNull()
    expect(host.send).toHaveBeenCalledTimes(3)
    // Inside cooldown: no spawn/send
    clock += 10_000
    expect(await session.read(IMAGE)).toBeNull()
    expect(host.send).toHaveBeenCalledTimes(3)
    // After cooldown expires: resumes probing
    clock += 60_000
    expect(await session.read(IMAGE)).toBeNull()
    expect(host.send).toHaveBeenCalledTimes(4)
    session.stop()
  })

  it('restarts after a reply id that does not match the request', async () => {
    const sent: string[] = []
    const host = {
      generation: 0,
      stop: vi.fn(),
      send: vi.fn(async (body: string) => {
        sent.push(body)
        if (sent.length === 1) return { kind: 'reply' as const, line: line(99) }
        return { kind: 'reply' as const, line: line(1) }
      })
    }
    const session = createMacOcrSession({ host })
    expect(await session.read(IMAGE)).toBeNull()
    expect(host.stop).toHaveBeenCalledTimes(1)
    expect((await session.read(IMAGE))?.lines).toHaveLength(1)
    expect(sent[0]?.startsWith('1\t')).toBe(true)
    expect(sent[1]?.startsWith('1\t')).toBe(true)
    session.stop()
  })
})
