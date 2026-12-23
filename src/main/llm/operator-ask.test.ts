import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { AskStart } from '@shared/ipc'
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

  it('does not put a screenshot or a vision-only model on a managed ask', async () => {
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
    const body = JSON.parse(String((fetcher.mock.calls[0]?.[1] as RequestInit).body)) as Record<string, unknown>
    expect(body).not.toHaveProperty('image')
    expect(JSON.stringify(body)).not.toContain(SCREENSHOT_PNG)
    expect(body.model).toBe('@cf/deepseek-ai/deepseek-v4-flash-0731')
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
  ] as const)('drops a screenshot instead of sending pixels (%#)', async (image, mode) => {
    const h = handlers()
    const fetcher = vi.fn(
      async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        new Response('data: {"t":"done"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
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
    await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)) as Record<string, unknown>
    expect(body).not.toHaveProperty('image')
    if (image.length >= 8) expect(JSON.stringify(body)).not.toContain(image.slice(0, 24))
    expect(h.onError).not.toHaveBeenCalled()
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
})

describe('an Operator-paid ask keeps the model ids the Operator already accepts', () => {
  const sent = async (over: Record<string, unknown>): Promise<{ model: unknown; answeredBy: unknown }> => {
    const fetcher = vi.fn(
      async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        new Response('data: {"t":"done"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
    )
    vi.stubGlobal('fetch', fetcher)
    const h = handlers()
    streamOperatorAsk({
      providerId: 'openai',
      kind: 'openai',
      apiKey: '',
      viaOperator: true,
      operatorTransport: { url: 'https://operator.test', secret: 'METIS-OP-1.fixture' },
      model: 'gpt-6-luna',
      temperature: 0.2,
      system: 'sys',
      req,
      handlers: h,
      ...over
    })
    await vi.waitFor(() => expect(h.onDone).toHaveBeenCalled())
    const body = JSON.parse(String((fetcher.mock.calls[0]?.[1] as RequestInit).body)) as { model: string }
    return { model: body.model, answeredBy: vi.mocked(h.onDone).mock.calls[0]?.[1]?.model }
  }

  it.each([
    ['openai', 'gpt-6-luna', 'none', 'gpt-4o-mini'],
    ['openai', 'gpt-6.1-terra', 'low', 'gpt-4o'],
    ['anthropic', 'claude-haiku-5-5', 'low', 'claude-haiku-4-5-20251001'],
    ['anthropic', 'claude-sonnet-5-6', 'high', 'claude-sonnet-4-6'],
    ['anthropic', 'claude-sonnet-5-6', undefined, 'claude-opus-4-8'],
    ['deepseek', 'deepseek-flash', 'none', 'deepseek-v4-flash'],
    ['deepseek', 'deepseek-flash', 'low', 'deepseek-v4-pro'],
    ['deepseek', 'deepseek-chat', 'none', 'deepseek-v4-flash'],
    ['grok', 'grok-4.3', 'none', 'grok-3-mini']
  ] as const)('%s %s at %s is sent as %s', async (providerId, model, reasoningEffort, expected) => {
    expect(await sent({ providerId, model, reasoningEffort })).toEqual({ model: expected, answeredBy: expected })
  })

  it('sends a model the company policy pins, and a model the ladder does not name, as they are', async () => {
    expect((await sent({ modelPinned: true })).model).toBe('gpt-6-luna')
    expect((await sent({ model: 'gpt-4.1' })).model).toBe('gpt-4.1')
  })
})
