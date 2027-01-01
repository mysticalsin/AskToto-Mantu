import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ tryAsk: vi.fn(), runCliStream: vi.fn(), demand: vi.fn(), detectCli: vi.fn() }))
vi.mock('../cli', () => ({ runCliStream: h.runCliStream, detectCli: h.detectCli }))
vi.mock('../cli-warm-wiring', () => ({ warmCli: { tryAsk: h.tryAsk }, demandWarmCli: h.demand }))

import { streamCli } from './cli'

beforeEach(() => {
  h.tryAsk.mockReset()
  h.runCliStream.mockReset()
  h.demand.mockReset()
})

const opts = (providerId: string): Parameters<typeof streamCli>[0] =>
  ({
    providerId,
    model: 'haiku',
    system: 'sys',
    idleMs: undefined,
    req: { mode: 'answer', history: [{ role: 'user', content: 'earlier' }], prompt: 'now', transcript: '' },
    handlers: { onDelta: () => {}, onDone: () => {}, onError: () => {} }
  }) as unknown as Parameters<typeof streamCli>[0]

describe('streamCli warm routing', () => {
  it('uses the warm handle when there is one, and does not start a second child', () => {
    const handle = { abort: vi.fn() }
    h.tryAsk.mockReturnValueOnce(handle)
    expect(streamCli(opts('claude-cli'))).toBe(handle)
    expect(h.demand).not.toHaveBeenCalled()
    expect(h.runCliStream).not.toHaveBeenCalled()
  })

  it('falls back to the one-shot spawn with the same ask, history flattened as before', () => {
    const spawned = { abort: vi.fn() }
    h.tryAsk.mockReturnValueOnce(null)
    h.runCliStream.mockReturnValueOnce(spawned)
    expect(streamCli(opts('claude-cli'))).toBe(spawned)
    const passed = h.runCliStream.mock.calls[0][0]
    expect(passed.prompt).toContain('User: earlier')
    expect(passed.model).toBe('haiku')
    expect(passed.providerId).toBe('claude-cli')
    expect(h.tryAsk.mock.calls.at(-1)?.[0]).toBe(passed)
    expect(h.demand).not.toHaveBeenCalled()
  })

  it('lets a person go first: an answer nobody pressed for counts as background', () => {
    h.tryAsk.mockReturnValue({ abort: vi.fn() })
    const background = (req: Record<string, unknown>): boolean => {
      const ask = opts('claude-cli')
      streamCli({ ...ask, req: { ...ask.req, ...req } })
      return h.tryAsk.mock.calls.at(-1)?.[0].background
    }
    expect([{}, { outputIntent: 'direct' }].map(background)).toEqual([false, false])
    expect([{ outputIntent: 'ambient' }, { outputIntent: 'prepared' }].map(background)).toEqual([true, true])
    expect([{ mode: 'recap' }, { mode: 'summary' }].map(background)).toEqual([true, true])
  })

  it('does not demand a warm claude child for a codex ask', () => {
    h.tryAsk.mockReturnValueOnce(null)
    h.runCliStream.mockReturnValueOnce({ abort: vi.fn() })
    streamCli(opts('codex-cli'))
    expect(h.demand).not.toHaveBeenCalled()
    expect(h.tryAsk).toHaveBeenCalledTimes(1)
  })
})

describe('streamCli codex step-up', () => {
  it('reads the CLI version before asking for the step-up model, and steps down on an old one', async () => {
    h.runCliStream.mockReturnValue({ abort: vi.fn() })
    h.detectCli.mockResolvedValue({ ok: true, version: 'codex-cli 0.158.0' })
    streamCli({ ...opts('codex-cli'), model: 'gpt-6.1-terra' })
    await vi.waitFor(() => expect(h.runCliStream).toHaveBeenCalledTimes(1))
    expect(h.runCliStream.mock.calls[0][0].model).toBe('gpt-6-luna#medium')
    const done = vi.fn()
    h.runCliStream.mockClear()
    streamCli({
      ...opts('codex-cli'),
      model: 'gpt-6.1-terra',
      handlers: { ...opts('codex-cli').handlers, onDone: done }
    })
    await vi.waitFor(() => expect(h.runCliStream).toHaveBeenCalledTimes(1))
    h.runCliStream.mock.calls[0][0].handlers.onDone({ cacheStatus: 'n/a' })
    expect(done).toHaveBeenCalledWith({ cacheStatus: 'n/a' }, { status: 'complete', model: 'gpt-6-luna' })
  })

  it('asks for a place like any other CLI child, so a weak PC can cap it', async () => {
    const handle = { abort: vi.fn() }
    h.tryAsk.mockReturnValue(handle)
    h.detectCli.mockResolvedValue({ ok: true, version: 'codex-cli 0.158.0' })
    const step = streamCli({ ...opts('codex-cli'), model: 'gpt-6.1-terra' })
    await vi.waitFor(() => expect(h.tryAsk).toHaveBeenCalledTimes(1))
    expect(h.runCliStream).not.toHaveBeenCalled()
    step.abort()
    expect(handle.abort).toHaveBeenCalledTimes(1)
  })

  it('counts a version check with no answer in 3 s as an old CLI', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    try {
      const fresh = await import('./cli')
      h.runCliStream.mockReturnValue({ abort: vi.fn() })
      h.detectCli.mockReturnValue(new Promise(() => {}))
      fresh.streamCli({ ...opts('codex-cli'), model: 'gpt-6.1-terra' })
      await vi.advanceTimersByTimeAsync(3000)
      expect(h.runCliStream).toHaveBeenCalledTimes(1)
      expect(h.runCliStream.mock.calls[0][0].model).toBe('gpt-6-luna#medium')
    } finally {
      vi.useRealTimers()
    }
  })
})
