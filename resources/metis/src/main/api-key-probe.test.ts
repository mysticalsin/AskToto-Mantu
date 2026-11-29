import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeApiKey, scrubKey } from './api-key-probe'

const secret = 'sk-proj-' + 'x'.repeat(24)

interface Seen {
  url: string
  method: string
  body: unknown
  headers: Record<string, string>
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(init?.headers).forEach((value, key) => {
    out[key] = value
  })
  return out
}

function capture(status: number, body = '{"data":[]}'): { fetchImpl: typeof fetch; seen: () => Seen | null } {
  let seen: Seen | null = null
  const fetchImpl: typeof fetch = async (input, init) => {
    seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ?? null,
      headers: headersOf(init)
    }
    return new Response(body, { status })
  }
  return { fetchImpl, seen: () => seen }
}

describe('probeApiKey', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts a 200 models list and sends no prompt', async () => {
    const cap = capture(200)
    const result = await probeApiKey({
      provider: 'openai',
      key: secret,
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: cap.fetchImpl
    })
    expect(result).toEqual({ ok: true })
    const seen = cap.seen()
    expect(seen?.method).toBe('GET')
    expect(seen?.body).toBeNull()
    expect(seen?.url).toBe('https://api.openai.com/v1/models')
    expect(seen?.url).not.toContain(secret)
    expect(seen?.url).not.toContain('hi')
    expect(JSON.stringify(seen)).not.toContain('"messages"')
    expect(seen?.headers.authorization).toBe(`Bearer ${secret}`)
  })

  it('checks Anthropic with the models list and the key only in a header', async () => {
    const cap = capture(200)
    const anthropic = 'sk-ant-' + 'x'.repeat(24)
    const result = await probeApiKey({
      provider: 'anthropic',
      key: anthropic,
      baseUrl: '',
      fetchImpl: cap.fetchImpl
    })
    expect(result.ok).toBe(true)
    expect(cap.seen()?.url).toBe('https://api.anthropic.com/v1/models?limit=1')
    expect(cap.seen()?.url).not.toContain('/messages')
    expect(cap.seen()?.headers['x-api-key']).toBe(anthropic)
    expect(cap.seen()?.headers.authorization).toBeUndefined()
  })

  it('reports a rejected key without echoing the secret', async () => {
    const cap = capture(401, `invalid ${secret}`)
    const result = await probeApiKey({
      provider: 'groq',
      key: secret,
      baseUrl: 'https://api.groq.com/openai/v1',
      fetchImpl: cap.fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(secret)
    expect(result.error).toContain('[redacted]')
  })

  it('reports a timeout and does not log the key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }))
        })
      })
    const result = await probeApiKey({
      provider: 'openai',
      key: secret,
      baseUrl: 'https://api.openai.com/v1',
      timeoutMs: 20,
      fetchImpl
    })
    expect(result).toEqual({ ok: false, error: 'Timed out checking this key. Nothing was saved.' })
    const dumped = JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])
    expect(dumped).not.toContain(secret)
  })

  it('turns a network failure into a scrubbed sentence', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error(`connect ${secret}`)
    }
    const result = await probeApiKey({
      provider: 'mistral',
      key: secret,
      baseUrl: 'https://api.mistral.ai/v1',
      fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(secret)
  })

  it('names a missing models list and a rate limit without the secret', async () => {
    const missing = capture(404, secret)
    const notFound = await probeApiKey({
      provider: 'openai',
      key: secret,
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: missing.fetchImpl
    })
    expect(notFound.error).toBe('This provider has no models list at that address.')
    expect(notFound.error).not.toContain(secret)
    const limited = capture(429, '')
    const rate = await probeApiKey({
      provider: 'groq',
      key: secret,
      baseUrl: 'https://api.groq.com/openai/v1',
      fetchImpl: limited.fetchImpl
    })
    expect(rate.error).toBe('The provider is rate-limiting this key.')
  })

  it('refuses a custom endpoint with no URL, or with a password in the address', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const missing = await probeApiKey({ provider: 'custom', key: secret, baseUrl: '   ', fetchImpl })
    expect(missing.error).toBe('Custom provider requires a base URL in Advanced settings.')
    const password = await probeApiKey({
      provider: 'custom',
      key: secret,
      baseUrl: 'https://user:pw@example.test/v1',
      fetchImpl
    })
    expect(password.ok).toBe(false)
    expect(password.error).toMatch(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('accepts a Cloudflare key only when the empty chat POST is authenticated', async () => {
    const worker = 'https://metis-ai.example.workers.dev/v1'
    const good = 'operator-issued-proxy-secret'
    const bad = 'wrong-proxy-bearer-value'
    const bodies: string[] = []
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : ''
      urls.push(`${method} ${url}`)
      bodies.push(body)
      const authorization = new Headers(init?.headers).get('authorization') ?? ''
      if (method === 'GET' || url.endsWith('/models')) {
        return new Response(
          'Not found. This proxy serves POST /v1/chat/completions and GET /health.',
          { status: 404 }
        )
      }
      if (method === 'POST' && url.endsWith('/chat/completions')) {
        if (authorization === `Bearer ${good}`) {
          return new Response('Model is not allowed through this proxy.', { status: 400 })
        }
        return new Response(`Invalid proxy key. ${authorization}`, { status: 401 })
      }
      return new Response('unexpected', { status: 500 })
    }
    const ok = await probeApiKey({ provider: 'cloudflare', key: good, baseUrl: worker, fetchImpl })
    expect(ok).toEqual({ ok: true })
    const rejected = await probeApiKey({ provider: 'cloudflare', key: bad, baseUrl: worker, fetchImpl })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).not.toContain(bad)
    expect(rejected.error).not.toContain(good)
    const posted = bodies.join('\n')
    expect(posted).not.toContain('messages')
    expect(posted).not.toContain('hi')
    expect(posted).not.toContain(good)
    expect(posted).not.toContain(bad)
    expect(bodies).toContain('{}')
    expect(urls).toEqual([
      `POST ${worker}/chat/completions`,
      `POST ${worker}/chat/completions`
    ])
    expect(urls.join(' ')).not.toContain(good)
    expect(urls.join(' ')).not.toContain(bad)
  })

  it('does not treat a Cloudflare 404 as a working key', async () => {
    const secret = 'operator-issued-proxy-secret'
    const fetchImpl: typeof fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return new Response('Not found. This proxy serves POST /v1/chat/completions and GET /health.', {
          status: 404
        })
      }
      return new Response('{"data":[]}', { status: 200 })
    }
    const result = await probeApiKey({
      provider: 'cloudflare',
      key: secret,
      baseUrl: 'https://metis-ai.example.workers.dev/v1',
      fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('This Worker URL has no key check at that address.')
    expect(result.error).not.toContain(secret)
    expect(result.error).not.toMatch(/models list/)
  })

  it('does not treat a 400 as success for a provider other than Cloudflare', async () => {
    const cap = capture(400, 'Model is not allowed')
    const result = await probeApiKey({
      provider: 'openai',
      key: secret,
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: cap.fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(cap.seen()?.method).toBe('GET')
    expect(result.error).not.toContain(secret)
  })

  it('keeps 403 a rejection for every provider, including Cloudflare', async () => {
    const openai = capture(403, '')
    const openaiResult = await probeApiKey({
      provider: 'openai',
      key: secret,
      baseUrl: 'https://api.openai.com/v1',
      fetchImpl: openai.fetchImpl
    })
    expect(openaiResult.ok).toBe(false)
    const worker = 'https://metis-ai.example.workers.dev/v1'
    const fetchImpl: typeof fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'POST') return new Response('no', { status: 403 })
      return new Response('missing', { status: 404 })
    }
    const cloudflare = await probeApiKey({
      provider: 'cloudflare',
      key: 'operator-issued-proxy-secret',
      baseUrl: worker,
      fetchImpl
    })
    expect(cloudflare.ok).toBe(false)
    expect(cloudflare.error).not.toContain('operator-issued-proxy-secret')
  })

  it('refuses a missing Cloudflare URL before any request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const result = await probeApiKey({
      provider: 'cloudflare',
      key: 'operator-issued-proxy-secret',
      baseUrl: '',
      fetchImpl
    })
    expect(result).toEqual({
      ok: false,
      error: 'Cloudflare needs your Worker URL in Advanced settings first.'
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a non-https Cloudflare URL before any request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const result = await probeApiKey({
      provider: 'cloudflare',
      key: 'operator-issued-proxy-secret',
      baseUrl: 'http://metis-ai.example.workers.dev/v1',
      fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a non-https endpoint before any request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const result = await probeApiKey({
      provider: 'custom',
      key: secret,
      baseUrl: 'http://127.0.0.1:9/v1',
      fetchImpl
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not treat a public models list as a working OpenRouter or NVIDIA key', async () => {
    const openRouterGood = 'sk-or-v1-' + 'good'.repeat(8)
    const openRouterBad = 'sk-or-v1-' + 'bad'.repeat(8)
    const nvidiaGood = 'nvapi-' + 'good'.repeat(8)
    const nvidiaBad = 'nvapi-' + 'bad'.repeat(8)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const urls: string[] = []
    const bodies: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : ''
      urls.push(`${method} ${url}`)
      bodies.push(body)
      const authorization = new Headers(init?.headers).get('authorization') ?? ''
      if (method === 'GET' && url.endsWith('/models')) {
        return new Response('{"data":[{"id":"gone-model"},{"id":"live-model"}]}', { status: 200 })
      }
      if (method === 'GET' && url.endsWith('/key')) {
        if (authorization === `Bearer ${openRouterGood}`) {
          return new Response('{"label":"account-limit-marker"}', { status: 200 })
        }
        return new Response(`invalid ${authorization}`, { status: 401 })
      }
      if (method === 'POST' && url.endsWith('/chat/completions')) {
        if (body.includes('"model":"gone-model"')) return new Response('gone', { status: 404 })
        if (body.includes('"model":"live-model"')) {
          if (authorization === `Bearer ${nvidiaGood}`) {
            return new Response('empty messages', { status: 400 })
          }
          return new Response(`rejected ${authorization}`, { status: 403 })
        }
      }
      return new Response('unexpected', { status: 500 })
    }
    const openRouterBase = 'https://openrouter.ai/api/v1'
    const badOr = await probeApiKey({
      provider: 'openrouter',
      key: openRouterBad,
      baseUrl: openRouterBase,
      fetchImpl
    })
    expect(badOr.ok).toBe(false)
    expect(badOr.error).not.toContain(openRouterBad)
    expect(badOr.error).not.toContain('account-limit-marker')
    const goodOr = await probeApiKey({
      provider: 'openrouter',
      key: openRouterGood,
      baseUrl: openRouterBase,
      fetchImpl
    })
    expect(goodOr).toEqual({ ok: true })
    const orUrls = urls.filter((line) => line.includes('openrouter.ai'))
    expect(orUrls.length).toBeGreaterThan(0)
    expect(orUrls.every((line) => line.startsWith('GET ') && line.endsWith('/key'))).toBe(true)
    const nvidiaBase = 'https://integrate.api.nvidia.com/v1'
    const badNv = await probeApiKey({
      provider: 'nvidia',
      key: nvidiaBad,
      baseUrl: nvidiaBase,
      fetchImpl
    })
    expect(badNv.ok).toBe(false)
    expect(badNv.error).not.toContain(nvidiaBad)
    expect(badNv.error).not.toContain(nvidiaGood)
    const goodNv = await probeApiKey({
      provider: 'nvidia',
      key: nvidiaGood,
      baseUrl: nvidiaBase,
      fetchImpl
    })
    expect(goodNv).toEqual({ ok: true })
    expect(bodies.some((body) => body.includes('"messages":[]'))).toBe(true)
    const posted = bodies.join('\n')
    expect(posted).not.toContain('content')
    expect(posted).not.toContain('hi')
    expect(posted).not.toContain(openRouterGood)
    expect(posted).not.toContain(openRouterBad)
    expect(posted).not.toContain(nvidiaGood)
    expect(posted).not.toContain(nvidiaBad)
    const dumped = [
      urls.join(' '),
      posted,
      JSON.stringify(goodOr),
      JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])
    ].join('\n')
    expect(dumped).not.toContain('account-limit-marker')
    expect(dumped).not.toContain(openRouterGood)
    expect(dumped).not.toContain(openRouterBad)
    expect(dumped).not.toContain(nvidiaGood)
    expect(dumped).not.toContain(nvidiaBad)
  })

  it('rejects an NVIDIA key when no live model can be checked', async () => {
    const key = 'nvapi-' + 'gone'.repeat(6)
    const baseUrl = 'https://integrate.api.nvidia.com/v1'
    const empty = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/models')) return new Response('{"data":[]}', { status: 200 })
        return new Response('unexpected', { status: 500 })
      }
    })
    expect(empty.ok).toBe(false)
    expect(empty.error).toBeTruthy()
    expect(empty.error).not.toContain(key)
    const unreadable = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl,
      fetchImpl: async () => new Response('not-json', { status: 200 })
    })
    expect(unreadable.ok).toBe(false)
    expect(unreadable.error).not.toContain(key)
    const bodies: string[] = []
    const gone = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl,
      fetchImpl: async (input, init) => {
        const url = String(input)
        const body = typeof init?.body === 'string' ? init.body : ''
        bodies.push(body)
        if (url.endsWith('/models')) {
          return new Response('{"data":[{"id":"old-a"},{"id":"old-b"}]}', { status: 200 })
        }
        if (body.includes('"model":"old-a"')) return new Response('retired', { status: 410 })
        if (body.includes('"model":"old-b"')) return new Response('missing', { status: 404 })
        return new Response('unexpected', { status: 500 })
      }
    })
    expect(gone.ok).toBe(false)
    expect(gone.error).not.toContain(key)
    expect(bodies.join('\n')).not.toContain('content')
    expect(bodies.join('\n')).not.toContain(key)
  })

  it('does not accept an NVIDIA key when the model POST is not an acceptance', async () => {
    const key = 'nvapi-' + 'nope'.repeat(6)
    const result = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      fetchImpl: async (input, init) => {
        const url = String(input)
        const body = typeof init?.body === 'string' ? init.body : ''
        if (url.endsWith('/models')) return new Response('{"data":[{"id":"only-model"}]}', { status: 200 })
        if (body.includes('"model":"only-model"')) return new Response(`down ${key}`, { status: 500 })
        return new Response('later', { status: 200 })
      }
    })
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(key)
    expect(result.error).toContain('[redacted]')
  })

  it('does not post an NVIDIA model id that contains the key', async () => {
    const key = 'nvapi-' + 'echo'.repeat(6)
    const bodies: string[] = []
    const result = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      fetchImpl: async (input, init) => {
        const url = String(input)
        const body = typeof init?.body === 'string' ? init.body : ''
        bodies.push(body)
        if (url.endsWith('/models')) {
          return new Response(JSON.stringify({ data: [{ id: key }, { id: `x${key}` }] }), {
            status: 200
          })
        }
        return new Response('should-not-post', { status: 200 })
      }
    })
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(key)
    expect(bodies.join('\n')).not.toContain(key)
  })

  it('accepts an NVIDIA key when the empty-messages POST returns 200', async () => {
    const key = 'nvapi-' + 'live'.repeat(6)
    const bodies: string[] = []
    const result = await probeApiKey({
      provider: 'nvidia',
      key,
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      fetchImpl: async (input, init) => {
        const url = String(input)
        const body = typeof init?.body === 'string' ? init.body : ''
        bodies.push(body)
        if ((init?.method ?? 'GET') === 'GET' && url.endsWith('/models')) {
          return new Response('{"data":[{"id":"retired-model"},{"id":"served-model"}]}', { status: 200 })
        }
        if (body.includes('"model":"retired-model"')) return new Response('gone', { status: 410 })
        if (body.includes('"model":"served-model"')) return new Response('{}', { status: 200 })
        return new Response('unexpected', { status: 500 })
      }
    })
    expect(result).toEqual({ ok: true })
    expect(bodies.some((body) => body.includes('"messages":[]'))).toBe(true)
    expect(bodies.join('\n')).not.toContain(key)
    expect(bodies.join('\n')).not.toContain('content')
    expect(bodies.join('\n')).not.toContain('hi')
  })

  it('keeps a 400 on an xAI or Gemini models list a failure', async () => {
    const xaiKey = 'xai-' + 'x'.repeat(20)
    const xai = capture(400, 'bad request')
    const xaiResult = await probeApiKey({
      provider: 'grok',
      key: xaiKey,
      baseUrl: 'https://api.x.ai/v1',
      fetchImpl: xai.fetchImpl
    })
    expect(xaiResult.ok).toBe(false)
    expect(xai.seen()?.method).toBe('GET')
    expect(xai.seen()?.url).toBe('https://api.x.ai/v1/models')
    expect(xaiResult.error).not.toContain(xaiKey)
    const geminiKey = 'AIza' + 'x'.repeat(20)
    const gemini = capture(400, 'bad request')
    const geminiResult = await probeApiKey({
      provider: 'gemini',
      key: geminiKey,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      fetchImpl: gemini.fetchImpl
    })
    expect(geminiResult.ok).toBe(false)
    expect(gemini.seen()?.method).toBe('GET')
    expect(geminiResult.error).not.toContain(geminiKey)
  })

  it('keeps two probes from mixing their keys into each other', async () => {
    const other = 'gsk_' + 'y'.repeat(24)
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input))
      return new Response('{}', { status: 200 })
    }
    await Promise.all([
      probeApiKey({ provider: 'openai', key: secret, baseUrl: 'https://api.openai.com/v1', fetchImpl }),
      probeApiKey({ provider: 'groq', key: other, baseUrl: 'https://api.groq.com/openai/v1', fetchImpl })
    ])
    expect(urls.join(' ')).not.toContain(secret)
    expect(urls.join(' ')).not.toContain(other)
  })
})

describe('scrubKey', () => {
  it('removes the raw secret and its encoded form', () => {
    const key = 'sk-ant-' + 'x'.repeat(12)
    expect(scrubKey(`before ${key} after`, key)).toBe('before [redacted] after')
    expect(scrubKey(`url ${encodeURIComponent(key)}`, key)).not.toContain(key)
  })
})
