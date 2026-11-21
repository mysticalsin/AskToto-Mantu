import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { PROXY_RL_UNAUTH_MAX, resetProxyRateLimits, setProxyRateLimitCache, type Env } from './index'

const PROXY_KEY = 'metis-proxy-key-for-tests'
const ACCOUNT_TOKEN = 'account-token-for-tests'
const ACCOUNT_ID = 'account-id-for-tests'

const BODY = JSON.stringify({
  model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  messages: [{ role: 'user', content: 'hello' }],
  max_tokens: 16
})

function env(): Env {
  return {
    CLOUDFLARE_API_TOKEN: ACCOUNT_TOKEN,
    CF_ACCOUNT_ID: ACCOUNT_ID,
    METIS_PROXY_KEY: PROXY_KEY,
    RATE_LIMITER: {
      idFromName: (name) => name,
      get: () => ({ fetch: async () => new Response('{}') })
    }
  }
}

function guess(headers: Record<string, string>): Request {
  return new Request('https://proxy.example.workers.dev/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer wrong-key', 'content-type': 'application/json', ...headers },
    body: BODY
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetProxyRateLimits()
  setProxyRateLimitCache(null)
})

describe('unauthenticated rate-limit identity', () => {
  it('shares one bucket when cf-connecting-ip is missing and ignores X-Forwarded-For', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    for (let i = 0; i < PROXY_RL_UNAUTH_MAX; i++) {
      const res = await worker.fetch(guess({ 'x-forwarded-for': `203.0.113.${i}` }), env())
      expect(res.status, `guess ${i}`).toBe(401)
    }
    const blocked = await worker.fetch(guess({ 'x-forwarded-for': '198.51.100.50' }), env())
    expect(blocked.status).toBe(429)
  })

  it('still separates buckets when cf-connecting-ip is present', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    for (let i = 0; i < PROXY_RL_UNAUTH_MAX; i++) {
      const res = await worker.fetch(
        guess({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': `203.0.113.${i}` }),
        env()
      )
      expect(res.status).toBe(401)
    }
    expect(
      (await worker.fetch(guess({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.99' }), env())).status
    ).toBe(429)
    resetProxyRateLimits()
    expect((await worker.fetch(guess({ 'cf-connecting-ip': '198.51.100.8' }), env())).status).toBe(401)
  })
})
