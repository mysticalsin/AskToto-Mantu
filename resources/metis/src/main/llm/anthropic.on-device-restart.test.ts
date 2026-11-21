// A cache-TTL rejection starts a second stream with the same transcript. The stored choice can flip to on-device
// while the first stream is in flight, so the restart reads it again and does not send.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import type { StreamHandlers, StreamOptions } from './shared'

const transport = vi.hoisted(() => {
  const state = {
    finalMessage: vi.fn(),
    listeners: {} as Record<string, (value: unknown) => void>,
    refusal: null as string | null
  }
  const stream = {
    on: vi.fn((event: string, listener: (value: unknown) => void) => {
      state.listeners[event] = listener
      return stream
    }),
    finalMessage: state.finalMessage,
    abort: vi.fn()
  }
  const streamFn = vi.fn(() => stream)
  const ctor = vi.fn(function () {
    return { messages: { stream: streamFn } }
  })
  return { state, streamFn, ctor }
})

vi.mock('@anthropic-ai/sdk', () => ({ default: transport.ctor }))
vi.mock('../on-device-intent', () => ({ onDeviceSendRefusal: () => transport.state.refusal }))

import { streamAnthropic } from './anthropic'

const REFUSAL = 'On-device processing is held. Métis did not send your question.'
const req = { id: 'restart-1', mode: 'answer', prompt: 'hello', history: [] } as AskStart
const ttlError = (): Error => new Error('400 invalid request: cache_control ttl 1h is not supported')

const opts = (h: StreamHandlers): StreamOptions => ({
  providerId: 'anthropic',
  kind: 'anthropic',
  apiKey: 'placeholder-not-a-real-key',
  model: 'claude-sonnet-4-6',
  temperature: 0,
  system: 'system',
  req,
  handlers: h
})

const handlers = (): StreamHandlers => ({ onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() })

describe('the Anthropic cache-TTL restart', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    transport.state.listeners = {}
    transport.state.refusal = null
    transport.state.finalMessage.mockReset()
    transport.state.finalMessage.mockReturnValue(new Promise(() => {}))
  })

  it('does not restart when the choice flips to on-device before the error handler runs', () => {
    const h = handlers()
    streamAnthropic(opts(h))
    expect(transport.streamFn).toHaveBeenCalledTimes(1)

    transport.state.refusal = REFUSAL
    transport.state.listeners.error(ttlError())

    expect(transport.streamFn).toHaveBeenCalledTimes(1)
    expect(h.onError).toHaveBeenCalledWith(REFUSAL)
  })

  it('does not restart from the final-message rejection when the choice has flipped', async () => {
    let rejectFinal: (e: unknown) => void = () => {}
    transport.state.finalMessage.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectFinal = reject
      })
    )
    const h = handlers()
    streamAnthropic(opts(h))

    transport.state.refusal = REFUSAL
    rejectFinal(ttlError())

    await vi.waitFor(() => expect(h.onError).toHaveBeenCalledWith(REFUSAL))
    expect(transport.streamFn).toHaveBeenCalledTimes(1)
  })

  it('still restarts on the 5 minute TTL when the choice has not flipped', () => {
    const h = handlers()
    streamAnthropic(opts(h))

    transport.state.listeners.error(ttlError())

    expect(transport.streamFn).toHaveBeenCalledTimes(2)
    expect(h.onError).not.toHaveBeenCalled()
  })
})
