import { describe, expect, it, vi } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import {
  REJECTED_KEY_MESSAGE,
  UNKNOWN_KEY_MESSAGE,
  VERIFY_FAILED_MESSAGE,
  VERIFY_TIMEOUT_MESSAGE
} from '@shared/provider-key-detect'
import { verifyProviderKey } from './provider-key-verify'

const OPENAI = 'sk-proj-FIXTUREKEYFIXTURE'
const ANTHROPIC = 'sk-ant-FIXTUREKEYFIXTURE'
const GEMINI = 'AIzaFIXTUREKEYFIXTUREKEY12'

function jsonResponse(status: number, body = '{"data":[]}'): Response {
  return new Response(body, { status })
}

function fetchCall(mock: { mock: { calls: readonly unknown[][] } }, index = 0): { url: string; init: RequestInit } {
  const call = mock.mock.calls[index] ?? []
  const init = call[1]
  return { url: String(call[0]), init: init && typeof init === 'object' ? (init as RequestInit) : {} }
}

describe('verifyProviderKey', () => {
  it('lists models once on that provider and returns its default model', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200))
    const result = await verifyProviderKey(OPENAI, { fetchImpl })
    expect(result).toEqual({
      ok: true,
      providerId: 'openai',
      model: PROVIDERS.openai.defaultModel,
      message: `Connected to ${PROVIDERS.openai.label}`
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const { url, init } = fetchCall(fetchImpl)
    expect(url).toBe('https://api.openai.com/v1/models')
    expect(url).not.toContain(OPENAI)
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${OPENAI}`)
  })

  it('calls Anthropic and Gemini only on their own hosts', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, '{"models":[]}'))
    await verifyProviderKey(ANTHROPIC, { fetchImpl })
    await verifyProviderKey(GEMINI, { fetchImpl })
    const urls = fetchImpl.mock.calls.map((call) => String((call as unknown[])[0]))
    expect(urls).toEqual([
      'https://api.anthropic.com/v1/models',
      'https://generativelanguage.googleapis.com/v1beta/models'
    ])
    const gemini = fetchCall(fetchImpl, 1)
    expect(new Headers(gemini.init.headers).get('x-goog-api-key')).toBe(GEMINI)
    expect(urls[1]).not.toContain(GEMINI)
  })

  it('does not call the network for an unknown key, a removed key, or an empty paste', async () => {
    const fetchImpl = vi.fn()
    expect(await verifyProviderKey('not-a-key', { fetchImpl })).toEqual({ ok: false, message: UNKNOWN_KEY_MESSAGE })
    expect(await verifyProviderKey('nvapi-FIXTUREKEY', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('sk-or-FIXTUREKEYFIXTUREKEY', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('sk-kimi-FIXTUREKEYFIXTUREKEY', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('gsk_FIXTUREKEY', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('xai-FIXTUREKEY', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('eyJFIXTURE.FIXTUREKEY.sig', { fetchImpl })).toMatchObject({ ok: false })
    expect(await verifyProviderKey('   ', { fetchImpl })).toMatchObject({ ok: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not send a bare sk- key that several providers share', async () => {
    const fetchImpl = vi.fn()
    const key = 'sk-FIXTUREKEYFIXTUREKEY'
    const result = await verifyProviderKey(key, { fetchImpl })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result).toEqual({ ok: false, message: 'This key shape is shared, so Métis did not send it.' })
    expect(JSON.stringify(result)).not.toContain(key)
  })

  it('turns a rejection, a transport error, and a timeout into one line without the key', async () => {
    const denied = vi.fn(async () => jsonResponse(401, OPENAI))
    const deniedResult = await verifyProviderKey(OPENAI, { fetchImpl: denied })
    expect(deniedResult).toEqual({ ok: false, message: REJECTED_KEY_MESSAGE })
    expect(JSON.stringify(deniedResult)).not.toContain(OPENAI)

    const broken = vi.fn(async () => {
      throw new Error(`socket ${OPENAI}`)
    })
    const brokenResult = await verifyProviderKey(OPENAI, { fetchImpl: broken })
    expect(brokenResult.ok).toBe(false)
    if (!brokenResult.ok) {
      expect(brokenResult.message).toBe(VERIFY_FAILED_MESSAGE)
      expect(brokenResult.message).not.toContain(OPENAI)
    }

    const stalled: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    const timed = await verifyProviderKey(OPENAI, { fetchImpl: stalled, timeoutMs: 5 })
    expect(timed).toEqual({ ok: false, message: VERIFY_TIMEOUT_MESSAGE })
  })

  it('does not send the key when the organisation blocks that provider', async () => {
    const fetchImpl = vi.fn()
    const result = await verifyProviderKey(ANTHROPIC, { fetchImpl, allowed: ['openai'] })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toMatch(/organization/i)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('treats a non-list success body as a failure and never echoes it', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, OPENAI))
    const result = await verifyProviderKey(OPENAI, { fetchImpl })
    expect(result).toEqual({ ok: false, message: VERIFY_FAILED_MESSAGE })
  })
})
