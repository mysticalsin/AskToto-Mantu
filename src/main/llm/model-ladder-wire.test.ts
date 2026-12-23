import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { resetModelMemory } from '@shared/model-ladder'
import type { StreamOptions } from './shared'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: {} }))

const anthro = vi.hoisted(() => ({ bodies: [] as Record<string, unknown>[], outcomes: [] as unknown[] }))
vi.mock('@anthropic-ai/sdk', () => ({
  default: Object.assign(
    function () {
      return {
        messages: {
          stream: (body: Record<string, unknown>) => {
            anthro.bodies.push(body)
            const outcome = anthro.outcomes.shift()
            return {
              on: (event: string, cb: (t: string) => void) => {
                if (event === 'text' && !outcome) queueMicrotask(() => cb('ok'))
              },
              abort: () => {},
              finalMessage: () =>
                outcome instanceof Error
                  ? Promise.reject(outcome)
                  : Promise.resolve(outcome ?? { stop_reason: 'end_turn' })
            }
          }
        }
      }
    },
    { mock: true }
  )
}))

const oa = vi.hoisted(() => ({ bodies: [] as Record<string, unknown>[], outcomes: [] as unknown[] }))
vi.mock('openai', () => {
  class APIError extends Error {
    constructor(
      public status: number,
      message: string
    ) {
      super(`${status} ${message}`)
    }
  }
  const Ctor = function () {
    return {
      chat: {
        completions: {
          create: (body: Record<string, unknown>) => {
            oa.bodies.push(body)
            const outcome = oa.outcomes.shift()
            const refused = outcome as { status?: number; message?: string } | undefined
            if (refused?.status) throw new APIError(refused.status, refused.message ?? '')
            return Promise.resolve(
              (async function* () {
                yield { choices: [{ delta: { content: outcome ?? 'ok' }, finish_reason: 'stop' }] }
              })()
            )
          }
        }
      }
    }
  }
  return { default: Object.assign(Ctor, { APIError, mock: true }) }
})

import { streamAnthropic } from './anthropic'
import { streamOpenAI } from './openai'

beforeEach(() => {
  resetModelMemory()
  anthro.bodies.length = 0
  anthro.outcomes.length = 0
  oa.bodies.length = 0
  oa.outcomes.length = 0
})

async function run(
  stream: (o: StreamOptions) => unknown,
  over: Partial<StreamOptions> & { mode?: AskStart['mode'] }
): Promise<{ text: string; done: number; errors: string[] }> {
  const got = { text: '', done: 0, errors: [] as string[] }
  stream({
    providerId: 'openai',
    kind: 'openai',
    apiKey: 'k',
    model: 'gpt-6-luna',
    temperature: 0.4,
    system: 'sys',
    req: { id: 'x', mode: over.mode ?? 'answer', prompt: 'hello', history: [] } as AskStart,
    handlers: {
      onDelta: (t) => (got.text += t),
      onDone: () => got.done++,
      onError: (m) => got.errors.push(m)
    },
    ...over
  })
  await vi.waitFor(() => expect(got.done + got.errors.length).toBe(1))
  return got
}

describe('Claude on the wire', () => {
  const claude = { providerId: 'anthropic', kind: 'anthropic' } as const

  it('sends effort low and no temperature to Haiku 5.5, thinking off on a live suggestion', async () => {
    await run(streamAnthropic, { ...claude, model: 'claude-haiku-5-5', reasoningEffort: 'low' })
    await run(streamAnthropic, { ...claude, model: 'claude-haiku-5-5', reasoningEffort: 'low', mode: 'suggest' })
    expect(anthro.bodies[0]).toMatchObject({ output_config: { effort: 'low' }, max_tokens: 8192 })
    expect(anthro.bodies[0]).not.toHaveProperty('temperature')
    expect(anthro.bodies[0]).not.toHaveProperty('thinking')
    expect(anthro.bodies[1]).toMatchObject({ thinking: { type: 'disabled' } })
  })

  it('moves to Haiku 4.5 when the account has no Haiku 5.5, without effort, and remembers it', async () => {
    const refused = Object.assign(
      new Error('404 {"error":{"type":"not_found_error","message":"model: claude-haiku-5-5"}}'),
      {
        status: 404
      }
    )
    anthro.outcomes.push(refused)
    const got = await run(streamAnthropic, { ...claude, model: 'claude-haiku-5-5', reasoningEffort: 'low' })
    expect(got.errors).toEqual([])
    expect(anthro.bodies.map((b) => b.model)).toEqual(['claude-haiku-5-5', 'claude-haiku-4-5'])
    expect(anthro.bodies[1]).toMatchObject({ temperature: 0.4 })
    expect(anthro.bodies[1]).not.toHaveProperty('output_config')
    await run(streamAnthropic, { ...claude, model: 'claude-haiku-5-5' })
    expect(anthro.bodies[2]?.model).toBe('claude-haiku-4-5')
  })

  it('ends a refusal with no text as an error, not an empty success', async () => {
    anthro.outcomes.push({ stop_reason: 'refusal' })
    const got = await run(streamAnthropic, { ...claude, model: 'claude-haiku-5-5' })
    expect(got.done).toBe(0)
    expect(got.errors[0]).toMatch(/declined/i)
  })
})

describe('OpenAI-compatible on the wire', () => {
  it('asks GPT-6 Luna to answer at once, with the fields it accepts', async () => {
    await run(streamOpenAI, { reasoningEffort: 'none' })
    expect(oa.bodies[0]).toMatchObject({ reasoning_effort: 'none', max_completion_tokens: 4096 })
    expect(oa.bodies[0]).not.toHaveProperty('temperature')
    expect(oa.bodies[0]).not.toHaveProperty('max_tokens')
  })

  it('applies the ladder setting when a caller passes none', async () => {
    await run(streamOpenAI, {})
    expect(oa.bodies[0]).toMatchObject({ reasoning_effort: 'none' })
  })

  it('sends a model outside the ladder nothing new', async () => {
    await run(streamOpenAI, { model: 'gpt-4.1', reasoningEffort: 'none' })
    expect(oa.bodies[0]).not.toHaveProperty('reasoning_effort')
    expect(oa.bodies[0]).toMatchObject({ temperature: 0.4, max_tokens: 4096 })
  })

  it('uses DeepSeek thinking and NVIDIA template fields', async () => {
    await run(streamOpenAI, { providerId: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'none' })
    await run(streamOpenAI, { providerId: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' })
    expect(oa.bodies[0]).toMatchObject({ thinking: { type: 'disabled' } })
    expect(oa.bodies[0]).not.toHaveProperty('reasoning_effort')
    expect(oa.bodies[1]).toMatchObject({ chat_template_kwargs: { enable_thinking: false } })
  })

  it('drops the setting when the server refuses it', async () => {
    oa.outcomes.push({ status: 400, message: "Unsupported parameter: 'thinking'" })
    const got = await run(streamOpenAI, { providerId: 'minimax', model: 'MiniMax-M3' })
    expect(got.errors).toEqual([])
    expect(oa.bodies[1]).not.toHaveProperty('thinking')
  })

  it('tries the next candidate on a retired model, and never on a rate limit', async () => {
    oa.outcomes.push({ status: 404, message: 'The model does not exist' })
    await run(streamOpenAI, {})
    expect(oa.bodies.map((b) => b.model)).toEqual(['gpt-6-luna', 'gpt-4o-mini'])
    resetModelMemory()
    oa.bodies.length = 0
    oa.outcomes.push({ status: 429, message: 'Rate limit reached' })
    const got = await run(streamOpenAI, {})
    expect(oa.bodies).toHaveLength(1)
    expect(got.errors[0]).toMatch(/429/)
  })

  it('reads only the text parts of a chunked content list (Mistral reasoning)', async () => {
    oa.outcomes.push([
      { type: 'thinking', thinking: [{ type: 'text', text: 'hidden' }] },
      { type: 'text', text: 'shown' }
    ])
    const got = await run(streamOpenAI, { providerId: 'mistral', model: 'mistral-small-latest' })
    expect(got.text).toBe('shown')
  })
})
