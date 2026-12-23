/** The client that hands code highlighting to a worker, so compiling a grammar never freezes the window. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class FakeWorker {
  static made: FakeWorker[] = []
  sent: Array<{ id: number; code: string }> = []
  terminated = false
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  constructor() {
    FakeWorker.made.push(this)
  }
  postMessage(message: { id: number; code: string }): void {
    this.sent.push(message)
  }
  terminate(): void {
    this.terminated = true
  }
  reply(id: number, body: object): void {
    this.onmessage?.({ data: { id, ...body } })
  }
}

let highlightInWorker: (code: string, lang: string, theme: string) => Promise<string>

beforeEach(async () => {
  vi.useFakeTimers()
  FakeWorker.made = []
  vi.stubGlobal('Worker', FakeWorker)
  vi.resetModules()
  highlightInWorker = (await import('./shiki-client')).highlightInWorker
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('highlightInWorker', () => {
  it('starts no worker until the first request, then reuses it', () => {
    expect(FakeWorker.made).toHaveLength(0)
    void highlightInWorker('a', 'ts', 'github-dark')
    void highlightInWorker('b', 'ts', 'github-dark')
    expect(FakeWorker.made).toHaveLength(1)
  })

  it('matches answers by id, in any order', async () => {
    const first = highlightInWorker('a', 'ts', 'github-dark')
    const second = highlightInWorker('b', 'ts', 'github-dark')
    const [worker] = FakeWorker.made
    worker.reply(worker.sent[1].id, { html: 'B' })
    worker.reply(worker.sent[0].id, { html: 'A' })
    await expect(first).resolves.toBe('A')
    await expect(second).resolves.toBe('B')
  })

  it('rejects the request the worker could not highlight', async () => {
    const asked = highlightInWorker('a', 'ts', 'github-dark')
    const [worker] = FakeWorker.made
    worker.reply(worker.sent[0].id, { error: 'bad grammar' })
    await expect(asked).rejects.toThrow()
  })

  it('rejects everything waiting when the worker breaks, and starts a new one next time', async () => {
    const asked = highlightInWorker('a', 'ts', 'github-dark')
    const failed = expect(asked).rejects.toThrow()
    FakeWorker.made[0].onerror?.()
    await failed
    expect(FakeWorker.made[0].terminated).toBe(true)
    void highlightInWorker('b', 'ts', 'github-dark')
    expect(FakeWorker.made).toHaveLength(2)
  })

  it('gives a request 20 seconds, then stops the worker so later blocks are not stuck behind it', async () => {
    const stuck = expect(highlightInWorker('a', 'ts', 'github-dark')).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(19_000)
    const behind = expect(highlightInWorker('b', 'ts', 'github-dark')).rejects.toThrow()
    expect(FakeWorker.made[0].terminated).toBe(false)
    await vi.advanceTimersByTimeAsync(1_100)
    await stuck
    await behind
    expect(FakeWorker.made[0].terminated).toBe(true)
    void highlightInWorker('c', 'ts', 'github-dark').catch(() => {})
    expect(FakeWorker.made).toHaveLength(2)
  })

  it('ends the worker after 30 seconds without work, never while a request is in time', async () => {
    const asked = highlightInWorker('a', 'ts', 'github-dark')
    const [worker] = FakeWorker.made
    await vi.advanceTimersByTimeAsync(19_000)
    expect(worker.terminated).toBe(false)
    worker.reply(worker.sent[0].id, { html: 'A' })
    await asked
    await vi.advanceTimersByTimeAsync(29_000)
    expect(worker.terminated).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(worker.terminated).toBe(true)
  })
})
