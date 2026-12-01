import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROVIDERS } from '../../src/shared/providers'
import worker, {
  DEVICE_TOKEN_MAX_TTL_SECONDS,
  PROXY_ALLOWED_MODELS,
  PROXY_MAX_OUTPUT_TOKENS,
  ProxyRateLimiter,
  type RateLimiterNamespace,
  resetProxyRateLimits,
  setProxyRateLimitCache,
  PROXY_RL_AUTH_MAX,
  PROXY_RL_FLEET_MAX,
  PROXY_RL_MEMORY_CAP,
  PROXY_RL_UNAUTH_MAX,
  PROXY_RL_WINDOW_MS,
  PROXY_MAX_BODY_BYTES,
  consumeProxyRateBucketForTests,
  proxyRateLimitBucketCount,
  type Env,
  type ProxyRateCache
} from './index'

/**
 * index.test.ts — the Worker's auth boundary and its forwarding contract, proven without a deploy.
 *
 * This shim has exactly two jobs that can hurt someone if they are wrong, and both are checkable in
 * process: it must not become an open relay on the operator's Cloudflare balance, and it must not let
 * the account token back out — not in a response body, not in a header, not by relaying an upstream
 * error that quotes the request. Everything here is one of those two, plus the streaming passthrough
 * that Métis's token-by-token rendering depends on.
 *
 * `fetch` is stubbed rather than mocked at module scope so each case can assert on the exact upstream
 * call that was made (url, headers, body) — a proxy's whole behaviour IS that call.
 *
 * Not covered here, and not claimed: anything that needs the real runtime. Wrangler secret binding,
 * `wrangler deploy`, the live Cloudflare endpoint, and AI Gateway's logging/rate-limit behaviour are
 * verified by deploying, per cloudflare-proxy/README.md. Node's `crypto.subtle` and `ReadableStream`
 * stand in for the Workers implementations here; they are the same web-standard surface this file
 * deliberately restricts itself to, which is why secretsMatch() hashes instead of calling the
 * Workers-only `crypto.subtle.timingSafeEqual`.
 */

const PROXY_KEY = 'metis-proxy-key-for-tests'
const ACCOUNT_TOKEN = 'account-token-for-tests'
const ACCOUNT_ID = 'account-id-for-tests'

const UPSTREAM_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/v1/chat/completions`

/** In-memory stand-in for the Durable Object namespace: one real ProxyRateLimiter per id, shared by every
 *  "isolate" that is handed the same namespace object. */
function fakeLimiterNamespace(): RateLimiterNamespace {
  const instances = new Map<string, ProxyRateLimiter>()
  return {
    idFromName: (name) => name,
    get(id) {
      const key = String(id)
      let inst = instances.get(key)
      if (!inst) {
        const store = new Map<string, unknown>()
        inst = new ProxyRateLimiter({
          storage: { get: async (k) => store.get(k), put: async (k, v) => void store.set(k, v) }
        })
        instances.set(key, inst)
      }
      const target = inst
      return { fetch: (req) => target.fetch(req) }
    }
  }
}

function env(overrides: Partial<Env> = {}): Env {
  return {
    CLOUDFLARE_API_TOKEN: ACCOUNT_TOKEN,
    CF_ACCOUNT_ID: ACCOUNT_ID,
    METIS_PROXY_KEY: PROXY_KEY,
    RATE_LIMITER: fakeLimiterNamespace(),
    ...overrides
  }
}

const BODY = JSON.stringify({
  model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  messages: [{ role: 'user', content: 'hello' }],
  max_tokens: 4096,
  stream: true
})

function chatRequest(key: string | null = PROXY_KEY, body = BODY): Request {
  return new Request('https://proxy.example.workers.dev/v1/chat/completions', {
    method: 'POST',
    headers:
      key === null
        ? { 'content-type': 'application/json' }
        : { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body
  })
}

/** Stub global fetch with a canned upstream reply; returns the recorded calls. */
function stubUpstream(reply: Response | (() => Response)): Array<[string, RequestInit]> {
  const calls: Array<[string, RequestInit]> = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      calls.push([url, init])
      return Promise.resolve(typeof reply === 'function' ? reply() : reply)
    })
  )
  return calls
}

/** A stream the test drives by hand, so "did it buffer?" is observable rather than assumed. */
function controllableStream(): {
  stream: ReadableStream<Uint8Array>
  push: (chunk: string) => void
  close: () => void
} {
  const encoder = new TextEncoder()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    }
  })
  return {
    stream,
    push: (chunk) => controller.enqueue(encoder.encode(chunk)),
    close: () => controller.close()
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetProxyRateLimits()
  setProxyRateLimitCache(null)
})

function memoryRateCache(): ProxyRateCache {
  const map = new Map<string, Response>()
  return {
    async match(request) {
      return map.get(new URL(request.url).pathname)
    },
    async put(request, response) {
      map.set(new URL(request.url).pathname, response)
    }
  }
}

describe('caller authentication', () => {
  it('rejects a request with no Authorization header and never calls Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    const res = await worker.fetch(chatRequest(null), env())

    expect(res.status).toBe(401)
    expect(calls).toHaveLength(0)
    await expect(res.json()).resolves.toMatchObject({ error: { message: 'Invalid proxy key.' } })
  })

  it('rejects a wrong key, and a right key with trailing junk', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    for (const key of ['not-the-key', `${PROXY_KEY}x`, PROXY_KEY.slice(0, -1), '']) {
      const res = await worker.fetch(chatRequest(key), env())
      expect(res.status, `key: ${JSON.stringify(key)}`).toBe(401)
    }
    expect(calls).toHaveLength(0)
  })

  it('accepts the exact key and forwards the call', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    const res = await worker.fetch(chatRequest(), env())

    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
  })

  it('refuses to serve — and cannot be unlocked by an empty key — when the secrets are unset', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    for (const broken of [{ METIS_PROXY_KEY: '' }, { CLOUDFLARE_API_TOKEN: '' }, { CF_ACCOUNT_ID: '' }] satisfies Array<
      Partial<Env>
    >) {
      const res = await worker.fetch(chatRequest(''), env(broken))
      expect(res.status, JSON.stringify(broken)).toBe(503)
    }
    expect(calls).toHaveLength(0)
  })
})

describe('multi-key auth (METIS_PROXY_KEYS)', () => {
  const KEYS_JSON = JSON.stringify(['tony:key-for-tony', 'dana:key-for-dana', 'bare-key-no-label'])

  it('single-key mode is unchanged when METIS_PROXY_KEYS is not set', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    const res = await worker.fetch(chatRequest(PROXY_KEY), env())

    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
  })

  it('accepts every key listed in METIS_PROXY_KEYS, label form and bare form alike', async () => {
    for (const key of ['key-for-tony', 'key-for-dana', 'bare-key-no-label']) {
      const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

      const res = await worker.fetch(chatRequest(key), env({ METIS_PROXY_KEY: undefined, METIS_PROXY_KEYS: KEYS_JSON }))

      expect(res.status, `key: ${key}`).toBe(200)
      expect(calls, `key: ${key}`).toHaveLength(1)
    }
  })

  it('rejects a key that is not in METIS_PROXY_KEYS, and never calls Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    const res = await worker.fetch(
      chatRequest('key-for-someone-else'),
      env({ METIS_PROXY_KEY: undefined, METIS_PROXY_KEYS: KEYS_JSON })
    )

    expect(res.status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('accepts either secret when both METIS_PROXY_KEY and METIS_PROXY_KEYS are configured', async () => {
    for (const key of [PROXY_KEY, 'key-for-dana']) {
      const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

      const res = await worker.fetch(chatRequest(key), env({ METIS_PROXY_KEYS: KEYS_JSON }))

      expect(res.status, `key: ${key}`).toBe(200)
      expect(calls, `key: ${key}`).toHaveLength(1)
    }
  })

  it('fails CLOSED on malformed METIS_PROXY_KEYS — a correct METIS_PROXY_KEY is still refused, not silently accepted', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    const res = await worker.fetch(chatRequest(PROXY_KEY), env({ METIS_PROXY_KEYS: '{ not valid json' }))

    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(res.status).toBeLessThan(600)
    await expect(res.json()).resolves.toMatchObject({ error: { type: 'metis_proxy_config_error' } })
    expect(calls).toHaveLength(0)
  })

  it('fails CLOSED on a METIS_PROXY_KEYS that is valid JSON but not an array of strings', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    for (const bad of ['"just-a-string"', '{"a":"b"}', '[1,2,3]', '[""]', 'null']) {
      const res = await worker.fetch(chatRequest(PROXY_KEY), env({ METIS_PROXY_KEYS: bad }))
      expect(res.status, `payload: ${bad}`).toBeGreaterThanOrEqual(500)
    }
    expect(calls).toHaveLength(0)
  })
})

describe('forwarding to the Cloudflare AI REST API', () => {
  it('injects the account token server-side and never passes the caller key upstream', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    await worker.fetch(chatRequest(), env())

    const [url, init] = calls[0]
    expect(url).toBe(UPSTREAM_URL)
    expect(init.method).toBe('POST')

    const sent = new Headers(init.headers)
    expect(sent.get('authorization')).toBe(`Bearer ${ACCOUNT_TOKEN}`)
    expect(sent.get('content-type')).toBe('application/json')
    // The proxy key is Métis's credential for THIS Worker and has no meaning at Cloudflare; sending it
    // on would put a second live secret into someone else's logs for no reason.
    expect(JSON.stringify([...sent])).not.toContain(PROXY_KEY)
  })

  it('forwards the request body byte for byte', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    await worker.fetch(chatRequest(PROXY_KEY, BODY), env())

    expect(calls[0][1].body).toBe(BODY)
  })

  it('pins an AI Gateway only when the operator set one', async () => {
    const withGateway = stubUpstream(new Response('{}', { status: 200 }))
    await worker.fetch(chatRequest(), env({ CF_AI_GATEWAY_ID: 'metis-gateway' }))
    expect(new Headers(withGateway[0][1].headers).get('cf-aig-gateway-id')).toBe('metis-gateway')

    vi.unstubAllGlobals()
    const withoutGateway = stubUpstream(new Response('{}', { status: 200 }))
    await worker.fetch(chatRequest(), env())
    expect(new Headers(withoutGateway[0][1].headers).get('cf-aig-gateway-id')).toBeNull()
  })

  it('rebuilds the response headers instead of forwarding whatever Cloudflare attached', async () => {
    stubUpstream(
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': '__cf_bm=bot-management-cookie',
          'cf-ray': '8a1b2c3d4e5f6789-CDG',
          'cf-aig-cache-status': 'MISS'
        }
      })
    )

    const res = await worker.fetch(chatRequest(), env())

    // The other half of the leak boundary the test above proves in the request direction: the request
    // headers are built fresh so the caller's key never travels up, and these are built fresh so the
    // operator's edge metadata never travels down. Shortening the return to
    // `new Response(upstream.body, upstream)` — the idiomatic-looking one-liner — passes every other
    // case in this file while shipping the operator's ray ids, gateway cache status and Cloudflare's
    // bot cookie to every Métis install.
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('cf-ray')).toBeNull()
    expect(res.headers.get('cf-aig-cache-status')).toBeNull()
    // Only the two this file writes itself survive.
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains')
  })
})

describe('request body cap', () => {
  it('rejects an oversized body with 413 and never calls Cloudflare', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const big = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(PROXY_MAX_BODY_BYTES + 1) }] })

    const res = await worker.fetch(chatRequest(PROXY_KEY, big), env())

    expect(res.status).toBe(413)
    expect(calls).toHaveLength(0)
  })

  it('still forwards a body at the limit', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const prefix = '{"model":"@cf/meta/llama-3.3-70b-instruct-fp8-fast","max_tokens":10,"pad":"'
    const suffix = '"}'
    const atLimit = prefix + 'x'.repeat(PROXY_MAX_BODY_BYTES - prefix.length - suffix.length) + suffix
    expect(atLimit.length).toBe(PROXY_MAX_BODY_BYTES)

    const res = await worker.fetch(chatRequest(PROXY_KEY, atLimit), env())

    expect(res.status).toBe(200)
    expect(calls[0][1].body).toBe(atLimit)
  })
})

describe('streaming', () => {
  it('passes SSE frames through as they arrive instead of buffering the completion', async () => {
    const upstream = controllableStream()
    stubUpstream(
      new Response(upstream.stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
    )

    const res = await worker.fetch(chatRequest(), env())
    expect(res.headers.get('content-type')).toBe('text/event-stream')

    // The proof: the first frame is readable off the response while the upstream stream is still
    // open. A buffering proxy could not answer here — it would still be awaiting close().
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    upstream.push('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n')
    const first = await reader.read()
    expect(decoder.decode(first.value)).toContain('"Hel"')

    upstream.push('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n')
    const second = await reader.read()
    expect(decoder.decode(second.value)).toContain('"lo"')

    upstream.push('data: [DONE]\n\n')
    upstream.close()
    const third = await reader.read()
    expect(decoder.decode(third.value)).toContain('[DONE]')
    await expect(reader.read()).resolves.toMatchObject({ done: true })
  })
})

describe('upstream failures', () => {
  const leakedBody = JSON.stringify({
    errors: [{ message: `request rejected: authorization: Bearer ${ACCOUNT_TOKEN}` }]
  })

  it('never relays an upstream error body, and answers 502 when Cloudflare rejects the account token', async () => {
    stubUpstream(new Response(leakedBody, { status: 403 }))

    const res = await worker.fetch(chatRequest(), env())
    const text = await res.text()

    // 502, not 401: the caller's key was fine, so telling Métis "unauthorized" would send it off to
    // re-prompt the user for a credential that is not the problem.
    expect(res.status).toBe(502)
    expect(text).not.toContain(ACCOUNT_TOKEN)
    expect(text).toContain('CLOUDFLARE_API_TOKEN')
    // ...and it must be MARKED as an operator fault. A bare 502 matches Métis's transient-retry
    // pattern, so without the marker this sentence is discarded and the user is told to check their
    // network while the real cause is a secret in this Worker.
    expect(text).toContain('[metis-proxy-config]')
    expect(JSON.parse(text).error.type).toBe('metis_proxy_config_error')
  })

  it('does NOT mark an ordinary upstream outage as an operator fault', () => {
    // The negative that keeps the marker meaningful: a 5xx blip should stay transient and keep
    // retrying. Marking it would turn a 30-second Cloudflare outage into "your operator broke this".
    return (async () => {
      stubUpstream(new Response(leakedBody, { status: 503 }))
      const res = await worker.fetch(chatRequest(), env())
      const text = await res.text()
      expect(res.status).toBe(502)
      expect(text).not.toContain('[metis-proxy-config]')
      expect(JSON.parse(text).error.type).toBe('metis_proxy_error')
    })()
  })

  it('preserves 429 so the client can back off, without echoing the body', async () => {
    stubUpstream(new Response(leakedBody, { status: 429 }))

    const res = await worker.fetch(chatRequest(), env())
    const text = await res.text()

    expect(res.status).toBe(429)
    expect(text).not.toContain(ACCOUNT_TOKEN)
  })

  it('preserves an actionable 4xx and collapses 5xx to 502, both re-stated not relayed', async () => {
    stubUpstream(new Response(leakedBody, { status: 404 }))
    const notFound = await worker.fetch(chatRequest(), env())
    expect(notFound.status).toBe(404)
    expect(await notFound.text()).not.toContain(ACCOUNT_TOKEN)

    vi.unstubAllGlobals()
    stubUpstream(new Response(leakedBody, { status: 503 }))
    const unavailable = await worker.fetch(chatRequest(), env())
    expect(unavailable.status).toBe(502)
    expect(await unavailable.text()).not.toContain(ACCOUNT_TOKEN)
  })

  it('answers 502 without detail when the upstream fetch throws', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error(`connect ECONNREFUSED while sending Bearer ${ACCOUNT_TOKEN}`)))
    )

    const res = await worker.fetch(chatRequest(), env())
    const text = await res.text()

    expect(res.status).toBe(502)
    expect(text).not.toContain(ACCOUNT_TOKEN)
  })
})

describe('routing', () => {
  it('serves GET /health without a key and without disclosing any secret', async () => {
    const res = await worker.fetch(new Request('https://proxy.example.workers.dev/health'), env())
    const text = await res.text()

    expect(res.status).toBe(200)
    expect(JSON.parse(text)).toMatchObject({ ok: true, configured: true })
    expect(text).not.toContain(ACCOUNT_TOKEN)
    expect(text).not.toContain(ACCOUNT_ID)
    expect(text).not.toContain(PROXY_KEY)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains')
  })

  it('reports configured:false while secrets are still missing', async () => {
    const res = await worker.fetch(
      new Request('https://proxy.example.workers.dev/health'),
      env({ CLOUDFLARE_API_TOKEN: '' })
    )
    await expect(res.json()).resolves.toMatchObject({ ok: true, configured: false })
  })

  it('reports configured:true from METIS_PROXY_KEYS alone, with METIS_PROXY_KEY unset', async () => {
    const res = await worker.fetch(
      new Request('https://proxy.example.workers.dev/health'),
      env({ METIS_PROXY_KEY: undefined, METIS_PROXY_KEYS: JSON.stringify(['a-key']) })
    )
    await expect(res.json()).resolves.toMatchObject({ ok: true, configured: true })
  })

  it('reports configured:false, not true, when METIS_PROXY_KEYS is set but malformed — and discloses no key material or count', async () => {
    const res = await worker.fetch(
      new Request('https://proxy.example.workers.dev/health'),
      env({ METIS_PROXY_KEYS: '{ not valid json' })
    )
    const text = await res.text()

    expect(JSON.parse(text)).toMatchObject({ ok: true, configured: false })
    expect(JSON.parse(text)).not.toHaveProperty('keys')
    expect(JSON.parse(text)).not.toHaveProperty('keyCount')
    expect(text).not.toContain(PROXY_KEY)
  })

  it('rate-limits an authenticated burst before spending the account token', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    let limited = 0
    for (let i = 0; i < PROXY_RL_AUTH_MAX + 5; i++) {
      const res = await worker.fetch(chatRequest(), env())
      if (res.status === 429) {
        limited += 1
        const text = await res.text()
        expect(text).not.toContain(ACCOUNT_TOKEN)
        expect(text).not.toContain(PROXY_KEY)
        expect(JSON.parse(text).error.message).toMatch(/Rate limited/)
      } else {
        expect(res.status).toBe(200)
      }
    }
    expect(limited).toBeGreaterThanOrEqual(5)
    expect(calls.length).toBe(PROXY_RL_AUTH_MAX)
  })

  it('rate-limits unauthenticated guesses without calling Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    let limited = 0
    for (let i = 0; i < PROXY_RL_UNAUTH_MAX + 5; i++) {
      const res = await worker.fetch(chatRequest('wrong-key'), env())
      if (res.status === 429) limited += 1
      else expect(res.status).toBe(401)
    }
    expect(limited).toBeGreaterThanOrEqual(5)
    expect(calls).toHaveLength(0)
  })

  it('404s an unknown path and 405s the wrong method, never reaching Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))

    const unknown = await worker.fetch(new Request('https://proxy.example.workers.dev/v1/models'), env())
    expect(unknown.status).toBe(404)

    const getChat = await worker.fetch(new Request('https://proxy.example.workers.dev/v1/chat/completions'), env())
    expect(getChat.status).toBe(405)

    const postHealth = await worker.fetch(
      new Request('https://proxy.example.workers.dev/health', { method: 'POST' }),
      env()
    )
    expect(postHealth.status).toBe(405)

    expect(calls).toHaveLength(0)
  })

  it('shares the authenticated window across isolates via the Cache API', async () => {
    const shared = memoryRateCache()
    setProxyRateLimitCache(shared)
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))

    for (let i = 0; i < PROXY_RL_AUTH_MAX; i++) {
      const res = await worker.fetch(chatRequest(), env())
      expect(res.status).toBe(200)
    }
    resetProxyRateLimits()
    setProxyRateLimitCache(shared)

    const limited = await worker.fetch(chatRequest(), env())
    expect(limited.status).toBe(429)
    expect(calls.length).toBe(PROXY_RL_AUTH_MAX)
  })
})

describe('model allowlist and output ceiling (SEC-T M2b)', () => {
  const bodyWith = (extra: Record<string, unknown>) =>
    JSON.stringify({ model: PROXY_ALLOWED_MODELS[0], messages: [{ role: 'user', content: 'hi' }], ...extra })

  it("allowlist equals the app's Cloudflare provider config", () => {
    const cf = PROVIDERS.cloudflare
    expect([...PROXY_ALLOWED_MODELS].sort()).toEqual([...cf.models].sort())
    for (const m of [cf.defaultModel, cf.fastModel, cf.thinkModel, cf.deepModel]) {
      if (m) expect(PROXY_ALLOWED_MODELS).toContain(m)
    }
  })

  it('refuses a model outside the allowlist without calling Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    for (const model of ['@cf/some/expensive-model', 'openai/gpt-5.5', '', 42, null]) {
      const res = await worker.fetch(chatRequest(PROXY_KEY, JSON.stringify({ model, max_tokens: 10 })), env())
      expect(res.status, `model: ${JSON.stringify(model)}`).toBe(400)
    }
    const noModel = await worker.fetch(chatRequest(PROXY_KEY, JSON.stringify({ max_tokens: 10 })), env())
    expect(noModel.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('refuses non-JSON and non-object bodies', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    for (const raw of ['not json', '[]', 'null']) {
      expect((await worker.fetch(chatRequest(PROXY_KEY, raw), env())).status).toBe(400)
    }
    expect(calls).toHaveLength(0)
  })

  it('refuses max_tokens / max_completion_tokens above the ceiling or malformed', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    const bad: Array<Record<string, unknown>> = [
      { max_tokens: PROXY_MAX_OUTPUT_TOKENS + 1 },
      { max_tokens: 0 },
      { max_tokens: -5 },
      { max_tokens: 1.5 },
      { max_tokens: '100' },
      { max_completion_tokens: 1_000_000 }
    ]
    for (const extra of bad) {
      const res = await worker.fetch(chatRequest(PROXY_KEY, bodyWith(extra)), env())
      expect(res.status, JSON.stringify(extra)).toBe(400)
    }
    expect(calls).toHaveLength(0)
  })

  it('forwards an in-range request unchanged, including at the ceiling', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const atCeiling = bodyWith({ max_tokens: PROXY_MAX_OUTPUT_TOKENS })
    expect((await worker.fetch(chatRequest(PROXY_KEY, atCeiling), env())).status).toBe(200)
    expect(calls[0][1].body).toBe(atCeiling)
  })

  it('injects the ceiling when the caller set no output limit', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    expect((await worker.fetch(chatRequest(PROXY_KEY, bodyWith({})), env())).status).toBe(200)
    expect(JSON.parse(String(calls[0][1].body)).max_tokens).toBe(PROXY_MAX_OUTPUT_TOKENS)
  })
})

describe('global rate limiter (SEC-T M2c)', () => {
  it('counts across isolates sharing the Durable Object, even with empty local state', async () => {
    const ns = fakeLimiterNamespace()
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    for (let i = 0; i < PROXY_RL_AUTH_MAX; i++) {
      expect((await worker.fetch(chatRequest(), env({ RATE_LIMITER: ns }))).status).toBe(200)
    }
    resetProxyRateLimits() // a fresh isolate: no memory, no cache
    const limited = await worker.fetch(chatRequest(), env({ RATE_LIMITER: ns }))
    expect(limited.status).toBe(429)
    expect(calls).toHaveLength(PROXY_RL_AUTH_MAX)
  })

  it('gives each caller address its own window on the shared embedded key, so one caller cannot exhaust the fleet', async () => {
    const ns = fakeLimiterNamespace()
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const from = (ip: string): Request => {
      const req = chatRequest()
      const headers = new Headers(req.headers)
      headers.set('cf-connecting-ip', ip)
      return new Request(req.url, { method: 'POST', headers, body: BODY })
    }
    for (let i = 0; i < PROXY_RL_AUTH_MAX; i++) {
      expect((await worker.fetch(from('198.51.100.7'), env({ RATE_LIMITER: ns }))).status).toBe(200)
    }
    resetProxyRateLimits()
    expect((await worker.fetch(from('198.51.100.7'), env({ RATE_LIMITER: ns }))).status).toBe(429)
    resetProxyRateLimits()
    expect((await worker.fetch(from('203.0.113.9'), env({ RATE_LIMITER: ns }))).status).toBe(200)
    expect(calls).toHaveLength(PROXY_RL_AUTH_MAX + 1)
  })

  it('caps the shared embedded key fleet-wide, so rotating caller addresses does not buy fresh windows (SEC-A3-N5)', async () => {
    const ns = fakeLimiterNamespace()
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const from = (ip: string): Request => {
      const req = chatRequest()
      const headers = new Headers(req.headers)
      headers.set('cf-connecting-ip', ip)
      return new Request(req.url, { method: 'POST', headers, body: BODY })
    }
    const fleet = env({ RATE_LIMITER: ns, METIS_PROXY_FLEET_MAX: '5' })
    for (let i = 1; i <= 5; i++) expect((await worker.fetch(from(`198.51.100.${i}`), fleet)).status).toBe(200)
    expect((await worker.fetch(from('198.51.100.6'), fleet)).status).toBe(429)
    expect(calls).toHaveLength(5)
  })

  it('falls back to the default fleet ceiling when the var is invalid, never to no ceiling', async () => {
    const ns = fakeLimiterNamespace()
    stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const req = (ip: string): Request =>
      new Request(chatRequest().url, {
        method: 'POST',
        headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json', 'cf-connecting-ip': ip },
        body: BODY
      })
    const fleet = env({ RATE_LIMITER: ns, METIS_PROXY_FLEET_MAX: 'abc' })
    for (let i = 0; i < PROXY_RL_FLEET_MAX; i++) {
      expect((await worker.fetch(req(`10.${i >> 8}.${i & 255}.1`), fleet)).status).toBe(200)
    }
    expect((await worker.fetch(req('203.0.113.77'), fleet)).status).toBe(429)
  })

  it('fails closed with an operator-fault 503 when the binding is missing', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    const res = await worker.fetch(chatRequest(), env({ RATE_LIMITER: undefined }))
    expect(res.status).toBe(503)
    expect(JSON.stringify(await res.json())).toContain('[metis-proxy-config]')
    expect(calls).toHaveLength(0)
  })

  it('fails closed when the limiter throws or answers garbage', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    const throwing: RateLimiterNamespace = {
      idFromName: (n) => n,
      get: () => ({ fetch: () => Promise.reject(new Error('do down')) })
    }
    const garbage: RateLimiterNamespace = {
      idFromName: (n) => n,
      get: () => ({ fetch: async () => new Response('{"allowed":"yes"}') })
    }
    for (const RATE_LIMITER of [throwing, garbage]) {
      resetProxyRateLimits()
      expect((await worker.fetch(chatRequest(), env({ RATE_LIMITER }))).status).toBe(503)
    }
    expect(calls).toHaveLength(0)
  })

  it('reports configured:false on /health while the binding is missing', async () => {
    const res = await worker.fetch(
      new Request('https://proxy.example.workers.dev/health'),
      env({ RATE_LIMITER: undefined })
    )
    await expect(res.json()).resolves.toMatchObject({ ok: true, configured: false })
  })
})

describe('per-device tokens (SEC-T M2a, accepted when present)', () => {
  const SECRET = 'device-secret-for-tests'
  async function sign(deviceId: string, exp: number, secret = SECRET): Promise<string> {
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign'
    ])
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`mdt1.${deviceId}.${exp}`)))
    return `mdt1.${deviceId}.${exp}.${[...sig].map((b) => b.toString(16).padStart(2, '0')).join('')}`
  }
  const now = () => Math.floor(Date.now() / 1000)

  it('accepts a valid unexpired token, even with no embedded key configured on the caller side', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const token = await sign('dev-1', now() + 3600)
    const res = await worker.fetch(chatRequest(token), env({ METIS_DEVICE_TOKEN_SECRET: SECRET }))
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
  })

  it('rejects expired, tampered, wrong-secret, over-long-lived tokens and tokens when no secret is set', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    const good = await sign('dev-1', now() + 3600)
    const cases: Array<[string, string | undefined]> = [
      [await sign('dev-1', now() - 10), SECRET],
      [good.replace('dev-1', 'dev-2'), SECRET],
      [await sign('dev-1', now() + 3600, 'other-secret'), SECRET],
      [await sign('dev-1', now() + DEVICE_TOKEN_MAX_TTL_SECONDS + 3600), SECRET],
      [good, undefined]
    ]
    for (const [token, secret] of cases) {
      const res = await worker.fetch(chatRequest(token), env({ METIS_DEVICE_TOKEN_SECRET: secret }))
      expect(res.status).toBe(401)
    }
    expect(calls).toHaveLength(0)
  })

  it('rate-limits per device, independent of the shared key', async () => {
    const ns = fakeLimiterNamespace()
    stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const token = await sign('dev-1', now() + 3600)
    const e = env({ METIS_DEVICE_TOKEN_SECRET: SECRET, RATE_LIMITER: ns })
    for (let i = 0; i < PROXY_RL_AUTH_MAX; i++) {
      expect((await worker.fetch(chatRequest(token), e)).status).toBe(200)
    }
    expect((await worker.fetch(chatRequest(token), e)).status).toBe(429)
    expect((await worker.fetch(chatRequest(PROXY_KEY), e)).status).toBe(200)
  })
})

describe('in-memory rate bucket cap (MF-44)', () => {
  const now = 1_700_000_000_000

  async function admit(prefix: string, count: number, max: number, at: number): Promise<number> {
    let admitted = 0
    for (let i = 0; i < count; i++) {
      if (await consumeProxyRateBucketForTests(`${prefix}-${i}`, max, at)) admitted += 1
      expect(proxyRateLimitBucketCount()).toBeLessThanOrEqual(PROXY_RL_MEMORY_CAP)
    }
    return admitted
  }

  it('leaves the map at the cap after cap + 100 fresh keys', async () => {
    expect(PROXY_RL_MEMORY_CAP).toBe(10_000)
    const total = PROXY_RL_MEMORY_CAP + 100
    expect(await admit('fresh', total, 5, now)).toBe(total)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    // Survivors keep the count they already had. Check them before re-admitting an evicted key,
    // which would itself push the oldest survivor out.
    const oldestSurvivor = 'fresh-100'
    expect(await consumeProxyRateBucketForTests(oldestSurvivor, 2, now)).toBe(true)
    expect(await consumeProxyRateBucketForTests(oldestSurvivor, 2, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests(`fresh-${total - 1}`, 1, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests('fresh-99', 1, now)).toBe(true)
    expect(await consumeProxyRateBucketForTests('fresh-0', 1, now)).toBe(true)
  }, 30_000)

  it('evicts the oldest insertion even when that caller was counted again', async () => {
    expect(await admit('ord', PROXY_RL_MEMORY_CAP, 5, now)).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('ord-0', 5, now)).toBe(true)
    expect(await consumeProxyRateBucketForTests('ord-new', 5, now)).toBe(true)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('ord-new', 1, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests('ord-1', 1, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests('ord-0', 1, now)).toBe(true)
  }, 30_000)

  it('caps a cache hit that is already at its limit and was not in memory', async () => {
    const shared = memoryRateCache()
    setProxyRateLimitCache(shared)
    const total = PROXY_RL_MEMORY_CAP + 100
    expect(await admit('denied', total, 1, now)).toBe(total)
    resetProxyRateLimits()
    setProxyRateLimitCache(shared)
    for (let i = 0; i < total; i++) {
      expect(await consumeProxyRateBucketForTests(`denied-${i}`, 1, now)).toBe(false)
      expect(proxyRateLimitBucketCount()).toBeLessThanOrEqual(PROXY_RL_MEMORY_CAP)
    }
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)

  it('caps buckets restored from the cache when the isolate has no local entry', async () => {
    const shared = memoryRateCache()
    setProxyRateLimitCache(shared)
    const total = PROXY_RL_MEMORY_CAP + 100
    expect(await admit('cache', total, 5, now)).toBe(total)
    resetProxyRateLimits()
    setProxyRateLimitCache(shared)
    for (let i = 0; i < total; i++) {
      await consumeProxyRateBucketForTests(`cache-${i}`, 5, now)
      expect(proxyRateLimitBucketCount()).toBeLessThanOrEqual(PROXY_RL_MEMORY_CAP)
    }
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)

  it('prunes an expired neighbour before evicting a caller refreshed in an old slot', async () => {
    const later = now + PROXY_RL_WINDOW_MS
    expect(await consumeProxyRateBucketForTests('slot-old', 5, now)).toBe(true)
    expect(await consumeProxyRateBucketForTests('slot-expired', 5, now)).toBe(true)
    // Same key, so Map keeps its original slot. The value is fresh; the neighbour is expired.
    expect(await consumeProxyRateBucketForTests('slot-old', 5, later)).toBe(true)
    const extra = PROXY_RL_MEMORY_CAP - 1
    expect(await admit('pad', extra, 5, later)).toBe(extra)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('slot-old', 1, later)).toBe(false)
  }, 30_000)

  it('prunes expired buckets before evicting a fresh caller', async () => {
    const total = PROXY_RL_MEMORY_CAP + 100
    expect(await admit('old', total, 5, now)).toBe(total)
    const later = now + PROXY_RL_WINDOW_MS
    expect(await consumeProxyRateBucketForTests('still-fresh', 5, later)).toBe(true)
    expect(proxyRateLimitBucketCount()).toBe(1)
    expect(await consumeProxyRateBucketForTests('still-fresh', 1, later)).toBe(false)
  }, 30_000)

  it('does not evict a caller already stored when the map is exactly at the cap', async () => {
    expect(await admit('full', PROXY_RL_MEMORY_CAP, 1, now)).toBe(PROXY_RL_MEMORY_CAP)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('full-0', 1, now)).toBe(false)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)

  it('still counts a normal caller inside its window', async () => {
    const calls = stubUpstream(new Response('{"ok":true}', { status: 200 }))
    const firstIsolate = env()
    for (let i = 0; i < PROXY_RL_AUTH_MAX; i++) {
      expect((await worker.fetch(chatRequest(), firstIsolate)).status).toBe(200)
    }
    // A new Durable Object must not reset the in-isolate count for this caller.
    const limited = await worker.fetch(chatRequest(), env())
    expect(limited.status).toBe(429)
    expect(calls).toHaveLength(PROXY_RL_AUTH_MAX)
    expect(proxyRateLimitBucketCount()).toBe(1)
  })

  it('evicts only the oldest key when one fresh key arrives over the cap', async () => {
    expect(await admit('one', PROXY_RL_MEMORY_CAP, 5, now)).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('one-extra', 5, now)).toBe(true)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('one-1', 1, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests('one-extra', 1, now)).toBe(false)
    expect(await consumeProxyRateBucketForTests('one-0', 1, now)).toBe(true)
  }, 30_000)

  it('evicts a fresh key one millisecond inside the window', async () => {
    const almost = now + PROXY_RL_WINDOW_MS - 1
    expect(await admit('win', PROXY_RL_MEMORY_CAP, 5, now)).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('win-new', 5, almost)).toBe(true)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    expect(await consumeProxyRateBucketForTests('win-1', 1, almost)).toBe(false)
    expect(await consumeProxyRateBucketForTests('win-new', 1, almost)).toBe(false)
    expect(await consumeProxyRateBucketForTests('win-0', 1, almost)).toBe(true)
  }, 30_000)

  it('evicts oldest fresh keys only after expired ones are gone', async () => {
    const expired = 50
    expect(await admit('exp', expired, 5, now)).toBe(expired)
    const later = now + PROXY_RL_WINDOW_MS
    const fresh = PROXY_RL_MEMORY_CAP + 10
    expect(await admit('mix', fresh, 5, later)).toBe(fresh)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    const oldestSurvivor = `mix-${fresh - PROXY_RL_MEMORY_CAP}`
    expect(await consumeProxyRateBucketForTests(oldestSurvivor, 1, later)).toBe(false)
    expect(await consumeProxyRateBucketForTests(`mix-${fresh - 1}`, 1, later)).toBe(false)
    expect(await consumeProxyRateBucketForTests('mix-0', 1, later)).toBe(true)
    expect(await consumeProxyRateBucketForTests('exp-0', 5, later)).toBe(true)
  }, 30_000)

  it('counts a cached caller after its memory slot is evicted', async () => {
    const shared = memoryRateCache()
    setProxyRateLimitCache(shared)
    expect(await consumeProxyRateBucketForTests('kept', 2, now)).toBe(true)
    expect(await admit('flood', PROXY_RL_MEMORY_CAP, 5, now)).toBe(PROXY_RL_MEMORY_CAP)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
    // Cache still holds count 1, so one more request fits under max 2 and the one after does not.
    expect(await consumeProxyRateBucketForTests('kept', 2, now)).toBe(true)
    expect(await consumeProxyRateBucketForTests('kept', 2, now)).toBe(false)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)

  it('caps fresh keys when the cache is unreadable or its write fails', async () => {
    setProxyRateLimitCache({
      async match() {
        return new Response('{', { headers: { 'content-type': 'application/json' } })
      },
      async put() {
        throw new Error('cache down')
      }
    })
    const total = PROXY_RL_MEMORY_CAP + 100
    expect(await admit('bad', total, 5, now)).toBe(total)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)

  it('stays at the cap when fresh inserts interleave on the cache read', async () => {
    const total = PROXY_RL_MEMORY_CAP + 100
    let pending = 0
    let release: () => void = () => {}
    const opened = new Promise<void>((resolve) => {
      release = resolve
    })
    setProxyRateLimitCache({
      async match() {
        pending += 1
        if (pending === total) release()
        await opened
        return undefined
      },
      async put() {
        return undefined
      }
    })
    const admitted = await Promise.all(
      Array.from({ length: total }, (_, i) => consumeProxyRateBucketForTests(`race-${i}`, 5, now))
    )
    expect(admitted.every(Boolean)).toBe(true)
    expect(proxyRateLimitBucketCount()).toBe(PROXY_RL_MEMORY_CAP)
  }, 30_000)
})

describe('POST /v1/clairic (Cloudflare System One multimodal extraction)', () => {
  it('forwards authenticated Clairic text+image requests to /ai/run/@cf/cloudflare/clairic and strips model', async () => {
    const calls = stubUpstream(
      new Response(JSON.stringify({ success: true, result: { summary: { value: 'Q4 deck' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    const req = new Request('https://proxy.example/v1/clairic', {
      method: 'POST',
      headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: '@cf/cloudflare/clairic',
        state: 'Q4 ARR $42M',
        images: ['data:image/jpeg;base64,AAAA'],
        fields: { summary: { type: 'text' } }
      })
    })
    const res = await worker.fetch(req, env())
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0]![0]).toContain(`/accounts/${ACCOUNT_ID}/ai/run/@cf/cloudflare/clairic`)
    const forwarded = JSON.parse(String(calls[0]![1].body)) as Record<string, unknown>
    expect(forwarded.model).toBeUndefined()
    expect(forwarded.images).toEqual(['data:image/jpeg;base64,AAAA'])
  })

  it('rejects unauthenticated, disallowed model, or missing-fields Clairic requests without calling Cloudflare', async () => {
    const calls = stubUpstream(new Response('{}', { status: 200 }))
    const badModel = new Request('https://proxy.example/v1/clairic', {
      method: 'POST',
      headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', state: 'hi', fields: { a: { type: 'text' } } })
    })
    expect((await worker.fetch(badModel, env())).status).toBe(400)

    const noFields = new Request('https://proxy.example/v1/clairic', {
      method: 'POST',
      headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ state: 'hi', fields: {} })
    })
    expect((await worker.fetch(noFields, env())).status).toBe(400)

    const noAuth = new Request('https://proxy.example/v1/clairic', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state: 'hi', fields: { a: { type: 'text' } } })
    })
    expect((await worker.fetch(noAuth, env())).status).toBe(401)
    expect(calls).toHaveLength(0)
  })

  it('runs /v1/clairic directly through the native env.AI binding when CLOUDFLARE_API_TOKEN is absent', async () => {
    const aiCalls: Array<{ model: string; input: Record<string, unknown> }> = []
    const bindingEnv = {
      AI: {
        async run(model: string, input: Record<string, unknown>) {
          aiCalls.push({ model, input })
          return { answers: { summary: { value: 'Native AI binding works', confidence: 0.99 } } }
        }
      },
      METIS_EMBEDDED_KEY: PROXY_KEY,
      RATE_LIMITER: env().RATE_LIMITER
    }
    const healthRes = await worker.fetch(new Request('https://proxy.example/health'), bindingEnv)
    expect(await healthRes.json()).toEqual({ ok: true, service: 'metis-cloudflare-proxy', configured: true })

    const req = new Request('https://proxy.example/v1/clairic', {
      method: 'POST',
      headers: { authorization: `Bearer ${PROXY_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: '@cf/cloudflare/clairic-flash',
        state: 'Invoice INV-42',
        fields: { summary: { type: 'text' } }
      })
    })
    const res = await worker.fetch(req, bindingEnv)
    expect(res.status).toBe(200)
    expect(aiCalls).toHaveLength(1)
    expect(aiCalls[0]!.model).toBe('@cf/cloudflare/clairic-flash')
    const json = (await res.json()) as { success: boolean; result: { answers: { summary: { value: string } } } }
    expect(json.success).toBe(true)
    expect(json.result.answers.summary.value).toBe('Native AI binding works')
  })
})
