import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ tryAsk: vi.fn(), runCliStream: vi.fn() }))
vi.mock('../cli', () => ({ runCliStream: h.runCliStream }))
vi.mock('../cli-warm-wiring', () => ({ warmCli: { tryAsk: h.tryAsk } }))

import { streamCli } from './cli'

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
  it('uses the warm handle when there is one, and never spawns', () => {
    const handle = { abort: vi.fn() }
    h.tryAsk.mockReturnValueOnce(handle)
    expect(streamCli(opts('claude-cli'))).toBe(handle)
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
  })
})
