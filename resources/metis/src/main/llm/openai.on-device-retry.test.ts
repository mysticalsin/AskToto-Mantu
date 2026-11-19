// A parameter-rejection retry sends the same messages again. The stored choice can flip to on-device while the
// first attempt is in flight, so the retry reads it again and does not send.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import type { StreamHandlers, StreamOptions } from './shared'

const transport = vi.hoisted(() => {
  class APIError extends Error {
    status: number
    error: unknown
    constructor(status: number, message: string) {
      super(message)
      this.status = status
      this.error = { message }
    }
  }
  const create = vi.fn()
  const ctor = Object.assign(
    vi.fn(function () {
      return { chat: { completions: { create } } }
    }),
    { APIError }
  )
  return { create, ctor, APIError, refusal: { value: null as string | null } }
})

vi.mock('openai', () => ({ default: transport.ctor }))
vi.mock('../on-device-intent', () => ({ onDeviceSendRefusal: () => transport.refusal.value }))

import { streamOpenAI } from './openai'

const REFUSAL = 'On-device processing is held. Métis did not send your question.'
const req = { id: 'retry-1', mode: 'answer', prompt: 'hello', history: [] } as AskStart

const opts = (h: StreamHandlers): StreamOptions => ({
  providerId: 'openai',
  kind: 'openai',
  apiKey: 'placeholder-not-a-real-key',
  model: 'gpt-4.1',
  temperature: 0,
  system: 'system',
  req,
  handlers: h
})

const handlers = (): StreamHandlers => ({ onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() })

const okStream = () => ({
  async *[Symbol.asyncIterator]() {
    yield { choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }
  }
})

describe('the OpenAI parameter-rejection retry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    transport.refusal.value = null
    transport.create.mockReset()
    transport.create.mockImplementation(okStream)
  })

  it('does not send again when the choice flips to on-device during the first attempt', async () => {
    transport.create.mockImplementationOnce(() => {
      transport.refusal.value = REFUSAL
      throw new transport.APIError(400, 'Unsupported parameter: stream_options')
    })
    const h = handlers()

    streamOpenAI(opts(h))

    await vi.waitFor(() => expect(h.onError).toHaveBeenCalledWith(REFUSAL))
    expect(transport.create).toHaveBeenCalledTimes(1)
    expect(h.onDone).not.toHaveBeenCalled()
  })

  it('still retries without the rejected parameter when the choice has not flipped', async () => {
    transport.create.mockImplementationOnce(() => {
      throw new transport.APIError(400, 'Unsupported parameter: stream_options')
    })
    const h = handlers()

    streamOpenAI(opts(h))

    await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
    expect(transport.create).toHaveBeenCalledTimes(2)
    expect(h.onError).not.toHaveBeenCalled()
  })
})
