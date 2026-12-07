import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  CLAIRIC_FLASH_MODEL_ID,
  CLAIRIC_MODEL_ID,
  buildClairicPayload,
  clearClairicCache,
  extractWithClairic,
  formatClairicResponse,
  resolveClairicEndpoint,
  selectClairicModel
} from './clairic-ocr'

describe('Cloudflare @cf/cloudflare/clairic System One multimodal OCR', () => {
  afterEach(() => {
    clearClairicCache()
  })

  it('derives direct Cloudflare account URLs and Worker proxy URLs cleanly and rejects insecure HTTP', () => {
    expect(
      resolveClairicEndpoint('https://api.cloudflare.com/client/v4/accounts/acct_123/ai/v1')
    ).toEqual({
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/@cf/cloudflare/clairic',
      mode: 'direct'
    })

    expect(
      resolveClairicEndpoint('https://api.cloudflare.com/client/v4/accounts/acct_123/ai/v1/', CLAIRIC_FLASH_MODEL_ID)
    ).toEqual({
      url: 'https://api.cloudflare.com/client/v4/accounts/acct_123/ai/run/@cf/cloudflare/clairic-flash',
      mode: 'direct'
    })

    expect(
      resolveClairicEndpoint('https://metis-cloudflare-proxy.example.workers.dev/v1')
    ).toEqual({
      url: 'https://metis-cloudflare-proxy.example.workers.dev/v1/clairic',
      mode: 'proxy'
    })

    expect(resolveClairicEndpoint('http://evil.example.com/v1')).toBeNull()
    expect(resolveClairicEndpoint('')).toBeNull()
  })

  it('builds multimodal (text + image), image-only, and text-only Clairic payloads', () => {
    const multimodal = buildClairicPayload({
      state: 'Q4 ARR $42.5M (+18% YoY)',
      imageBase64: 'AAAA',
      question: 'What is the ARR growth?'
    })
    expect(multimodal?.state).toContain('User question: What is the ARR growth?')
    expect(multimodal?.state).toContain('Q4 ARR $42.5M')
    expect(multimodal?.images).toEqual(['data:image/jpeg;base64,AAAA'])
    expect(multimodal?.fields.direct_answer?.type).toBe('text')

    const textOnly = buildClairicPayload({ state: 'Invoice total: EUR 12,400' })
    expect(textOnly?.images).toBeUndefined()
    expect(textOnly?.fields.extracted_text?.type).toBe('text')

    const imageOnly = buildClairicPayload({ imageBase64: 'data:image/png;base64,BBBB' })
    expect(imageOnly?.images).toEqual(['data:image/png;base64,BBBB'])
    expect(imageOnly?.state).toContain('Inspect the attached screen capture.')
  })

  it('parses Clairic confidence/p_null envelopes and drops unsupported null fields', () => {
    const parsed = formatClairicResponse({
      success: true,
      result: {
        application: { value: 'Excel', confidence: 0.96, p_null: 0.01 },
        window_title: { value: 'Q4 Board Forecast.xlsx', confidence: 0.94, p_null: 0.02 },
        summary: { value: 'Revenue bar chart peaking at EUR 42M in Q4.', confidence: 0.92, p_null: 0.03 },
        visual_elements: { value: ['Bar chart Q1-Q4 (+18% YoY)', 'Margin trendline 24.1%'], p_null: 0.04 },
        key_entities: ['Mantu Group', 'EUR 42M'],
        direct_answer: { value: 'Ignored low-confidence guess', confidence: 0.1, p_null: 0.91 }
      }
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.formatted).toContain('@cf/cloudflare/clairic — Excel · Q4 Board Forecast.xlsx')
    expect(parsed?.formatted).toContain('Bar chart Q1-Q4 (+18% YoY)')
    expect(parsed?.formatted).not.toContain('Ignored low-confidence guess')
  })

  it('runs end-to-end over HTTP, caches identical frames at 0ms, wipes on Private View, and degrades cleanly on error', async () => {
    let calls = 0
    let seenAuth = ''
    let seenPath = ''
    let seenBody: Record<string, unknown> | null = null

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      calls += 1
      seenAuth = String(req.headers.authorization ?? '')
      seenPath = req.url ?? ''
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        seenBody = JSON.parse(raw) as Record<string, unknown>
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            success: true,
            result: {
              application: { value: 'Keynote', confidence: 0.99, p_null: 0.01 },
              summary: { value: 'Architecture slide showing Clairic OCR pipeline.', confidence: 0.95, p_null: 0.01 },
              extracted_text: { value: 'Live Screen Intelligence — 11ms local + Clairic', confidence: 0.97, p_null: 0.01 }
            }
          })
        )
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      const baseUrl = `http://127.0.0.1:${port}/client/v4/accounts/test-acct/ai/v1`
      const r1 = await extractWithClairic({
        token: 'cf-test-token-123456789012345',
        cloudflareBaseUrl: baseUrl,
        state: 'Slide 4',
        imageBase64: 'ZmFrZS1qcGVn',
        allowLoopbackHttp: true
      })
      expect(r1).not.toBeNull()
      expect(r1?.cached).toBe(false)
      expect(r1?.model).toBe(CLAIRIC_MODEL_ID)
      expect(r1?.formatted).toContain('Architecture slide showing Clairic OCR pipeline.')
      expect(seenAuth).toBe('Bearer cf-test-token-123456789012345')
      expect(seenPath).toBe('/client/v4/accounts/test-acct/ai/run/@cf/cloudflare/clairic')
      expect((seenBody as { images?: string[] } | null)?.images).toEqual(['data:image/jpeg;base64,ZmFrZS1qcGVn'])
      expect(calls).toBe(1)

      // Repeat call on same frame -> instant 0ms cache hit, zero extra HTTP calls
      const r2 = await extractWithClairic({
        token: 'cf-test-token-123456789012345',
        cloudflareBaseUrl: baseUrl,
        state: 'Slide 4',
        imageBase64: 'ZmFrZS1qcGVn',
        allowLoopbackHttp: true
      })
      expect(r2?.cached).toBe(true)
      expect(r2?.durationMs).toBe(0)
      expect(calls).toBe(1)

      // Private View wipe invalidates cache immediately
      clearClairicCache()
      const r3 = await extractWithClairic({
        token: 'cf-test-token-123456789012345',
        cloudflareBaseUrl: baseUrl,
        state: 'Slide 4',
        imageBase64: 'ZmFrZS1qcGVn',
        allowLoopbackHttp: true
      })
      expect(r3?.cached).toBe(false)
      expect(calls).toBe(2)

      // Network failure degrades silently to null without throwing
      const failFetch = vi.fn(async () => new Response('rate limited', { status: 429 }))
      const rErr = await extractWithClairic({
        token: 'cf-test-token-123456789012345',
        cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct/ai/v1',
        state: 'Different slide',
        fetchFn: failFetch as unknown as typeof fetch
      })
      expect(rErr).toBeNull()
    } finally {
      server.close()
    }
  })

  it('drops in-flight results and refuses to cache them if clearClairicCache fires mid-request', async () => {
    clearClairicCache()
    expect(selectClairicModel(true)).toBe(CLAIRIC_MODEL_ID)
    expect(selectClairicModel(false)).toBe(CLAIRIC_FLASH_MODEL_ID)

    let releaseFetch!: () => void
    const gate = new Promise<void>((r) => {
      releaseFetch = r
    })
    let calls = 0
    const delayedFetch = vi.fn(async () => {
      calls += 1
      if (calls === 1) await gate
      return new Response(
        JSON.stringify({
          success: true,
          result: { answers: { summary: { value: 'Secret screen content', confidence: 0.99 } } }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const inflight = extractWithClairic({
      token: 'cf-test-token-123456789012345',
      cloudflareBaseUrl: 'https://metis-cloudflare-proxy.example.workers.dev/v1',
      state: 'Sensitive screen before Private View',
      fetchFn: delayedFetch as unknown as typeof fetch
    })
    clearClairicCache()
    releaseFetch()

    expect(await inflight).toBeNull()

    // A subsequent call after Private View turns off must NOT get a stale cached hit
    const after = await extractWithClairic({
      token: 'cf-test-token-123456789012345',
      cloudflareBaseUrl: 'https://metis-cloudflare-proxy.example.workers.dev/v1',
      state: 'Sensitive screen before Private View',
      fetchFn: delayedFetch as unknown as typeof fetch
    })
    expect(after?.cached).toBe(false)
    expect(calls).toBe(2)
  })
})
