import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import { detectAndFetchModels, fetchProviderModels } from './api-key-detect'

const openaiKey = 'sk-proj-' + 'a'.repeat(24)
const anthropicKey = 'sk-ant-' + 'b'.repeat(24)
const geminiKey = 'AIza' + 'c'.repeat(30)
const groqKey = 'gsk_' + 'd'.repeat(24)
const bareSk = 'sk-' + 'e'.repeat(28)

describe('fetchProviderModels', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches live OpenAI-compatible models, filters non-chat IDs, and keeps curated models first', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.openai.com/v1/models')
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${openaiKey}`)
      return new Response(
        JSON.stringify({
          data: [
            { id: 'text-embedding-3-small' },
            { id: 'whisper-1' },
            { id: 'dall-e-3' },
            { id: 'tts-1' },
            { id: 'omni-moderation-latest' },
            { id: 'gpt-4o' },
            { id: 'gpt-4.5-preview' },
            { id: 'o3-mini' }
          ]
        }),
        { status: 200 }
      )
    }

    const models = await fetchProviderModels('openai', openaiKey, undefined, { fetchImpl })
    // Curated models stay first in their original order
    expect(models.slice(0, PROVIDERS.openai.models.length)).toEqual(PROVIDERS.openai.models)
    // Live chat models appended without duplicates
    expect(models).toContain('gpt-4.5-preview')
    expect(models).toContain('o3-mini')
    expect(models.filter((m) => m === 'gpt-4o')).toHaveLength(1)
    // Non-chat models filtered out
    expect(models).not.toContain('text-embedding-3-small')
    expect(models).not.toContain('whisper-1')
    expect(models).not.toContain('dall-e-3')
    expect(models).not.toContain('tts-1')
    expect(models).not.toContain('omni-moderation-latest')
  })

  it('fetches Anthropic models with x-api-key and anthropic-version headers', async () => {
    let seenUrl = ''
    let seenHeaders: Record<string, string> = {}
    const fetchImpl: typeof fetch = async (input, init) => {
      seenUrl = String(input)
      new Headers(init?.headers).forEach((v, k) => {
        seenHeaders[k] = v
      })
      return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-6' }, { id: 'claude-next-test' }] }), {
        status: 200
      })
    }

    const models = await fetchProviderModels('anthropic', anthropicKey, undefined, { fetchImpl })
    expect(seenUrl).toBe('https://api.anthropic.com/v1/models')
    expect(seenHeaders['x-api-key']).toBe(anthropicKey)
    expect(seenHeaders['anthropic-version']).toBe('2023-06-01')
    expect(seenHeaders.authorization).toBeUndefined()
    expect(models).toContain('claude-next-test')
    expect(models.slice(0, PROVIDERS.anthropic.models.length)).toEqual(PROVIDERS.anthropic.models)
  })

  it('normalizes Gemini models/ prefix and filters non-chat Gemini entries', async () => {
    let seenUrl = ''
    const fetchImpl: typeof fetch = async (input) => {
      seenUrl = String(input)
      return new Response(
        JSON.stringify({
          data: [
            { id: 'models/gemini-2.5-flash' },
            { id: 'models/gemini-2.5-flash-lite' },
            { id: 'models/text-embedding-004' },
            { id: 'models/imagen-3.0-generate-002' }
          ]
        }),
        { status: 200 }
      )
    }

    const models = await fetchProviderModels('gemini', geminiKey, undefined, { fetchImpl })
    expect(seenUrl).not.toContain(geminiKey)
    expect(models).toContain('gemini-2.5-flash-lite')
    expect(models).not.toContain('models/gemini-2.5-flash')
    expect(models).not.toContain('text-embedding-004')
    expect(models).not.toContain('imagen-3.0-generate-002')
  })

  it('falls back cleanly to curated models on HTTP error, timeout, or invalid JSON', async () => {
    const errModels = await fetchProviderModels('groq', groqKey, undefined, {
      fetchImpl: async () => new Response('down', { status: 500 })
    })
    expect(errModels).toEqual(PROVIDERS.groq.models)

    const badJson = await fetchProviderModels('groq', groqKey, undefined, {
      fetchImpl: async () => new Response('not-json', { status: 200 })
    })
    expect(badJson).toEqual(PROVIDERS.groq.models)

    const timedOut = await fetchProviderModels('groq', groqKey, undefined, {
      timeoutMs: 15,
      fetchImpl: (_u, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))
          })
        })
    })
    expect(timedOut).toEqual(PROVIDERS.groq.models)
  })

  it('rejects non-https custom URLs without making a network request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const models = await fetchProviderModels('custom', bareSk, 'http://127.0.0.1:8080/v1', { fetchImpl })
    expect(models).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('detectAndFetchModels', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns clean errors for empty, short, and org-blocked keys without probing', async () => {
    const testProvider = vi.fn()
    const fetchImpl = vi.fn<typeof fetch>()
    const deps = { allowedProviders: ['openai'] as string[], testProvider, fetchImpl }

    expect(await detectAndFetchModels('   ', deps)).toEqual({
      ok: false,
      error: 'Paste a complete API key.'
    })
    expect(await detectAndFetchModels('short', deps)).toEqual({
      ok: false,
      error: 'Paste a complete API key.'
    })
    expect(await detectAndFetchModels(anthropicKey, deps)).toEqual({
      ok: false,
      error: 'That provider is restricted by your organization.'
    })
    expect(testProvider).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('probes only the matched unique-prefix provider and succeeds even when /models fails', async () => {
    const testProvider = vi.fn(async () => ({ ok: true }))
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('unavailable', { status: 503 }))

    const res = await detectAndFetchModels(groqKey, {
      allowedProviders: null,
      testProvider,
      fetchImpl
    })

    expect(testProvider).toHaveBeenCalledTimes(1)
    expect(testProvider).toHaveBeenCalledWith('groq', groqKey)
    expect(res).toEqual({
      ok: true,
      provider: 'groq',
      models: PROVIDERS.groq.models,
      defaultModel: PROVIDERS.groq.defaultModel
    })
  })

  it('probes bare sk- candidates in parallel, picks the first match, aborts remaining probes, and never probes custom/cloudflare/disallowed', async () => {
    const probed: string[] = []
    let openaiAborted = false
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('api.deepseek.com')) {
        probed.push('deepseek')
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-v4-flash' }, { id: 'deepseek-v4-live' }] }), {
          status: 200
        })
      }
      if (url.includes('api.openai.com')) {
        probed.push('openai')
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            openaiAborted = true
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
      }
      probed.push(url)
      return new Response('unauthorized', { status: 401 })
    }

    const res = await detectAndFetchModels(bareSk, {
      allowedProviders: ['openai', 'deepseek', 'custom', 'cloudflare'],
      fetchImpl
    })

    expect(res.ok).toBe(true)
    expect(res.provider).toBe('deepseek')
    expect(res.models).toContain('deepseek-v4-flash')
    expect(res.models).toContain('deepseek-v4-live')
    expect(res.defaultModel).toBe(PROVIDERS.deepseek.defaultModel)
    expect(openaiAborted).toBe(true)
    // Never probed qwen or mistral (excluded by allowlist), nor custom/cloudflare
    expect(probed.every((p) => p === 'openai' || p === 'deepseek')).toBe(true)
  })

  it('returns candidates for manual fallback when no auto-probed sk- provider accepts the key', async () => {
    const fetchImpl: typeof fetch = async () => new Response(`bad key ${bareSk}`, { status: 401 })

    const res = await detectAndFetchModels(bareSk, {
      allowedProviders: null,
      fetchImpl
    })

    expect(res.ok).toBe(false)
    expect(res.error).toBe('Could not verify this key automatically. Pick a provider below.')
    expect(res.error).not.toContain(bareSk)
    expect(res.candidates).toEqual(['openai', 'deepseek', 'mistral', 'dust', 'cloudflare', 'custom'])
  })

  it('normalizes quoted, Bearer-prefixed, and newline-padded DeepSeek keys during auto-detection', async () => {
    const seenAuth: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      seenAuth.push(new Headers(init?.headers).get('authorization') ?? '')
      if (url.includes('api.deepseek.com')) {
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-v4-flash' }] }), { status: 200 })
      }
      return new Response('unauthorized', { status: 401 })
    }

    const res = await detectAndFetchModels(`"Bearer ${bareSk}\n"`, {
      allowedProviders: ['openai', 'deepseek', 'mistral'],
      fetchImpl
    })

    expect(res.ok).toBe(true)
    expect(res.provider).toBe('deepseek')
    expect(seenAuth.every((header) => header === `Bearer ${bareSk}`)).toBe(true)
  })

  it('never leaks the secret in error messages or logs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await detectAndFetchModels(groqKey, {
      allowedProviders: null,
      testProvider: async () => ({ ok: false, error: `rejected ${groqKey}` }),
      fetchImpl: vi.fn<typeof fetch>()
    })

    expect(res.ok).toBe(false)
    expect(res.error).not.toContain(groqKey)
    expect(JSON.stringify([log.mock.calls, warn.mock.calls, err.mock.calls])).not.toContain(groqKey)
  })
})
