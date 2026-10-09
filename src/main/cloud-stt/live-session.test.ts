import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import {
  CloudSttLiveSession,
  getActiveCloudSttSession,
  pushCloudSttPcm,
  startCloudSttLive,
  stopCloudSttLive
} from './live-session'
import { CLOUD_STT_CREDENTIALS_MISSING } from './credentials'
import { mapCloudFinalsToLines, type CloudSttMappedLine } from '../../shared/cloud-stt-line-map'
import { normalizeNova3ResultsMessage } from './adapter'

class MockWs extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  readyState = MockWs.CONNECTING
  sent: unknown[] = []
  url: string
  opts: unknown
  constructor(url: string, opts?: unknown) {
    super()
    this.url = url
    this.opts = opts
    queueMicrotask(() => {
      this.readyState = MockWs.OPEN
      this.emit('open')
    })
  }
  send(data: unknown): void {
    this.sent.push(data)
  }
  close(): void {
    this.readyState = MockWs.CLOSED
    this.emit('close')
  }
  terminate(): void {
    this.close()
  }
}

class TrackingMockWs extends MockWs {
  static instances: TrackingMockWs[] = []

  constructor(url: string, opts?: unknown) {
    super(url, opts)
    TrackingMockWs.instances.push(this)
  }

  static reset(): void {
    TrackingMockWs.instances = []
  }
}

class OneOpenOneHangingWs extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances: OneOpenOneHangingWs[] = []
  readyState = OneOpenOneHangingWs.CONNECTING
  sent: unknown[] = []

  constructor(_url: string, _opts?: unknown) {
    super()
    OneOpenOneHangingWs.instances.push(this)
    if (OneOpenOneHangingWs.instances.length === 1) {
      queueMicrotask(() => {
        this.readyState = OneOpenOneHangingWs.OPEN
        this.emit('open')
      })
    }
  }

  static reset(): void {
    OneOpenOneHangingWs.instances = []
  }

  send(data: unknown): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = OneOpenOneHangingWs.CLOSED
    this.emit('close')
  }

  terminate(): void {
    this.close()
  }
}

/** A provider is allowed to synchronously signal its terminal message from send(). This guards the
 * close path against installing a stale timeout after that terminal signal has completed shutdown. */
class SynchronouslyFinishingSonioxWs extends MockWs {
  send(data: unknown): void {
    super.send(data)
    if (data === '') this.emit('message', Buffer.from(JSON.stringify({ tokens: [], finished: true })))
  }
}

class FailingCloseFrameWs extends MockWs {
  send(data: unknown): void {
    if (typeof data === 'string') throw new Error('synthetic close-frame failure')
    super.send(data)
  }
}

class FailingFirstPcmWs extends MockWs {
  private failedPcm = false

  send(data: unknown): void {
    if (Buffer.isBuffer(data) && !this.failedPcm) {
      this.failedPcm = true
      throw new Error('synthetic PCM send failure')
    }
    super.send(data)
  }
}

type CloudWindowIdentity = { sourceId: number; windowId: number; partial: boolean }
type FinalEvidence = { samples: Float32Array } | null

function pushIdentifiedWindow(
  session: CloudSttLiveSession,
  samples: Float32Array,
  identity: CloudWindowIdentity
): void {
  // The cast keeps this behavior test type-checkable against the old two-argument API. The test must
  // fail on the observable evidence/stream contract until the implementation accepts this identity.
  const push = session.pushFloat32 as unknown as (
    channel: 'them',
    pcm: Float32Array,
    window: CloudWindowIdentity
  ) => void
  push.call(session, 'them', samples, identity)
}

function novaFinal(text: string, startSeconds: number, endSeconds: number): Buffer {
  return Buffer.from(
    JSON.stringify({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [
          {
            words: [{ punctuated_word: text, start: startSeconds, end: endSeconds, speaker: 0, language: 'en' }]
          }
        ]
      }
    })
  )
}

function evidenceSession(
  finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }>
): CloudSttLiveSession {
  return new CloudSttLiveSession(
    {
      provider: 'cloudflare-nova3',
      cloudflareToken: 'test-token',
      cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      gatewayId: 'default',
      WebSocketImpl: MockWs as unknown as typeof WebSocket
    },
    {
      onFinal: ((line: CloudSttMappedLine, evidence: FinalEvidence) => {
        finals.push({ line, evidence })
      }) as unknown as (line: CloudSttMappedLine) => void
    }
  )
}

describe('CloudSttLiveSession', () => {
  it('correlates a delayed older final with the older accepted remote PCM, not the latest window', async () => {
    const finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }> = []
    const session = evidenceSession(finals)
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!.ws
    const ava = new Float32Array(16_000).fill(0.1)
    const blair = new Float32Array(16_000).fill(0.8)

    pushIdentifiedWindow(session, ava, { sourceId: 1, windowId: 0, partial: false })
    pushIdentifiedWindow(session, blair, { sourceId: 1, windowId: 1, partial: false })
    them.emit('message', novaFinal('Blair.', 1, 2))
    them.emit('message', novaFinal('Ava.', 0, 1))

    expect(finals.map(({ line }) => line.text)).toEqual(['Blair.', 'Ava.'])
    expect(finals[0].evidence?.samples).toEqual(blair)
    expect(finals[1].evidence?.samples).toEqual(ava)
    session.close()
  })

  it('streams a partial prefix and its final remainder once, so provider times match accepted PCM', async () => {
    const finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }> = []
    const session = evidenceSession(finals)
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!.ws
    const complete = new Float32Array(32_000).fill(0.3)
    const prefix = complete.slice(0, 16_000)

    pushIdentifiedWindow(session, prefix, { sourceId: 3, windowId: 4, partial: true })
    pushIdentifiedWindow(session, complete, { sourceId: 3, windowId: 4, partial: false })
    them.emit('message', novaFinal('One turn.', 0, 2))

    const pcmBytes = them.sent.filter(Buffer.isBuffer).reduce((sum, chunk) => sum + chunk.byteLength, 0)
    expect(pcmBytes).toBe(complete.length * Int16Array.BYTES_PER_ELEMENT)
    expect(finals[0].evidence?.samples).toEqual(complete)
    session.close()
  })

  it('leaves an unmatched provider final without voice evidence even when newer remote audio exists', async () => {
    const finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }> = []
    const session = evidenceSession(finals)
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!.ws
    pushIdentifiedWindow(session, new Float32Array(16_000).fill(0.8), {
      sourceId: 4,
      windowId: 1,
      partial: false
    })

    them.emit('message', novaFinal('Unmatched older speech.', 5, 6))

    expect(finals).toHaveLength(1)
    expect(finals[0].line.name).toBe('Speaker 1')
    expect(finals[0].evidence).toBeNull()
    session.close()
  })

  it('does not advance speaker audio offsets when a PCM send fails before reaching the socket', async () => {
    const finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }> = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: FailingFirstPcmWs as unknown as typeof WebSocket
      },
      {
        onFinal: ((line: CloudSttMappedLine, evidence: FinalEvidence) => {
          finals.push({ line, evidence })
        }) as unknown as (line: CloudSttMappedLine) => void
      }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!.ws
    pushIdentifiedWindow(session, new Float32Array(16_000).fill(0.1), {
      sourceId: 5,
      windowId: 1,
      partial: false
    })
    const accepted = new Float32Array(16_000).fill(0.8)
    pushIdentifiedWindow(session, accepted, { sourceId: 5, windowId: 2, partial: false })

    them.emit('message', novaFinal('Accepted speech.', 0, 1))

    expect(finals).toHaveLength(1)
    expect(finals[0].evidence?.samples).toEqual(accepted)
    session.close()
  })

  it('forgets old PCM evidence after the bounded retention window without losing new final text', async () => {
    const finals: Array<{ line: CloudSttMappedLine; evidence: FinalEvidence }> = []
    const session = evidenceSession(finals)
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!.ws
    for (let i = 0; i < 65; i++) {
      pushIdentifiedWindow(session, new Float32Array(16_000).fill(i / 100), {
        sourceId: 6,
        windowId: i,
        partial: false
      })
    }

    them.emit('message', novaFinal('Recent.', 64, 65))
    them.emit('message', novaFinal('Old.', 0, 1))

    expect(finals.map(({ line }) => line.text)).toEqual(['Recent.', 'Old.'])
    expect(finals[0].evidence?.samples).toEqual(new Float32Array(16_000).fill(0.64))
    expect(finals[1].evidence).toBeNull()
    session.close()
  })

  it('returns honest CREDENTIALS error without opening sockets when Nova creds missing', async () => {
    const onFinal = vi.fn()
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: '',
        cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1',
        gatewayId: null,
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal }
    )
    const r = await session.start()
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('CREDENTIALS')
      expect(r.error).toBe(CLOUD_STT_CREDENTIALS_MISSING)
    }
    expect(onFinal).not.toHaveBeenCalled()
  })

  it('opens Nova WS with the AI Gateway authorization header and streams PCM; maps finals to lines', async () => {
    const finals: unknown[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        asrLanguage: 'French',
        profile: { name: 'Tony' },
        cloudflareToken: 'tok',
        cloudflareBaseUrl:
          'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
        gatewayId: 'gw1',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: (l) => finals.push(l) }
    )
    const r = await session.start()
    expect(r).toEqual({ ok: true })

    // Simulate Nova Results on them track
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!
    expect(them.ws.opts).toEqual({ headers: { 'cf-aig-authorization': 'Bearer tok' } })
    const novaMsg = {
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [
          {
            transcript: 'bonjour',
            words: [
              { punctuated_word: 'Bonjour', start: 0.0, end: 0.4, speaker: 0, language: 'fr' }
            ]
          }
        ]
      }
    }
    them.ws.emit('message', Buffer.from(JSON.stringify(novaMsg)))
    expect(finals).toEqual([
      expect.objectContaining({
        speaker: 'them',
        text: 'Bonjour',
        name: 'Speaker 1'
      })
    ])

    // Mic PCM push reaches you socket
    const you = tracks.get('you')!
    session.pushFloat32('you', new Float32Array([0.1, -0.1, 0.2]))
    expect(you.ws.sent.some((s) => Buffer.isBuffer(s))).toBe(true)
    session.close()
  })

  it('normalizer → line mapping (unit, no WS): mic profile + remote cluster', () => {
    const norm = normalizeNova3ResultsMessage(
      {
        type: 'Results',
        is_final: true,
        channel: {
          alternatives: [
            {
              words: [
                { punctuated_word: 'Salut', start: 0, end: 0.3, speaker: 1, language: 'fr' }
              ]
            }
          ]
        }
      },
      { scope: { track: 'them' }, messageSequence: 1 }
    )
    const them = mapCloudFinalsToLines(norm.finals, 'them')
    expect(them[0]).toMatchObject({ speaker: 'them', text: 'Salut', name: 'Speaker 2' })
    const you = mapCloudFinalsToLines(norm.finals, 'you', { profile: { name: 'Ada' } })
    expect(you[0]).toMatchObject({ speaker: 'you', name: 'Ada', text: 'Salut' })
  })

  it('opens Nova WS using seated accountId when base URL is Worker proxy; gateway defaults', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'tok',
        cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: null,
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    const r = await session.start()
    expect(r).toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const you = tracks.get('you')!
    expect(you.ws.url).toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    expect(you.ws.url).toContain('/default/')
    session.close()
  })

  it.each([
    {
      label: 'Cloudflare Nova-3',
      opts: {
        provider: 'cloudflare-nova3' as const,
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default'
      }
    },
    {
      label: 'Soniox',
      opts: {
        provider: 'soniox' as const,
        sonioxApiKey: 'test-key'
      }
    }
  ])('refuses $label WebSocket egress outside an explicit managed allowlist', async ({ opts }) => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        ...opts,
        egressAllowlist: [],
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      } as ConstructorParameters<typeof CloudSttLiveSession>[0],
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toMatchObject({ ok: false, code: 'EGRESS' })
    expect(TrackingMockWs.instances).toHaveLength(0)
  })

  it('opens only a Cloudflare Nova-3 host explicitly allowed by managed egress policy', async () => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        egressAllowlist: ['gateway.ai.cloudflare.com'],
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      } as ConstructorParameters<typeof CloudSttLiveSession>[0],
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    expect(TrackingMockWs.instances).toHaveLength(2)
    session.close()
  })

  it('waits for Soniox final messages after the empty end frame before closing both tracks', async () => {
    const finals: unknown[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: (line) => finals.push(line) }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const you = tracks.get('you')!.ws
    const them = tracks.get('them')!.ws
    const stopping = session.closeGracefully(1_000)

    expect(you.sent).toContain('')
    expect(them.sent).toContain('')
    expect(you.readyState).toBe(MockWs.OPEN)
    expect(them.readyState).toBe(MockWs.OPEN)

    them.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          tokens: [
            {
              text: 'Goodbye',
              is_final: true,
              start_ms: 0,
              end_ms: 400,
              speaker: '1',
              language: 'en'
            }
          ],
          finished: true
        })
      )
    )
    you.emit('message', Buffer.from(JSON.stringify({ tokens: [], finished: true })))

    await expect(stopping).resolves.toEqual({ timedOut: false })
    expect(finals).toEqual([
      expect.objectContaining({ speaker: 'them', name: 'Speaker 2', text: 'Goodbye' })
    ])
    expect(you.readyState).toBe(MockWs.CLOSED)
    expect(them.readyState).toBe(MockWs.CLOSED)
  })

  it('does not leave a stale graceful-close timeout when both Soniox terminal messages arrive synchronously', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: SynchronouslyFinishingSonioxWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    await expect(session.closeGracefully(1_000)).resolves.toEqual({ timedOut: false })
    expect((session as unknown as { gracefulCloseTimer: unknown }).gracefulCloseTimer).toBeNull()
  })

  it('reports incomplete when the provider end frame cannot be sent', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: FailingCloseFrameWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    await expect(session.closeGracefully(1_000)).resolves.toEqual({ timedOut: true })
  })

  it('closes a partially-open pending session when Stop arrives before start resolves', async () => {
    OneOpenOneHangingWs.reset()
    const starting = startCloudSttLive(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: OneOpenOneHangingWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(OneOpenOneHangingWs.instances).toHaveLength(2)
    expect(OneOpenOneHangingWs.instances[0].readyState).toBe(OneOpenOneHangingWs.OPEN)
    expect(OneOpenOneHangingWs.instances[1].readyState).toBe(OneOpenOneHangingWs.CONNECTING)

    await expect(stopCloudSttLive()).resolves.toEqual({ timedOut: false })
    await expect(starting).resolves.toMatchObject({ ok: false })
    expect(OneOpenOneHangingWs.instances.map((ws) => ws.readyState)).toEqual([
      OneOpenOneHangingWs.CLOSED,
      OneOpenOneHangingWs.CLOSED
    ])
  })

  it('keeps only the newer session active when it replaces a pending start', async () => {
    OneOpenOneHangingWs.reset()
    TrackingMockWs.reset()
    const first = startCloudSttLive(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: OneOpenOneHangingWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    await Promise.resolve()
    await Promise.resolve()

    const finals: unknown[] = []
    const second = startCloudSttLive(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: (line) => finals.push(line) }
    )

    await expect(second).resolves.toEqual({ ok: true })
    await expect(first).resolves.toMatchObject({ ok: false })
    expect(OneOpenOneHangingWs.instances.map((ws) => ws.readyState)).toEqual([
      OneOpenOneHangingWs.CLOSED,
      OneOpenOneHangingWs.CLOSED
    ])
    expect(getActiveCloudSttSession()).not.toBeNull()

    pushCloudSttPcm('you', new Float32Array([0.1, -0.1]))
    expect(TrackingMockWs.instances[0].sent.some((entry) => Buffer.isBuffer(entry))).toBe(true)
    TrackingMockWs.instances[1].emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: {
            alternatives: [
              {
                transcript: 'new session',
                words: [{ punctuated_word: 'New session', start: 0, end: 0.4, speaker: 0, language: 'en' }]
              }
            ]
          }
        })
      )
    )
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', text: 'New session' })])

    await expect(stopCloudSttLive()).resolves.toEqual({ timedOut: false })
  })

  it('waits for Nova final delivery and socket close after CloseStream', async () => {
    const finals: unknown[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: (line) => finals.push(line) }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const you = tracks.get('you')!.ws
    const them = tracks.get('them')!.ws
    const stopping = session.closeGracefully(1_000)

    expect(you.sent).toContain(JSON.stringify({ type: 'CloseStream' }))
    expect(them.sent).toContain(JSON.stringify({ type: 'CloseStream' }))
    expect(you.readyState).toBe(MockWs.OPEN)
    expect(them.readyState).toBe(MockWs.OPEN)

    them.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: {
            alternatives: [
              {
                words: [
                  { punctuated_word: 'Done', start: 0, end: 0.4, speaker: 0, language: 'en' }
                ]
              }
            ]
          }
        })
      )
    )
    you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    you.close()
    them.close()

    await expect(stopping).resolves.toEqual({ timedOut: false })
    expect(finals).toEqual([
      expect.objectContaining({ speaker: 'them', name: 'Speaker 1', text: 'Done' })
    ])
  })

  it('reports incomplete when Nova closes without terminal provider evidence', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const stopping = session.closeGracefully(1_000)
    // A finalized utterance may have been queued before CloseStream. It is not completion evidence for
    // the full stream, so a later bare close must still surface as incomplete.
    tracks.get('them')!.ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: {
            alternatives: [
              { words: [{ punctuated_word: 'Earlier.', start: 0, end: 0.2, speaker: 0, language: 'en' }] }
            ]
          }
        })
      )
    )
    tracks.get('you')!.ws.close()
    tracks.get('them')!.ws.close()
    await expect(stopping).resolves.toEqual({ timedOut: true })
  })

})
