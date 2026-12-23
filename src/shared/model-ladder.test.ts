import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  MODEL_LADDER,
  acceptsImages,
  claudeParams,
  isModelUnavailable,
  nextCandidate,
  resetModelMemory,
  wireParams,
  withModelFallback
} from './model-ladder'
import * as ladderModule from './model-ladder'
import {
  PROVIDERS,
  applyInteractiveGuardrail,
  holdTierClass,
  reasoningEffortFor,
  resolveModelTier,
  type ModelTier,
  type ProviderId
} from './providers'

const { namingModel } = ladderModule as unknown as {
  namingModel: <H extends object>(handlers: H, asked: string, answering: string) => H
}

/** provider, step, first candidate, settings on the wire, next candidate, picture ability */
type Row = [ProviderId, ModelTier, string, Record<string, unknown>, string | undefined, boolean]
const effort = (e: string): Record<string, unknown> => ({ reasoning_effort: e })
const off = { thinking: { type: 'disabled' } }
const TABLE: Row[] = [
  ['openai', 'base', 'gpt-6-luna', effort('none'), 'gpt-4o-mini', true],
  ['openai', 'think', 'gpt-6.1-terra', effort('low'), 'gpt-6-luna', true],
  ['openai', 'deep', 'gpt-6.1-terra', effort('medium'), 'gpt-6-luna', true],
  ['gemini', 'base', 'gemini-3.5-flash-lite', effort('minimal'), 'gemini-3.1-flash-lite', true],
  ['gemini', 'think', 'gemini-3.8-flash', effort('low'), 'gemini-3.6-flash', true],
  ['gemini', 'deep', 'gemini-3.8-flash', effort('medium'), 'gemini-3.6-flash', true],
  ['deepseek', 'base', 'deepseek-flash', off, 'deepseek-v4-flash', true],
  [
    'deepseek',
    'think',
    'deepseek-flash',
    { thinking: { type: 'enabled' }, reasoning_effort: 'low' },
    'deepseek-v4-flash',
    true
  ],
  [
    'deepseek',
    'deep',
    'deepseek-v4-pro',
    { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
    'deepseek-flash',
    false
  ],
  ['grok', 'base', 'grok-4.3', effort('none'), 'grok-4.3-latest', true],
  ['grok', 'think', 'grok-4.3', effort('medium'), 'grok-4.3-latest', true],
  ['grok', 'deep', 'grok-4.7', effort('medium'), 'grok-4.3', true],
  ['groq', 'base', 'openai/gpt-oss-20b', effort('low'), undefined, false],
  ['groq', 'think', 'openai/gpt-oss-120b', effort('medium'), 'openai/gpt-oss-20b', false],
  ['groq', 'deep', 'openai/gpt-oss-120b', effort('high'), 'openai/gpt-oss-20b', false],
  ['mistral', 'base', 'mistral-small-latest', effort('none'), 'mistral-small-2603', true],
  ['mistral', 'think', 'mistral-small-latest', effort('high'), 'mistral-small-2603', true],
  ['mistral', 'deep', 'mistral-large-4-0', effort('high'), 'mistral-large-latest', true],
  [
    'nvidia',
    'base',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    { chat_template_kwargs: { enable_thinking: false } },
    'qwen/qwen4-35b-a3b',
    false
  ],
  [
    'nvidia',
    'think',
    'nvidia/nemotron-3-ultra-550b-a55b',
    { chat_template_kwargs: { enable_thinking: false } },
    'qwen/qwen4-35b-a3b',
    false
  ],
  [
    'nvidia',
    'deep',
    'nvidia/nemotron-3-ultra-550b-a55b',
    { chat_template_kwargs: { enable_thinking: true } },
    'qwen/qwen4-35b-a3b',
    false
  ],
  ['minimax', 'base', 'MiniMax-M3', off, 'MiniMax-M3.1-Flash', true],
  ['minimax', 'think', 'MiniMax-M3', {}, 'MiniMax-M3.1-Flash', true],
  ['minimax', 'deep', 'MiniMax-M4', effort('high'), 'MiniMax-M3', true],
  ['kimi', 'base', 'kimi-for-coding', effort('low'), undefined, true],
  ['kimi', 'think', 'k3.2-flash', effort('low'), 'kimi-for-coding', true],
  ['kimi', 'deep', 'k3.1-pro', effort('low'), 'kimi-for-coding', true],
  ['openrouter', 'base', 'openai/gpt-6-luna', { reasoning: { effort: 'none' } }, 'openai/gpt-4o-mini', true],
  ['openrouter', 'think', 'openai/gpt-6.1-terra', { reasoning: { effort: 'low' } }, 'openai/gpt-6-luna', true],
  ['openrouter', 'deep', 'openai/gpt-6.1-terra', { reasoning: { effort: 'medium' } }, 'openai/gpt-6-luna', true]
]

beforeEach(() => resetModelMemory())

describe.each(TABLE)('%s %s', (id, step, first, fields, next, images) => {
  it('asks the first candidate with its settings', () => {
    expect(resolveModelTier(id, {}, {}, step)).toBe(first)
    expect(wireParams(id, first, reasoningEffortFor(id, step, false)).fields).toEqual(fields)
  })

  it('has its next candidate and picture ability', () => {
    expect(MODEL_LADDER[id]?.[step].ids[1]).toBe(next)
    expect(acceptsImages(id, first)).toBe(images)
  })
})

describe('Claude API', () => {
  it('asks Haiku 5.5, then Sonnet 5.6 one step up, and never Opus by default', () => {
    expect(resolveModelTier('anthropic', {}, {}, 'base')).toBe('claude-haiku-5-5')
    expect(resolveModelTier('anthropic', {}, {}, 'think')).toBe('claude-sonnet-5-6')
    expect(resolveModelTier('anthropic', {}, {}, 'deep')).toBe('claude-sonnet-5-6')
    expect(PROVIDERS.anthropic.defaultModel).toBe('claude-haiku-5-5')
    expect(nextCandidate('anthropic', 'claude-haiku-5-5')).toBe('claude-haiku-4-5')
    expect(nextCandidate('anthropic', 'claude-sonnet-5-6')).toBe('claude-sonnet-4-6')
  })

  it('sends effort only where supported, no sampling values on new or unknown ids', () => {
    expect(claudeParams('claude-haiku-5-5', { mode: 'answer', effort: 'low' })).toEqual({
      sampling: false,
      maxTokens: 8192,
      body: { output_config: { effort: 'low' } }
    })
    expect(claudeParams('claude-haiku-5-5', { mode: 'suggest', effort: 'low' })).toEqual({
      sampling: false,
      maxTokens: 4096,
      body: { thinking: { type: 'disabled' }, output_config: { effort: 'low' } }
    })
    expect(claudeParams('claude-sonnet-5-6', { mode: 'answer', effort: 'medium' }).body).toEqual({
      output_config: { effort: 'medium' }
    })
    expect(claudeParams('claude-sonnet-5-6', { mode: 'answer', effort: 'high' }).body).toEqual({
      output_config: { effort: 'high' }
    })
    expect(claudeParams('claude-haiku-4-5', { mode: 'answer', effort: 'low' })).toEqual({
      sampling: true,
      maxTokens: 4096,
      body: {}
    })
    for (const id of ['claude-opus-4-7', 'claude-opus-4-8', 'claude-sonnet-5', 'claude-nova-9']) {
      expect(claudeParams(id, { mode: 'answer' }).sampling, id).toBe(false)
    }
  })

  it('keeps room for the answer when a caller sets a small ceiling', () => {
    const short = claudeParams('claude-haiku-5-5', { mode: 'answer', maxOutputTokens: 300 })
    expect(short.maxTokens).toBe(300)
    expect(short.body).toMatchObject({ thinking: { type: 'disabled' } })
    // Sonnet 5.6 cannot turn thinking off, so it gets headroom instead.
    expect(claudeParams('claude-sonnet-5-6', { mode: 'answer', maxOutputTokens: 300 }).maxTokens).toBe(4396)
  })
})

describe('CLI providers', () => {
  it('claude keeps its aliases, codex and gemini use the ladder ids', () => {
    expect(applyInteractiveGuardrail('claude-cli', 'base', '')).toBe('haiku')
    expect(applyInteractiveGuardrail('claude-cli', 'deep', '')).toBe('sonnet')
    expect(resolveModelTier('claude-cli', {}, {}, 'deep')).toBe('sonnet')
    expect(applyInteractiveGuardrail('codex-cli', 'base', '')).toBe('gpt-6-luna')
    expect(applyInteractiveGuardrail('codex-cli', 'think', '')).toBe('gpt-6.1-terra')
    expect(applyInteractiveGuardrail('gemini-cli', 'base', '')).toBe('flash-lite')
    expect(applyInteractiveGuardrail('gemini-cli', 'think', '')).toBe('flash')
  })
})

describe('a chosen model answers on every level', () => {
  const ids = ['openai', 'openrouter', 'groq', 'mistral', 'minimax', 'deepseek', 'gemini', 'anthropic'] as const

  it.each(ids)('%s: the base pick also answers think and deep', (id) => {
    for (const tier of ['base', 'think', 'deep'] as const) {
      expect(resolveModelTier(id, { [id]: 'my-pick' }, {}, tier)).toBe('my-pick')
    }
  })

  it('a separate pick for a higher level wins there, and only there', () => {
    const base = { openai: 'my-pick' }
    expect(resolveModelTier('openai', base, { openai: 'my-thinker' }, 'think')).toBe('my-thinker')
    expect(resolveModelTier('openai', base, { openai: 'my-thinker' }, 'deep')).toBe('my-thinker')
    expect(resolveModelTier('openai', base, {}, 'deep', { openai: 'my-deepest' })).toBe('my-deepest')
    expect(resolveModelTier('openai', base, {}, 'think', { openai: 'my-deepest' })).toBe('my-pick')
    expect(resolveModelTier('openai', base, { openai: 'my-thinker' }, 'base')).toBe('my-pick')
  })

  it.each(['anthropic', 'claude-cli', 'codex-cli', 'gemini-cli'] as const)('%s: the guardrail keeps it', (id) => {
    for (const tier of ['base', 'think', 'deep'] as const) {
      expect(applyInteractiveGuardrail(id, tier, 'my-pick')).toBe('my-pick')
    }
  })

  it('a company policy pick is used at every level, on seat keys and Operator-funded', () => {
    for (const tier of ['base', 'think', 'deep'] as const) {
      for (const funded of [false, true]) {
        expect(holdTierClass('openai', tier, 'gpt-6-luna', 'company-model', funded)).toBe('company-model')
        expect(holdTierClass('anthropic', tier, 'claude-haiku-5-5', 'claude-opus-4-8', funded)).toBe('claude-opus-4-8')
      }
    }
  })
})

describe('retired ids are replaced when used, never on read', () => {
  it.each([
    ['openai', 'o4-mini', 'gpt-6-luna'],
    ['openai', 'gpt-4o', 'gpt-6.1-terra'],
    ['openai', 'gpt-4o-mini', 'gpt-6-luna'],
    ['openrouter', 'openai/gpt-4o-mini', 'openai/gpt-6-luna'],
    ['openrouter', 'deepseek/deepseek-chat', 'deepseek/deepseek-v4-flash'],
    ['openrouter', 'google/gemini-2.0-flash-001', 'openai/gpt-6-luna'],
    ['gemini', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini', 'gemini-2.5-pro', 'gemini-3.8-flash'],
    ['groq', 'moonshotai/kimi-k2-instruct', 'openai/gpt-oss-120b'],
    ['grok', 'grok-3', 'grok-4.3'],
    ['grok', 'grok-3-mini', 'grok-4.3'],
    ['grok', 'grok-4', 'grok-4.3'],
    ['nvidia', 'meta/llama-3.3-70b-instruct', 'nvidia/nemotron-3.5-lightning-30b-a3b'],
    ['nvidia', 'deepseek-ai/deepseek-r1', 'nvidia/nemotron-3-ultra-550b-a55b'],
    ['minimax', 'MiniMax-Text-01', 'MiniMax-M3'],
    ['minimax', 'abab6.5s-chat', 'MiniMax-M3'],
    ['deepseek', 'deepseek-chat', 'deepseek-flash'],
    ['deepseek', 'deepseek-reasoner', 'deepseek-flash'],
    ['deepseek', 'deepseek-v4-flash', 'deepseek-flash'],
    ['anthropic', 'claude-3-5-haiku-20241022', 'claude-haiku-5-5'],
    ['anthropic', 'claude-sonnet-4-5', 'claude-sonnet-5-6']
  ] as const)('%s %s is followed by %s', (id, old, successor) => {
    expect(nextCandidate(id, old)).toBe(successor)
  })

  it('no longer offers a retired id', () => {
    expect(PROVIDERS.deepseek.models).not.toContain('deepseek-v4-flash')
  })

  it('retries a retired id the provider answers with 400, and only a retired one', async () => {
    const asked = async (model: string, error: string): Promise<string[]> => {
      const models: string[] = []
      withModelFallback({ providerId: 'deepseek', model, handlers: { onDelta: vi.fn(), onError: vi.fn() } }, (o) => {
        models.push(o.model)
        if (models.length === 1) o.handlers.onError(error)
        return { abort: () => {} }
      })
      await new Promise((r) => setTimeout(r, 0))
      return models
    }
    // MQA-001: a saved id the provider retired must not read as a broken key.
    expect(await asked('deepseek-chat', '400 Model Not Exist')).toEqual(['deepseek-chat', 'deepseek-flash'])
    expect(await asked('my-own-model', '400 Model Not Exist')).toEqual(['my-own-model'])
    expect(await asked('deepseek-reasoner', "400 'temperature' is not supported with this model")).toEqual([
      'deepseek-reasoner'
    ])
  })
})

describe('Groq Llama ids, still served to Enterprise accounts', () => {
  it.each([
    ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
    ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b']
  ] as const)('keeps %s until Groq refuses it, then asks %s', (old, now) => {
    expect(resolveModelTier('groq', { groq: old }, {}, 'base')).toBe(old)
    expect(nextCandidate('groq', old)).toBe(now)
  })
})

describe('isModelUnavailable', () => {
  it.each([
    '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-haiku-5-5"}}',
    '404 The model `gpt-6-luna` does not exist or you do not have access to it.',
    '403 Project does not have access to model gpt-6.1-terra',
    // Groq answers 400 for a retired model, and says so
    '400 The model `llama-3.1-8b-instant` has been decommissioned and is no longer supported.',
    '404 No endpoints found for openai/gpt-6-luna.',
    '410 The model mistral-small-2603 has been retired.',
    "The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account."
  ])('says yes to %s', (m) => expect(isModelUnavailable(m)).toBe(true))

  it.each([
    '401 Incorrect API key provided',
    '429 Rate limit reached for model gpt-6-luna',
    '500 The server had an error',
    'Connection error.',
    'Stream timed out',
    "400 Unsupported parameter: 'temperature' is not supported with this model.",
    '400 model "MiniMax-M4" requires adaptive thinking; thinking.type="disabled" is not allowed',
    '403 User location is not supported for the API use.',
    '404 page not found',
    '404 <!DOCTYPE html><html><body>model not found</body></html>',
    '404 The API deployment for this resource does not exist.',
    '403 Model blocked by company policy',
    '400 Model Not Exist',
    '400 foo/bar is not a valid model ID'
  ])('says no to %s', (m) => expect(isModelUnavailable(m)).toBe(false))
})

describe('fallback ids get only fields they accept', () => {
  it.each([
    ['openai', 'gpt-4o-mini', 'none', {}],
    ['openrouter', 'openai/gpt-4o-mini', 'none', {}],
    ['minimax', 'MiniMax-M3.1-Flash', 'none', { reasoning_effort: 'low' }],
    ['minimax', 'MiniMax-M3.1-Flash', 'medium', { reasoning_effort: 'medium' }],
    ['groq', 'llama-3.1-8b-instant', 'low', {}]
  ] as const)('%s %s at %s', (id, model, level, fields) => {
    expect(wireParams(id, model, level).fields).toEqual(fields)
  })

  it('names no retired Groq id, and one Codex base model', () => {
    const groq = Object.values(MODEL_LADDER.groq!).flatMap((s) => s.ids)
    expect(groq.filter((m) => m.startsWith('llama-'))).toEqual([])
    expect(MODEL_LADDER['codex-cli']!.base.ids).toEqual(['gpt-6-luna'])
  })

  it('gives the Codex row the ladder models, so background work never runs on the CLI default', () => {
    expect(resolveModelTier('codex-cli', {}, {}, 'base')).toBe('gpt-6-luna')
    expect(resolveModelTier('codex-cli', {}, {}, 'deep')).toBe('gpt-6.1-terra')
    expect(PROVIDERS['codex-cli'].models).toEqual(['gpt-6-luna', 'gpt-6.1-terra'])
  })
})

describe('withModelFallback', () => {
  function run(errors: (string | null)[]): {
    models: string[]
    error: ReturnType<typeof vi.fn>
    go: () => Promise<void>
  } {
    const models: string[] = []
    const error = vi.fn()
    const go = async (): Promise<void> => {
      withModelFallback(
        { providerId: 'openai' as ProviderId, model: 'gpt-6-luna', handlers: { onDelta: vi.fn(), onError: error } },
        (o) => {
          const e = errors[models.length]
          models.push(o.model)
          if (e) o.handlers.onError(e)
          else o.handlers.onDelta('ok')
          return { abort: () => {} }
        }
      )
      await new Promise((r) => setTimeout(r, 0))
    }
    return { models, error, go }
  }

  it('tries the next candidate once and remembers the one that worked', async () => {
    const first = run(['404 The model does not exist', null])
    await first.go()
    expect(first.models).toEqual(['gpt-6-luna', 'gpt-4o-mini'])
    const later = run([null])
    await later.go()
    expect(later.models).toEqual(['gpt-4o-mini'])
  })

  it('names the model that really answered, only when it is not the one asked for', () => {
    const answered = (refuse: boolean): unknown => {
      const done = vi.fn()
      let calls = 0
      withModelFallback(
        {
          providerId: 'openai',
          model: 'gpt-6-luna',
          handlers: { onDelta: vi.fn(), onDone: done, onError: vi.fn() }
        },
        (o) => {
          if (refuse && calls++ === 0) o.handlers.onError('404 The model does not exist')
          else o.handlers.onDone({}, { status: 'complete' })
          return { abort: () => {} }
        }
      )
      return new Promise((r) => setTimeout(() => r(done.mock.calls[0]?.[1]), 0))
    }
    return Promise.resolve(answered(false))
      .then((c) => expect(c).toEqual({ status: 'complete' }))
      .then(() => answered(true))
      .then((c) => expect(c).toEqual({ status: 'complete', model: 'gpt-4o-mini' }))
  })

  it('does not rename an ask only because of the #effort suffix', () => {
    const handlers = { onDone: vi.fn() }
    expect(namingModel(handlers, 'gpt-6-luna#medium', 'gpt-6-luna#medium')).toBe(handlers)
  })

  const ask = (extra: object, fail = true): { models: string[]; errors: string[]; abort: () => void } => {
    const models: string[] = []
    const errors: string[] = []
    const opts = {
      providerId: 'openai',
      model: 'gpt-6-luna',
      ...extra,
      handlers: { onDelta: vi.fn(), onError: (m: string) => errors.push(m) }
    }
    const handle = withModelFallback(opts, (o) => {
      models.push(o.model)
      if (models.length > 1) o.handlers.onDelta('ok')
      else if (fail) o.handlers.onError('404 The model does not exist')
      return { abort: () => o.handlers.onError('404 The model does not exist') }
    })
    return { models, errors, abort: handle.abort }
  }
  const settled = (): Promise<unknown> => new Promise((r) => setTimeout(r, 0))

  it.each([[{ modelPinned: true }], [{ viaOperator: true }]])('tries no other model when %o', async (extra) => {
    const got = ask(extra)
    await settled()
    expect(got.models).toEqual(['gpt-6-luna'])
    expect(got.errors).toHaveLength(1)
  })

  it('forgets a refused id after 10 minutes, and at once for another key', async () => {
    const now = Date.now
    try {
      ask({ apiKey: 'first' })
      await settled()
      expect(ask({ apiKey: 'first' }, false).models).toEqual(['gpt-4o-mini'])
      expect(ask({ apiKey: 'second' }, false).models).toEqual(['gpt-6-luna'])
      Date.now = () => now() + 10 * 60_000 + 1
      expect(ask({ apiKey: 'first' }, false).models).toEqual(['gpt-6-luna'])
    } finally {
      Date.now = now
    }
  })

  it('says nothing after an abort', async () => {
    const got = ask({}, false)
    got.abort()
    await settled()
    expect(got.errors).toEqual([])
    expect(got.models).toEqual(['gpt-6-luna'])
  })

  it('never retries another kind of error, and never twice', async () => {
    const limited = run(['429 Rate limit reached'])
    await limited.go()
    expect(limited.models).toHaveLength(1)
    expect(limited.error).toHaveBeenCalledWith('429 Rate limit reached')
    const gone = run(['404 The model does not exist', '404 The model does not exist'])
    await gone.go()
    expect(gone.models).toHaveLength(2)
    expect(gone.error).toHaveBeenCalledTimes(1)
  })
})
