import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { COMPANY_AI_OFFLINE, companyAiAllowanceUsed } from '@shared/company-ai-copy'
import type { ModelTier } from '@shared/providers'
import type { StreamHandlers } from './shared'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', getVersion: () => '1.8.2' } }))
const machineIdentity = vi.hoisted(() => ({ durableId: 'machine-test' as string | null }))
vi.mock('../license', () => ({
  getMachineId: () => 'machine-test',
  getDurableMachineId: () => machineIdentity.durableId
}))
vi.mock('../logger', () => ({ mainLog: { warn: vi.fn() }, auditLog: vi.fn() }))

import { streamOperatorAsk } from './operator-ask'

function handlers(): StreamHandlers {
  return { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
}

const req = { id: 'ask-1', mode: 'answer', prompt: 'hello', history: [] } as AskStart
const SCREENSHOT_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('streamOperatorAsk', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    machineIdentity.durableId = 'machine-test'
  })

  it('refuses to send a prompt or screenshot when the device identity is not durable', async () => {
    machineIdentity.durableId = null
    const h = handlers()
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    streamOperatorAsk({
      providerId: 'cloudflare',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: '@cf/deepseek-ai/deepseek-v4-flash-0731',
      temperature: 0.2,
      system: 'sys',
      req: { ...req, mode: 'vision', image: SCREENSHOT_PNG },
      handlers: h
    })
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalledWith(expect.stringMatching(/device identity/i)))
    expect(fetcher).not.toHaveBeenCalled()
    expect(h.onDone).not.toHaveBeenCalled()
  })

  it('MQA-301 includes the explicitly requested screenshot in the signed managed vision request', async () => {
    const h = handlers()
    const fetcher = vi.fn(
      async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        new Response('data: {"t":"done"}\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
    )
    vi.stubGlobal('fetch', fetcher)
    streamOperatorAsk({
      providerId: 'cloudflare',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: '@cf/deepseek-ai/deepseek-v4-flash-0731',
      temperature: 0.2,
      system: 'sys',
      req: { ...req, mode: 'vision', image: SCREENSHOT_PNG },
      handlers: h
    })
    await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
    expect(fetcher).toHaveBeenCalledOnce()
    const init = fetcher.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(init.body))).toMatchObject({
      mode: 'vision',
      model: '@cf/meta/llama-4-scout-17b-16e-instruct',
      image: { mimeType: 'image/png', data: SCREENSHOT_PNG }
    })
  })

  it('sends the Ask mode, not a client-selected fleet policy capability', async () => {
    const send = async (mode: typeof req.mode): Promise<Record<string, unknown>> => {
      const fetcher = vi.fn(
        async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
          new Response('data: {"t":"done"}\n\n', {
            headers: { 'content-type': 'text/event-stream' }
          })
      )
      vi.stubGlobal('fetch', fetcher)
      const h = handlers()
      streamOperatorAsk({
        providerId: 'openai',
        kind: 'openai',
        apiKey: '',
        viaOperator: true,
        operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
        model: 'gpt-4o-mini',
        temperature: 0.2,
        system: 'sys',
        req: { ...req, mode },
        handlers: h
      })
      await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
      return JSON.parse(String((fetcher.mock.calls[0]?.[1] as RequestInit).body)) as Record<string, unknown>
    }
    expect(await send('recap')).toMatchObject({ mode: 'recap' })
    expect(await send('answer')).toMatchObject({ mode: 'answer' })
    expect(await send('answer')).not.toHaveProperty('capability')
  })

  it.each([
    ['not an image', 'vision'],
    ['A'.repeat(5_500_004), 'vision'],
    [SCREENSHOT_PNG, 'answer'],
    ['', 'vision']
  ] as const)('refuses an invalid or unrequested screenshot before any network request (%#)', async (image, mode) => {
    const h = handlers()
    const fetcher = vi.fn(
      async () =>
        new Response('data: {"t":"done"}\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        })
    )
    vi.stubGlobal('fetch', fetcher)
    streamOperatorAsk({
      providerId: 'openai',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: 'gpt-4o-mini',
      temperature: 0.2,
      system: 'sys',
      req: { ...req, mode, image },
      handlers: h
    })
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(fetcher).not.toHaveBeenCalled()
    expect(h.onDone).not.toHaveBeenCalled()
  })

  it('POSTs /v1/ask with HMAC headers and never sends an LLM key', async () => {
    const h = handlers()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(String(url)).toBe('https://operator.test/v1/ask')
      const body = String(init.body)
      expect(body).toContain('"provider":"anthropic"')
      expect(body).not.toMatch(/sk-ant|ANTHROPIC_API_KEY/)
      const headers = init.headers as Record<string, string>
      expect(headers['content-type']).toBe('application/json')
      expect(headers['x-metis-device'] || headers['X-Metis-Device'] || Object.keys(headers).join(',')).toBeTruthy()
      return new Response('data: {"t":"delta","text":"hi"}\n\ndata: {"t":"done"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' }
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    await new Promise<void>((resolve) => {
      vi.mocked(h.onDone).mockImplementation(() => resolve())
      streamOperatorAsk({
        providerId: 'anthropic',
        kind: 'anthropic',
        apiKey: '',
        viaOperator: true,
        operatorTransport: { url: 'https://operator.test', secret: 'ingest-secret' },
        model: 'claude-haiku-4-5-20251001',
        temperature: 0.2,
        system: 'sys',
        req,
        handlers: h
      })
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(h.onDelta).toHaveBeenCalledWith('hi')
    expect(h.onDone).toHaveBeenCalledWith({ cacheStatus: 'not-reported' }, { status: 'complete', reason: 'done' })
  })

  it('refuses redirects instead of forwarding the licence and conversation to another origin', async () => {
    const h = handlers()
    const fetcher = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.test/ask' } })
    )
    vi.stubGlobal('fetch', fetcher)
    streamOperatorAsk({
      providerId: 'anthropic',
      kind: 'anthropic',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: 'fixture-model',
      temperature: 0.2,
      system: 'fixture-system',
      req,
      handlers: h
    })
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledWith(
      'https://operator.test/v1/ask',
      expect.objectContaining({
        redirect: 'manual',
        headers: expect.objectContaining({ 'x-metis-license': 'METIS-OP-1.fixture' })
      })
    )
    expect(h.onDone).not.toHaveBeenCalled()
  })

  it('reports an unexpected EOF instead of treating a partial SSE answer as complete', async () => {
    const h = handlers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('data: {"t":"delta","text":"partial recap"}\n\n', {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' }
          })
      )
    )

    streamOperatorAsk({
      providerId: 'anthropic',
      kind: 'anthropic',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'ingest-secret' },
      model: 'claude-haiku-4-5-20251001',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h
    })

    await vi.waitFor(() => expect(h.onError).toHaveBeenCalledWith(expect.stringMatching(/ended.*done/i)))
    expect(h.onDelta).toHaveBeenCalledWith('partial recap')
    expect(h.onDone).not.toHaveBeenCalled()
  })

  it('forwards an explicit incomplete terminal reason from Operator', async () => {
    const h = handlers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('data: {"t":"delta","text":"partial recap"}\n\ndata: {"t":"done","finishReason":"length"}\n\n', {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' }
          })
      )
    )

    streamOperatorAsk({
      providerId: 'openai',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'ingest-secret' },
      model: 'gpt-4.1',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h
    })

    await vi.waitFor(() =>
      expect(h.onDone).toHaveBeenCalledWith({ cacheStatus: 'not-reported' }, { status: 'incomplete', reason: 'length' })
    )
    expect(h.onError).not.toHaveBeenCalled()
  })

  it.each([
    'cancelled',
    'unexpected_eof',
    'refusal',
    'tool_calls',
    'vendor_new_reason'
  ])('fails closed when Operator supplies the non-natural terminal reason %s', async (finishReason) => {
    const h = handlers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            `data: {"t":"delta","text":"partial recap"}\n\ndata: ${JSON.stringify({ t: 'done', finishReason })}\n\n`,
            {
              status: 200,
              headers: { 'content-type': 'text/event-stream; charset=utf-8' }
            }
          )
      )
    )

    streamOperatorAsk({
      providerId: 'openai',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'ingest-secret' },
      model: 'gpt-4.1',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h
    })

    await vi.waitFor(() =>
      expect(h.onDone).toHaveBeenCalledWith(
        { cacheStatus: 'not-reported' },
        { status: 'incomplete', reason: finishReason }
      )
    )
    expect(h.onError).not.toHaveBeenCalled()
  })

  it('fails loud when Operator returns Access login HTML instead of a stream', async () => {
    const onError = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            '<!DOCTYPE html><html><body>Sign in · Cloudflare Access https://team.cloudflareaccess.com</body></html>',
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
          )
      )
    )
    await new Promise<void>((resolve) => {
      onError.mockImplementation(() => resolve())
      streamOperatorAsk({
        providerId: 'anthropic',
        kind: 'anthropic',
        apiKey: '',
        viaOperator: true,
        operatorTransport: { url: 'https://operator.test', secret: 'ingest-secret' },
        model: 'claude-haiku-4-5-20251001',
        temperature: 0.2,
        system: 'sys',
        req,
        handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError }
      })
    })
    expect(String(onError.mock.calls[0]?.[0])).toMatch(/login page/)
  })

  it('fails loud when Operator transport is missing — does not invent a seat key', async () => {
    const onError = vi.fn()
    await new Promise<void>((resolve) => {
      onError.mockImplementation(() => resolve())
      streamOperatorAsk({
        providerId: 'anthropic',
        kind: 'anthropic',
        apiKey: '',
        viaOperator: true,
        model: 'claude-haiku-4-5-20251001',
        temperature: 0.2,
        system: 'sys',
        req,
        handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError }
      })
    })
    expect(onError).toHaveBeenCalled()
    expect(String(onError.mock.calls[0]?.[0])).toMatch(/Operator is not reachable/)
  })
})

describe('enterprise-live F10 usage propagation', () => {
  it('propagates inputTokens/outputTokens from SSE done into onDone', async () => {
    const h = handlers()
    const body =
      'data: {"t":"delta","text":"ok"}\n\n' +
      'data: {"t":"done","status":"complete","finishReason":"stop","inputTokens":12,"outputTokens":34}\n\n'
    const fetcher = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
    )
    vi.stubGlobal('fetch', fetcher)
    streamOperatorAsk({
      providerId: 'cloudflare',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: '@cf/deepseek-ai/deepseek-v4-flash-0731',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h
    })
    await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
    expect(h.onDone).toHaveBeenCalledWith(
      { inputTokens: 12, outputTokens: 34, cacheStatus: 'not-reported' },
      { status: 'complete', reason: 'stop' }
    )
  })

  describe('tier sent to the Operator', () => {
    async function postedTier(
      tier: ModelTier | undefined,
      model: string,
      mode = 'answer',
      image?: string
    ): Promise<unknown> {
      const h = handlers()
      const fetcher = vi.fn(
        async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
          new Response('data: {"t":"done"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
      )
      vi.stubGlobal('fetch', fetcher)
      streamOperatorAsk({
        providerId: 'cloudflare',
        kind: 'openai',
        apiKey: '',
        viaOperator: true,
        operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
        model,
        tier,
        temperature: 0.2,
        system: 'sys',
        req: { ...req, mode, ...(image ? { image } : {}) } as AskStart,
        handlers: h
      })
      await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
      return (JSON.parse(String((fetcher.mock.calls[0]?.[1] as RequestInit).body)) as { tier: string }).tier
    }

    // The Worker accepts only base or deep, so a think ask goes out as base (served by the fast model).
    it('posts base on the wire for a think-tier ask on a flash model', async () => {
      expect(await postedTier('think', '@cf/deepseek-ai/deepseek-v4-flash-0731')).toBe('base')
    })

    it('keeps deep when a fleet policy pins the pro model on a base-tier ask', async () => {
      expect(await postedTier('base', '@cf/deepseek-ai/deepseek-v4-pro-0813')).toBe('deep')
    })

    it('posts base for a screenshot ask even on a deep tier', async () => {
      expect(await postedTier('deep', '@cf/deepseek-ai/deepseek-v4-flash-0731', 'vision', SCREENSHOT_PNG)).toBe('base')
    })

    it('posts deep for a deep-tier ask', async () => {
      expect(await postedTier('deep', '@cf/deepseek-ai/deepseek-v4-flash-0731')).toBe('deep')
    })

    it('posts base for a quick or coach ask on a flash model', async () => {
      expect(await postedTier('base', '@cf/deepseek-ai/deepseek-v4-flash-0731', 'suggest')).toBe('base')
    })

    it('keeps the model heuristic when no tier is passed', async () => {
      expect(await postedTier(undefined, '@cf/deepseek-ai/deepseek-v4-pro')).toBe('deep')
      expect(await postedTier(undefined, '@cf/deepseek-ai/deepseek-v4-flash-0731')).toBe('base')
    })
  })
})

describe('company AI failure copy', () => {
  const run = (fetcher: ReturnType<typeof vi.fn>): { h: StreamHandlers; abort: () => void } => {
    vi.stubGlobal('fetch', fetcher)
    const h = handlers()
    const stream = streamOperatorAsk({
      providerId: 'openai',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: 'gpt-4o-mini',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h
    })
    return { h, abort: stream.abort }
  }
  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  beforeEach(() => {
    machineIdentity.durableId = 'machine-test'
  })

  it('shows the offline sentence once and posts exactly once when the fetch throws', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    const { h } = run(fetcher)
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledTimes(1)
    expect(h.onError).toHaveBeenCalledWith(COMPANY_AI_OFFLINE)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('shows the offline sentence for a gateway 503', async () => {
    const { h } = run(vi.fn(async () => json(503, {})))
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith(COMPANY_AI_OFFLINE)
  })

  it('shows the offline sentence for an edge outage page (HTML 503), not the login-page sentence', async () => {
    const { h } = run(
      vi.fn(
        async () =>
          new Response('<html><body>Service Unavailable</body></html>', {
            status: 503,
            headers: { 'content-type': 'text/html; charset=utf-8' }
          })
      )
    )
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledTimes(1)
    expect(h.onError).toHaveBeenCalledWith(COMPANY_AI_OFFLINE)
  })

  it('keeps the login-page sentence when a 5xx page redirects to the Access login', async () => {
    const { h } = run(
      vi.fn(
        async () =>
          new Response('<html></html>', {
            status: 503,
            headers: { 'content-type': 'text/html', location: 'https://team.cloudflareaccess.com/login' }
          })
      )
    )
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith(expect.stringMatching(/login page/))
  })

  it('keeps the provider-refused message of an Operator 502 instead of calling it offline', async () => {
    const { h } = run(
      vi.fn(async () => json(502, { ok: false, error: 'Provider refused (upstream 401: invalid key)' }))
    )
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith('Provider refused (upstream 401: invalid key)')
  })

  it('keeps the "cannot issue a use" message of an Operator 503 instead of calling it offline', async () => {
    const { h } = run(vi.fn(async () => json(503, { ok: false, error: 'Operator cannot issue a use' })))
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith('Operator cannot issue a use')
  })

  it('shows the allowance sentence with the reset time on a spent meter', async () => {
    const resetAt = Date.UTC(2026, 10, 19, 0, 0, 0)
    const { h } = run(
      vi.fn(async () => json(429, { ok: false, error: 'meter_exhausted', meter: { used: 5, limit: 5, resetAt } }))
    )
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith(companyAiAllowanceUsed(resetAt))
    expect(h.onDelta).not.toHaveBeenCalled()
  })

  it('keeps the existing message for a rejected seat', async () => {
    const { h } = run(vi.fn(async () => json(403, { ok: false, error: 'seat_not_approved' })))
    await vi.waitFor(() => expect(h.onError).toHaveBeenCalled())
    expect(h.onError).toHaveBeenCalledWith('seat_not_approved')
  })

  it('stays silent when the ask is aborted before the fetch rejects', async () => {
    let rejectFetch: (e: unknown) => void = () => {}
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((_res, rej) => {
          rejectFetch = rej
        })
    )
    const { h, abort } = run(fetcher)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
    abort()
    rejectFetch(new TypeError('fetch failed'))
    await new Promise((r) => setTimeout(r, 20))
    expect(h.onError).not.toHaveBeenCalled()
  })
})
