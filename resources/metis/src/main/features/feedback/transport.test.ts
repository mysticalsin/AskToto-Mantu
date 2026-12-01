import { describe, expect, it, vi } from 'vitest'
import { OPERATOR_HMAC_HEADERS } from '@shared/operator-hmac'
import type { FeedbackReport } from '@shared/feedback-contract'
import { sendFeedback } from './transport'

const payload: FeedbackReport = {
  v: 1,
  reportId: '11111111-1111-4111-8111-111111111111',
  kind: 'bug',
  text: 'The overlay froze.',
  createdAt: '2026-11-26T18:00:00.000Z',
  app: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64', osVersion: 'test-os' },
  crash: null,
  diagnostics: null,
  screenshot: null
}

function fetchMock(status: number, body: unknown = { ok: true }): ReturnType<typeof vi.fn> {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  )
}

describe('feedback transport', () => {
  it('posts the payload JSON to the operator feedback route with HMAC headers', async () => {
    const fetchImpl = fetchMock(200, { ok: true, reportId: payload.reportId, status: 'received' })
    const result = await sendFeedback(
      payload,
      { url: 'https://operator.example/base/', secret: 'fleet-secret', deviceId: 'device-1' },
      fetchImpl as unknown as typeof fetch
    )
    expect(result).toEqual({ ok: true, status: 200 })
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://operator.example/base/v1/feedback')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify(payload))
    const headers = init.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/json')
    expect(headers[OPERATOR_HMAC_HEADERS.ts]).toBeTruthy()
    expect(headers[OPERATOR_HMAC_HEADERS.nonce]).toBeTruthy()
    expect(headers[OPERATOR_HMAC_HEADERS.device]).toBe('device-1')
    expect(headers[OPERATOR_HMAC_HEADERS.sig]).toBeTruthy()
    expect(init.redirect).toBe('manual')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('reports retryable and network failures without throwing', async () => {
    const retry = await sendFeedback(
      payload,
      { url: 'https://operator.example', secret: 's', deviceId: 'd' },
      fetchMock(429, { retryAfterMs: 2500 }) as unknown as typeof fetch
    )
    expect(retry).toMatchObject({ ok: false, status: 429, retryAfterMs: 2500 })
    const dropped = await sendFeedback(
      payload,
      { url: 'https://operator.example', secret: 's', deviceId: 'd' },
      fetchMock(400, { ok: false }) as unknown as typeof fetch
    )
    expect(dropped).toMatchObject({ ok: false, status: 400 })
    const boom = vi.fn(async () => {
      throw new Error('offline')
    })
    const network = await sendFeedback(
      payload,
      { url: 'https://operator.example', secret: 's', deviceId: 'd' },
      boom as unknown as typeof fetch
    )
    expect(network).toMatchObject({ ok: false, network: true })
  })

  it('clamps retry hints into one second through one hour', async () => {
    const hour = 60 * 60 * 1000
    const send = (retryAfterMs: unknown) =>
      sendFeedback(
        payload,
        { url: 'https://operator.example', secret: 's', deviceId: 'd' },
        fetchMock(429, { retryAfterMs }) as unknown as typeof fetch
      )
    expect(await send(0)).toMatchObject({ ok: false, status: 429, retryAfterMs: 1_000 })
    expect(await send(999)).toMatchObject({ retryAfterMs: 1_000 })
    expect(await send(1_000)).toMatchObject({ retryAfterMs: 1_000 })
    expect(await send(2_500)).toMatchObject({ retryAfterMs: 2_500 })
    expect(await send(hour)).toMatchObject({ retryAfterMs: hour })
    expect(await send(hour + 1)).toMatchObject({ retryAfterMs: hour })
    expect(await send(48 * hour)).toMatchObject({ retryAfterMs: hour })
    const infinite = vi.fn(async () => {
      return { ok: false, status: 429, json: async () => ({ retryAfterMs: Infinity }) } as Response
    })
    expect(
      await sendFeedback(
        payload,
        { url: 'https://operator.example', secret: 's', deviceId: 'd' },
        infinite as unknown as typeof fetch
      )
    ).toMatchObject({ retryAfterMs: hour })
    expect((await send(-5)).retryAfterMs).toBeUndefined()
    expect((await send('soon')).retryAfterMs).toBeUndefined()
    const notANumber = vi.fn(async () => {
      return { ok: false, status: 429, json: async () => ({ retryAfterMs: Number.NaN }) } as Response
    })
    expect(
      (
        await sendFeedback(
          payload,
          { url: 'https://operator.example', secret: 's', deviceId: 'd' },
          notANumber as unknown as typeof fetch
        )
      ).retryAfterMs
    ).toBeUndefined()
    const broken = vi.fn(async () => new Response('not-json', { status: 429 }))
    const malformed = await sendFeedback(
      payload,
      { url: 'https://operator.example', secret: 's', deviceId: 'd' },
      broken as unknown as typeof fetch
    )
    expect(malformed).toMatchObject({ ok: false, status: 429 })
    expect(malformed.retryAfterMs).toBeUndefined()
  })
})
