import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import WebSocket from 'ws'
import { describe, expect, it, vi } from 'vitest'
import { setActiveEgressPolicy } from '../net/egress-policy'
import { SpeechBrokerClient, normalizeSpeechOperatorOrigin, type SpeechCreateRequest } from './broker-client'

const fixture = JSON.parse(readFileSync('scripts/qa/fixtures/speech-relay-protocol-v1.json', 'utf8')) as {
  capability: { readyResponse: unknown }
  create: { request: unknown; responseTemplate: Record<string, unknown> }
  upgrade: { descriptorTemplate: Record<string, unknown> }
}

const settings = {
  operatorUrl: 'https://operator.example',
  operatorLicenseToken: 'METIS-OP-1.0123456789abcdef.1893455000.1893457000.AAAAAAAAAAAAAAAAAAAA',
  deviceIdHash: '0123456789abcdef0123456789abcdef'
}

class MockWebSocket extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  readyState = MockWebSocket.CONNECTING
  static instances: Array<{ url: string; options: unknown }> = []

  constructor(url: string, options: unknown) {
    super()
    MockWebSocket.instances.push({ url, options })
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN
      this.emit('open')
    })
  }
}

describe('speech broker client', () => {
  it('pins only a clean HTTPS Operator origin', () => {
    expect(normalizeSpeechOperatorOrigin('https://operator.example/')).toBe('https://operator.example')
    expect(normalizeSpeechOperatorOrigin('http://operator.example')).toBeNull()
    expect(normalizeSpeechOperatorOrigin('https://user:pass@operator.example')).toBeNull()
    expect(normalizeSpeechOperatorOrigin('https://operator.example/v1')).toBeNull()
    expect(normalizeSpeechOperatorOrigin('https://operator.example/?route=a')).toBeNull()
  })

  it('signs the exact capability body and validates the closed response schema', async () => {
    const fetchImpl = vi.fn(async (_input: Request | URL | string, init?: RequestInit) => {
      expect(init?.method).toBe('POST')
      expect(init?.body).toBe(JSON.stringify({ operation: 'speech-capability' }))
      expect(new Headers(init?.headers).get('x-metis-license')).toBe(settings.operatorLicenseToken)
      return new Response(JSON.stringify(fixture.capability.readyResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_893_456_000_000
    })

    const result = await client.capability()
    expect(result).toMatchObject({
      ok: true,
      value: {
        ready: true,
        protocolVersion: 1,
        configVersion: 'fixture-config-a-v1',
        policyVersion: 'fixture-policy-a-v1'
      }
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('requires bounded route configuration and policy versions in a ready capability', async () => {
    const ready = fixture.capability.readyResponse as Record<string, unknown>
    const responses: Record<string, unknown>[] = []
    for (const field of ['configVersion', 'policyVersion']) {
      const response = { ...ready }
      delete response[field]
      responses.push(response)
    }
    responses.push({ ...ready, configVersion: 'invalid version' }, { ...ready, policyVersion: '' })

    for (const response of responses) {
      const client = new SpeechBrokerClient({
        ...settings,
        fetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify(response), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            })
        ) as typeof fetch,
        now: () => 1_893_456_000_000
      })

      expect(await client.capability()).toEqual({ ok: false, code: 'SCHEMA' })
    }
  })

  it('does not retry an ambiguous create and rejects unbounded redirect/HTML responses', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('private transport detail')
    })
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_893_456_000_000
    })
    expect(await client.createSession(fixture.create.request)).toMatchObject({ ok: false, code: 'UNKNOWN_ALLOCATION' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const redirect = new SpeechBrokerClient({
      ...settings,
      fetchImpl: vi.fn(
        async () => new Response('must not follow', { status: 302, headers: { location: 'https://elsewhere.example' } })
      ) as typeof fetch,
      now: () => 1_893_456_000_000
    })
    expect(await redirect.capability()).toMatchObject({ ok: false, code: 'RESPONSE' })
  })

  it('propagates the owner signal and absolute deadline to create without starting an already-expired allocation', async () => {
    const controller = new AbortController()
    let observedSignal: AbortSignal | null = null
    const fetchImpl = vi.fn((_input: Request | URL | string, init?: RequestInit) => {
      observedSignal = init?.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_893_456_000_000,
      monotonicNow: () => 1_000
    })
    const pending = client.createSession(fixture.create.request, { signal: controller.signal, deadlineAt: 2_000 })
    expect(observedSignal).toBeDefined()
    controller.abort()
    await expect(pending).resolves.toEqual({ ok: false, code: 'UNKNOWN_ALLOCATION' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const expiredFetch = vi.fn()
    const expired = new SpeechBrokerClient({
      ...settings,
      fetchImpl: expiredFetch as typeof fetch,
      now: () => 1_893_456_000_000,
      monotonicNow: () => 2_000
    })
    await expect(expired.createSession(fixture.create.request, { deadlineAt: 2_000 })).resolves.toEqual({
      ok: false,
      code: 'TIMEOUT'
    })
    expect(expiredFetch).not.toHaveBeenCalled()
  })

  it('cancels the exact allocation if a transport returns a late successful create after owner abort', async () => {
    const response = {
      ...fixture.create.responseTemplate,
      grants: [
        { track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) },
        { track: 'system', streamEpoch: 11, token: 'B'.repeat(43) }
      ]
    }
    const controller = new AbortController()
    let resolveFetch!: (response: Response) => void
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
    )
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_893_456_000_000,
      monotonicNow: () => 1_000
    })
    const cancel = vi.spyOn(client, 'cancel').mockResolvedValue({
      ok: true,
      value: {
        ok: true,
        protocolVersion: 1,
        sessionId: '00000000-0000-4000-8000-000000000101',
        cancelled: true,
        cancellationRequested: true
      }
    })
    const pending = client.createSession(fixture.create.request, {
      signal: controller.signal,
      deadlineAt: 2_000
    })
    controller.abort()
    resolveFetch(
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    await expect(pending).resolves.toEqual({ ok: false, code: 'CANCELLED' })
    expect(cancel).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000101', 1_000)
  })

  it('reports an unknown allocation when a successful create cannot be read or cancelled', async () => {
    const unreadable = new SpeechBrokerClient({
      ...settings,
      fetchImpl: vi.fn(
        async () =>
          new Response('{"ok":true}', {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
      ) as typeof fetch,
      now: () => 1_893_456_000_000
    })
    await expect(unreadable.createSession(fixture.create.request)).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_ALLOCATION'
    })

    const response = {
      ...fixture.create.responseTemplate,
      grants: [
        { track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) },
        { track: 'system', streamEpoch: 11, token: 'B'.repeat(43) }
      ]
    }
    const controller = new AbortController()
    let resolveFetch!: (response: Response) => void
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        })
    )
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_893_456_000_000,
      monotonicNow: () => 1_000
    })
    const cancel = vi.spyOn(client, 'cancel').mockResolvedValue({ ok: false, code: 'TRANSPORT' })
    const pending = client.createSession(fixture.create.request, {
      signal: controller.signal,
      deadlineAt: 2_000
    })
    controller.abort()
    resolveFetch(
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    await expect(pending).resolves.toEqual({ ok: false, code: 'UNKNOWN_ALLOCATION' })
    expect(cancel).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000101', 1_000)
  })

  it('cancels a 2xx create it cannot trust and reports SCHEMA once the broker confirms', async () => {
    const confirmed = {
      ok: true as const,
      value: {
        ok: true as const,
        protocolVersion: 1 as const,
        sessionId: '00000000-0000-4000-8000-000000000101',
        cancelled: true,
        cancellationRequested: false
      }
    }
    const jsonResponse = (body: string): Response =>
      new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
    const response = {
      ...fixture.create.responseTemplate,
      grants: [
        { track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) },
        { track: 'system', streamEpoch: 11, token: 'B'.repeat(43) }
      ]
    }
    const clientFor = (body: string): SpeechBrokerClient =>
      new SpeechBrokerClient({
        ...settings,
        fetchImpl: vi.fn(async () => jsonResponse(body)) as typeof fetch,
        now: () => 1_893_456_000_000
      })

    const mismatched = clientFor(JSON.stringify({ ...response, captureGeneration: 8 }))
    const mismatchedCancel = vi.spyOn(mismatched, 'cancel').mockResolvedValue(confirmed)
    await expect(mismatched.createSession(fixture.create.request)).resolves.toEqual({ ok: false, code: 'SCHEMA' })
    expect(mismatchedCancel).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000101', 1_000)

    const unreadable = clientFor('{"ok":true,"sessionId":"00000000-0000-4000-8000-000000000102"}')
    const unreadableCancel = vi
      .spyOn(unreadable, 'cancel')
      .mockResolvedValue({ ok: true, value: { ...confirmed.value, sessionId: '00000000-0000-4000-8000-000000000102' } })
    await expect(unreadable.createSession(fixture.create.request)).resolves.toEqual({ ok: false, code: 'SCHEMA' })
    expect(unreadableCancel).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000102', 1_000)

    const streaming = clientFor(JSON.stringify({ ...response, captureGeneration: 8 }))
    vi.spyOn(streaming, 'cancel').mockResolvedValue({
      ok: true,
      value: { ...confirmed.value, cancelled: false, cancellationRequested: true }
    })
    await expect(streaming.createSession(fixture.create.request)).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_ALLOCATION'
    })
  })

  it('aborts and terminates a pending WebSocket open at the owner deadline', async () => {
    const response = {
      ...fixture.create.responseTemplate,
      grants: [{ track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) }]
    }
    const sockets: Array<PendingWebSocket> = []
    class PendingWebSocket extends EventEmitter {
      static OPEN = 1
      static CONNECTING = 0
      readyState = PendingWebSocket.CONNECTING
      options: unknown
      constructor(_url: string, options: unknown) {
        super()
        this.options = options
        sockets.push(this)
      }
      terminate(): void {
        this.readyState = 3
      }
    }
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } })
      ) as typeof fetch,
      WebSocketImpl: PendingWebSocket as unknown as typeof WebSocket,
      now: () => 1_893_456_000_000,
      monotonicNow: () => 1_000
    })
    const created = await client.createSession({
      ...(fixture.create.request as Record<string, unknown>),
      tracks: ['microphone'],
      consent: {
        ...((fixture.create.request as Record<string, unknown>).consent as Record<string, unknown>),
        tracks: ['microphone']
      }
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const controller = new AbortController()
    const opened = client.openTrack(created.value, 'microphone', undefined, {
      signal: controller.signal,
      deadlineAt: 2_000
    })
    controller.abort()
    await expect(opened).resolves.toEqual({ ok: false, code: 'CANCELLED' })
    expect(sockets).toHaveLength(1)
    expect(sockets[0]?.readyState).toBe(3)
    expect((sockets[0]?.options as { handshakeTimeout: number }).handshakeTimeout).toBe(1_000)
  })

  it('keeps owner-scoped status available when the seat token has expired', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    )
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => 1_900_000_000_000
    })
    await client.status('00000000-0000-4000-8000-000000000101')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(await client.capability()).toMatchObject({ ok: false, code: 'CONFIG' })
  })

  it('keeps the opaque grant out of the WebSocket URL and signs the canonical descriptor', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000101'
    const response = {
      ...fixture.create.responseTemplate,
      grants: [{ track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) }]
    }
    const client = new SpeechBrokerClient({
      ...settings,
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } })
      ) as typeof fetch,
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      now: () => 1_893_456_000_000
    })
    const createRequest = fixture.create.request as SpeechCreateRequest
    const singleTrackRequest = {
      ...createRequest,
      tracks: ['microphone'],
      consent: { ...createRequest.consent, tracks: ['microphone'] }
    }
    const created = await client.createSession(singleTrackRequest)
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.value.sessionId).toBe(sessionId)

    let listenersInstalledBeforeOpenResolved = false
    const opened = await client.openTrack(created.value, 'microphone', (socket) => {
      listenersInstalledBeforeOpenResolved = socket.listenerCount('error') > 0
      socket.on('message', () => undefined)
    })
    expect(opened.ok).toBe(true)
    expect(listenersInstalledBeforeOpenResolved).toBe(true)
    const socket = MockWebSocket.instances.at(-1)!
    const url = new URL(socket.url)
    const options = socket.options as { headers: Record<string, string>; followRedirects: boolean; maxPayload: number }
    const grantDigest = createHash('sha256').update('A'.repeat(43), 'utf8').digest('hex')
    const expectedDescriptor = JSON.stringify({
      ...fixture.upgrade.descriptorTemplate,
      grantDigest
    })
    expect(url.protocol).toBe('wss:')
    expect(url.search).toBe('')
    expect(socket.url).not.toContain('A'.repeat(43))
    expect(options.headers['x-metis-speech-grant']).toBe('A'.repeat(43))
    expect(options.headers['x-metis-speech-descriptor']).toBe(expectedDescriptor)
    expect(options.headers['x-metis-speech-grant']).not.toBe(url.searchParams.get('grant'))
    expect(options.followRedirects).toBe(false)
    expect(options.maxPayload).toBe(65_536)
  })

  it('blocks WebSocket track opening when the active egress allowlist excludes the Operator host', async () => {
    const blocked = vi.fn()
    const restore = setActiveEgressPolicy(['allowed.example'], blocked)
    const wsInstances = MockWebSocket.instances.length
    try {
      const response = {
        ...fixture.create.responseTemplate,
        grants: [{ track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) }]
      }
      const client = new SpeechBrokerClient({
        ...settings,
        fetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } })
        ) as typeof fetch,
        WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
        now: () => 1_893_456_000_000
      })
      const createRequest = fixture.create.request as SpeechCreateRequest
      const created = await client.createSession({
        ...createRequest,
        tracks: ['microphone'],
        consent: { ...createRequest.consent, tracks: ['microphone'] }
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return

      const opened = await client.openTrack(created.value, 'microphone')
      expect(opened).toEqual({
        ok: false,
        code: 'WS_CONNECT',
        error: 'Cloud STT connection is blocked by the managed network policy.'
      })
      expect(MockWebSocket.instances).toHaveLength(wsInstances)
      expect(blocked).toHaveBeenCalledWith('operator.example', 'websocket')
    } finally {
      restore()
    }
  })

  it('allows WebSocket track opening when the active egress allowlist permits the Operator host or is unset', async () => {
    const blocked = vi.fn()
    const restore = setActiveEgressPolicy(['*.example'], blocked)
    const wsBefore = MockWebSocket.instances.length
    try {
      const response = {
        ...fixture.create.responseTemplate,
        grants: [{ track: 'microphone', streamEpoch: 11, token: 'A'.repeat(43) }]
      }
      const client = new SpeechBrokerClient({
        ...settings,
        fetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } })
        ) as typeof fetch,
        WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
        now: () => 1_893_456_000_000
      })
      const createRequest = fixture.create.request as SpeechCreateRequest
      const created = await client.createSession({
        ...createRequest,
        tracks: ['microphone'],
        consent: { ...createRequest.consent, tracks: ['microphone'] }
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return

      await expect(client.openTrack(created.value, 'microphone')).resolves.toMatchObject({ ok: true })
      expect(MockWebSocket.instances).toHaveLength(wsBefore + 1)
      expect(blocked).not.toHaveBeenCalled()
    } finally {
      restore()
    }
  })
})
