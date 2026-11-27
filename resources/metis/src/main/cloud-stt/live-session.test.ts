import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import {
  CloudSttLiveSession,
  getActiveCloudSttSession,
  pushCloudSttPcm,
  startCloudSttLive,
  stopCloudSttLive
} from './live-session'
import { CLOUD_STT_CREDENTIALS_MISSING } from './credentials'
import { mapCloudFinalsToLines } from '../../shared/cloud-stt-line-map'
import { normalizeNova3ResultsMessage } from './adapter'
import { mainLog } from '../logger'
import {
  createResponsivenessRecorder,
  setResponsivenessRecorderForTest
} from '../infra/observability/responsiveness-recorder'

class MockWs extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  readyState = MockWs.CONNECTING
  bufferedAmount = 0
  terminateCalls = 0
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
    if (Buffer.isBuffer(data)) this.bufferedAmount += data.byteLength
  }
  close(): void {
    this.readyState = MockWs.CLOSED
    this.emit('close')
  }
  terminate(): void {
    this.terminateCalls += 1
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

class ErrorOnTerminateWs extends MockWs {
  terminate(): void {
    this.terminateCalls += 1
    this.emit('error', new Error('synthetic termination error'))
    this.close()
  }
}

/** The Soniox start frame is a JSON string. Refusing that send must fail the session immediately. */
class RejectConfigWs extends MockWs {
  send(data: unknown): void {
    if (typeof data === 'string' && data.includes('"api_key"')) throw new Error('synthetic config refusal')
    super.send(data)
  }
}

/** Opens in a microtask, then pushes PCM after the open listeners return. Config must already be first. */
class PushAfterOpenWs extends MockWs {
  static instances: PushAfterOpenWs[] = []
  static session: CloudSttLiveSession | null = null

  constructor(url: string, opts?: unknown) {
    super(url, opts)
    PushAfterOpenWs.instances.push(this)
  }

  static reset(): void {
    PushAfterOpenWs.instances = []
    PushAfterOpenWs.session = null
  }

  emit(event: string | symbol, ...args: unknown[]): boolean {
    const result = super.emit(event, ...args)
    if (event === 'open' && this === PushAfterOpenWs.instances[0] && PushAfterOpenWs.session) {
      PushAfterOpenWs.session.pushFloat32('you', new Float32Array([0.5]))
      PushAfterOpenWs.session.pushFloat32('them', new Float32Array([0.75]))
    }
    return result
  }
}

describe('CloudSttLiveSession', () => {
  it.each([
    { provider: 'cloudflare-nova3' as const, failedChannel: 'you' as const },
    { provider: 'cloudflare-nova3' as const, failedChannel: 'them' as const },
    { provider: 'soniox' as const, failedChannel: 'you' as const },
    { provider: 'soniox' as const, failedChannel: 'them' as const }
  ])('surfaces a synchronous $provider PCM send failure on $failedChannel once and keeps the other track usable', async ({
    provider,
    failedChannel
  }) => {
    TrackingMockWs.reset()
    const errors: string[] = []
    const finals: unknown[] = []
    const warn = vi.spyOn(mainLog, 'warn').mockImplementation(() => {})
    let session!: CloudSttLiveSession
    session = new CloudSttLiveSession(
      {
        provider,
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        sonioxApiKey: 'test-key',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      {
        onFinal: (line) => finals.push(line),
        onError: (message) => {
          errors.push(message)
          // Reentrant renderer/caller work must already see the failed track as closed to PCM.
          session.pushFloat32(failedChannel, new Float32Array([0.2]))
        }
      }
    )
    try {
      await expect(session.start()).resolves.toEqual({ ok: true })
      const tracks = (session as unknown as { tracks: Map<string, { ws: TrackingMockWs }> }).tracks
      const failed = tracks.get(failedChannel)!.ws
      const survivingChannel = failedChannel === 'you' ? 'them' : 'you'
      const surviving = tracks.get(survivingChannel)!.ws
      const finalMessage =
        provider === 'soniox'
          ? { tokens: [{ text: 'Preserved', is_final: true, start_ms: 0, end_ms: 200 }] }
          : {
              type: 'Results',
              is_final: true,
              channel: { alternatives: [{ words: [{ word: 'Preserved', start: 0, end: 0.2 }] }] }
            }
      failed.emit('message', Buffer.from(JSON.stringify(finalMessage)))
      expect(finals).toEqual([expect.objectContaining({ text: 'Preserved', speaker: failedChannel })])
      const originalSend = failed.send.bind(failed)
      const failingSend = vi.fn((data: unknown): void => {
        if (Buffer.isBuffer(data)) throw new Error('synthetic-private-provider-diagnostic')
        originalSend(data)
      })
      failed.send = failingSend

      expect(() => session.pushFloat32(failedChannel, new Float32Array([0.1]))).not.toThrow()
      session.pushFloat32(failedChannel, new Float32Array([0.1]))
      failed.emit('error', new Error('synthetic-private-provider-diagnostic'))
      failed.close()
      session.pushFloat32(survivingChannel, new Float32Array([0.1]))
      surviving.emit('message', Buffer.from(JSON.stringify(finalMessage)))

      expect(errors).toEqual([`Cloud STT audio could not be sent (${failedChannel}).`])
      expect(failingSend).toHaveBeenCalledTimes(1)
      expect(warn).not.toHaveBeenCalled()
      expect(surviving.sent.filter(Buffer.isBuffer)).toHaveLength(1)
      expect(finals).toEqual([
        expect.objectContaining({ text: 'Preserved', speaker: failedChannel }),
        expect.objectContaining({ text: 'Preserved', speaker: survivingChannel })
      ])
    } finally {
      session.close()
      warn.mockRestore()
    }
  })

  it.each([
    'explicit',
    'graceful'
  ] as const)('does not attempt PCM sends or report send failures after %s shutdown', async (kind) => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: SynchronouslyFinishingSonioxWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const senders = [...tracks.values()].map(({ ws }) => {
      const originalSend = ws.send.bind(ws)
      const send = vi.fn((data: unknown): void => {
        if (Buffer.isBuffer(data)) throw new Error('synthetic-private-provider-diagnostic')
        originalSend(data)
      })
      ws.send = send
      return send
    })
    if (kind === 'explicit') session.close()
    else await expect(session.closeGracefully(1_000)).resolves.toEqual({ timedOut: false })
    const counts = senders.map((send) => send.mock.calls.length)
    session.pushFloat32('you', new Float32Array([0.1]))
    session.pushFloat32('them', new Float32Array([0.1]))
    expect(senders.map((send) => send.mock.calls.length)).toEqual(counts)
    expect(errors).toEqual([])
  })

  it.each([
    'explicit',
    'graceful'
  ] as const)('keeps a send exception quiet when send synchronously initiates %s shutdown', async (kind) => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: SynchronouslyFinishingSonioxWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const you = tracks.get('you')!.ws
    const originalSend = you.send.bind(you)
    let stopping: Promise<{ timedOut: boolean }> | undefined
    you.send = (data: unknown): void => {
      if (!Buffer.isBuffer(data)) return originalSend(data)
      if (kind === 'explicit') session.close()
      else stopping = session.closeGracefully(1_000)
      throw new Error('synthetic-private-provider-diagnostic')
    }
    session.pushFloat32('you', new Float32Array([0.1]))
    if (stopping) await expect(stopping).resolves.toEqual({ timedOut: false })
    expect(errors).toEqual([])
  })

  it.each([
    1000, 1006
  ])('reports an unexpected post-open close (%s), preserves finals, and leaves the other track usable', async (code) => {
    TrackingMockWs.reset()
    const errors: string[] = []
    const finals: unknown[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: (line) => finals.push(line), onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const [you, them] = TrackingMockWs.instances
    you.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: { alternatives: [{ words: [{ word: 'Preserved', start: 0, end: 0.2 }] }] }
        })
      )
    )
    you.readyState = MockWs.CLOSED
    you.emit('close', code, Buffer.alloc(0))
    you.emit('close', code, Buffer.alloc(0))
    session.pushFloat32('you', new Float32Array([0.1]))
    session.pushFloat32('them', new Float32Array([0.1]))
    expect(errors).toEqual(['Cloud STT provider connection closed unexpectedly (you).'])
    expect(finals).toEqual([expect.objectContaining({ text: 'Preserved' })])
    expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(0)
    expect(them.sent.filter(Buffer.isBuffer)).toHaveLength(1)
    session.close()
    expect(errors).toHaveLength(1)
  })

  it('reports an established socket error and subsequent close only once per failed track', async () => {
    TrackingMockWs.reset()
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      { provider: 'soniox', sonioxApiKey: 'test-key', WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const [you, them] = TrackingMockWs.instances
    you.emit('error', new Error('synthetic transport error'))
    session.pushFloat32('you', new Float32Array([0.1]))
    you.close()
    them.close()
    expect(errors).toEqual([
      'Cloud STT soniox WebSocket error (you)',
      'Cloud STT provider connection closed unexpectedly (them).'
    ])
    expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(0)
    session.close()
  })

  describe('Q03 per-track reconnect (D2-4)', () => {
    const novaOpts = (WebSocketImpl: unknown) => ({
      provider: 'cloudflare-nova3' as const,
      asrLanguage: 'English',
      cloudflareToken: 'tok',
      cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
      gatewayId: 'gw1',
      WebSocketImpl: WebSocketImpl as typeof WebSocket
    })

    it('an unexpected track close reconnects that track with the current language', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const events: string[] = []
        const infos: unknown[] = []
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), {
          onFinal: () => {},
          onError: (message, info) => {
            events.push(`error:${message}`)
            infos.push(info)
          },
          onTrackRecovered: (channel) => events.push(`recovered:${channel}`)
        })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const [you, them] = TrackingMockWs.instances
        expect(TrackingMockWs.instances).toHaveLength(2)

        session.updateLanguage('Spanish', null)
        them.close()
        expect(infos).toEqual([{ channel: 'them', recovering: true }])
        expect(TrackingMockWs.instances).toHaveLength(2)

        await vi.advanceTimersByTimeAsync(1_000)

        expect(TrackingMockWs.instances).toHaveLength(3)
        const reopened = TrackingMockWs.instances[2]
        expect(new URL(reopened.url).searchParams.get('language')).toBe('es')
        expect(new URL(reopened.url).searchParams.get('diarize')).toBe('true')
        expect(events).toEqual([expect.stringContaining('error:'), 'recovered:them'])
        expect(you.readyState).toBe(MockWs.OPEN)

        session.pushFloat32('them', new Float32Array([0.1]))
        expect(reopened.sent.filter(Buffer.isBuffer)).toHaveLength(1)
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('replays audio that arrived while a track was reconnecting, capped at the newest 2s', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const them = TrackingMockWs.instances[1]
        them.close()
        const oldest = new Float32Array(16_000).fill(0.2)
        const middle = new Float32Array(16_000).fill(0.4)
        const newest = new Float32Array(16_000).fill(0.6)
        session.pushFloat32('them', oldest)
        session.pushFloat32('them', middle)
        session.pushFloat32('them', newest)
        await vi.advanceTimersByTimeAsync(1_000)
        const reopened = TrackingMockWs.instances[2]
        const pcm = reopened.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        const bytes = pcm.reduce((sum, chunk) => sum + chunk.length, 0)
        expect(bytes).toBe(16_000 * 2 * 2)
        expect(pcm[0]?.readInt16LE(0)).toBe(Math.round(0.4 * 0x7fff))
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the tail of an older chunk so the replay is the newest 2s, not the newest whole chunks', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const [you, them] = TrackingMockWs.instances
        them.close()
        const older = new Float32Array(24_000).fill(0.2)
        session.pushFloat32('them', older)
        older.fill(0.9)
        session.pushFloat32('you', new Float32Array([0.3]))
        session.pushFloat32('them', new Float32Array(16_000).fill(0.8))
        await vi.advanceTimersByTimeAsync(1_000)
        const reopened = TrackingMockWs.instances[2]
        const pcm = reopened.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        const bytes = pcm.reduce((sum, chunk) => sum + chunk.length, 0)
        expect(bytes).toBe(16_000 * 2 * 2)
        expect(pcm[0]?.readInt16LE(0)).toBe(Math.round(0.2 * 0x7fff))
        expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(1)
        expect(you.sent.filter(Buffer.isBuffer)[0]?.readInt16LE(0)).toBe(Math.round(0.3 * 0x7fff))
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('replays the chunk a dead socket refused once that track reconnects', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const them = TrackingMockWs.instances[1]
        const refused = new Float32Array(8_000).fill(0.25)
        const originalSend = them.send.bind(them)
        them.send = (data: unknown): void => {
          if (Buffer.isBuffer(data)) throw new Error('synthetic-dead-socket')
          originalSend(data)
        }
        session.pushFloat32('them', refused)
        refused.fill(0)
        them.send = originalSend
        them.close()
        await vi.advanceTimersByTimeAsync(1_000)
        const reopened = TrackingMockWs.instances[2]
        const pcm = reopened.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        const bytes = pcm.reduce((sum, chunk) => sum + chunk.length, 0)
        expect(bytes).toBe(8_000 * 2)
        expect(pcm[0]?.readInt16LE(0)).toBe(Math.round(0.25 * 0x7fff))
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('sends each side held audio on stop, before the end frame, without mixing the sides', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const [you, them] = TrackingMockWs.instances
        const tracks = (session as unknown as { tracks: Map<string, { open: boolean }> }).tracks
        tracks.get('you')!.open = false
        tracks.get('them')!.open = false
        const youPcm = new Float32Array([0.5])
        const themPcm = new Float32Array([0.25])
        session.pushFloat32('you', youPcm)
        session.pushFloat32('them', themPcm)
        youPcm.fill(0)
        themPcm.fill(0)
        const stopping = session.closeGracefully(1_000)
        const youAudio = you.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        const themAudio = them.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        expect(youAudio).toHaveLength(1)
        expect(themAudio).toHaveLength(1)
        expect(youAudio[0]?.readInt16LE(0)).toBe(Math.round(0.5 * 0x7fff))
        expect(themAudio[0]?.readInt16LE(0)).toBe(Math.round(0.25 * 0x7fff))
        expect(you.sent.findIndex((chunk) => Buffer.isBuffer(chunk))).toBeLessThan(
          you.sent.indexOf(JSON.stringify({ type: 'CloseStream' }))
        )
        expect(them.sent.findIndex((chunk) => Buffer.isBuffer(chunk))).toBeLessThan(
          them.sent.indexOf(JSON.stringify({ type: 'CloseStream' }))
        )
        you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
        them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
        you.close()
        them.close()
        await expect(stopping).resolves.toEqual({ timedOut: false })
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps a newer chunk behind audio the socket has not accepted yet', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const them = TrackingMockWs.instances[1]
        const track = (session as unknown as { tracks: Map<string, { open: boolean }> }).tracks.get('them')!
        track.open = false
        session.pushFloat32('them', new Float32Array([0.25]))
        track.open = true
        const original = them.send.bind(them)
        let pcmSends = 0
        them.send = (data: unknown): void => {
          if (Buffer.isBuffer(data) && pcmSends++ === 0) throw new Error('synthetic-once')
          original(data)
        }
        session.pushFloat32('them', new Float32Array([0.5]))
        expect(them.sent.filter((chunk) => Buffer.isBuffer(chunk))).toHaveLength(0)
        them.send = original
        const stopping = session.closeGracefully(1_000)
        const pcm = them.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        expect(pcm).toHaveLength(1)
        expect(pcm[0]?.readInt16LE(0)).toBe(Math.round(0.25 * 0x7fff))
        expect(pcm[0]?.readInt16LE(2)).toBe(Math.round(0.5 * 0x7fff))
        expect(TrackingMockWs.instances).toHaveLength(2)
        them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
        TrackingMockWs.instances[0].emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
        them.close()
        TrackingMockWs.instances[0].close()
        await expect(stopping).resolves.toEqual({ timedOut: false })
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps a rejected chunk ahead of audio pushed from the send-error callback', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        let session!: CloudSttLiveSession
        session = new CloudSttLiveSession(novaOpts(TrackingMockWs), {
          onFinal: () => {},
          onError: () => {
            session.pushFloat32('them', new Float32Array([0.5]))
          }
        })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const them = TrackingMockWs.instances[1]
        const original = them.send.bind(them)
        them.send = (data: unknown): void => {
          if (Buffer.isBuffer(data)) throw new Error('synthetic-dead-socket')
          original(data)
        }
        session.pushFloat32('them', new Float32Array([0.25]))
        them.send = original
        them.close()
        await vi.advanceTimersByTimeAsync(1_000)
        const reopened = TrackingMockWs.instances[2]
        const pcm = reopened.sent.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk))
        expect(pcm).toHaveLength(1)
        expect(pcm[0]?.readInt16LE(0)).toBe(Math.round(0.25 * 0x7fff))
        expect(pcm[0]?.readInt16LE(2)).toBe(Math.round(0.5 * 0x7fff))
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('gives up after three failed reconnect attempts and reports a final non-recovering error', async () => {
      vi.useFakeTimers()
      try {
        class FlakyWs extends TrackingMockWs {
          private readonly refuse: boolean
          constructor(url: string, opts?: unknown) {
            super(url, opts)
            this.refuse = TrackingMockWs.instances.length > 2
            if (this.refuse) queueMicrotask(() => this.emit('error', new Error('refused')))
          }
          emit(event: string | symbol, ...args: unknown[]): boolean {
            if (event === 'open' && this.refuse) return false
            return super.emit(event, ...args)
          }
        }
        TrackingMockWs.reset()
        const infos: unknown[] = []
        const recovered = vi.fn()
        const session = new CloudSttLiveSession(novaOpts(FlakyWs), {
          onFinal: () => {},
          onError: (_message, info) => infos.push(info),
          onTrackRecovered: recovered
        })
        await expect(session.start()).resolves.toEqual({ ok: true })
        TrackingMockWs.instances[0].close()

        await vi.advanceTimersByTimeAsync(1_000 + 3_000 + 9_000 + 1_000)

        expect(TrackingMockWs.instances).toHaveLength(5)
        expect(infos).toEqual([
          { channel: 'you', recovering: true },
          { channel: 'you', recovering: false }
        ])
        expect(recovered).not.toHaveBeenCalled()
        session.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not reconnect once the session is closed', async () => {
      vi.useFakeTimers()
      try {
        TrackingMockWs.reset()
        const session = new CloudSttLiveSession(novaOpts(TrackingMockWs), { onFinal: () => {}, onError: () => {} })
        await expect(session.start()).resolves.toEqual({ ok: true })
        const closeCountBefore = TrackingMockWs.instances.length
        const track = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks.get('you')!
        // Emit the transport loss, then stop before the retry timer fires.
        track.ws.emit('error', new Error('synthetic transport error'))
        session.close()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(TrackingMockWs.instances).toHaveLength(closeCountBefore)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('does not report transport loss for an explicit close', async () => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: ErrorOnTerminateWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    session.close()
    expect(errors).toEqual([])
  })

  it('does not report transport loss during provider-confirmed graceful finalization', async () => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: SynchronouslyFinishingSonioxWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    await expect(session.closeGracefully(1_000)).resolves.toEqual({ timedOut: false })
    expect(errors).toEqual([])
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
        cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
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
            words: [{ punctuated_word: 'Bonjour', start: 0.0, end: 0.4, speaker: 0, language: 'fr' }]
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

  it.each([
    { label: 'just below the cap', bufferedDelta: -1, shouldSend: true },
    { label: 'exactly at the cap', bufferedDelta: 0, shouldSend: true },
    { label: 'over the cap', bufferedDelta: 1, shouldSend: false }
  ])('enforces the outbound PCM cap when the buffered amount is $label', async ({ bufferedDelta, shouldSend }) => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: ErrorOnTerminateWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: ErrorOnTerminateWs }> }).tracks
    const you = tracks.get('you')!.ws
    const them = tracks.get('them')!.ws
    const samples = new Float32Array(4)
    const prospectiveBytes = samples.byteLength / 2
    you.bufferedAmount = 1024 * 1024 - prospectiveBytes + bufferedDelta

    session.pushFloat32('you', samples)

    expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(shouldSend ? 1 : 0)
    if (shouldSend) {
      expect(errors).toEqual([])
      session.close()
    } else {
      expect(errors).toEqual(['Cloud STT transcription stopped because the network send queue exceeded its limit.'])
      expect(you.terminateCalls).toBe(1)
      expect(them.terminateCalls).toBe(1)
      expect(you.readyState).toBe(MockWs.CLOSED)
      expect(them.readyState).toBe(MockWs.CLOSED)
    }
  })

  it.each([
    { label: 'non-finite', bufferedAmount: Number.NaN },
    { label: 'negative', bufferedAmount: -1 }
  ])('stops the session when the socket reports a $label buffered amount', async ({ bufferedAmount }) => {
    const errors: string[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {}, onError: (message) => errors.push(message) }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const you = tracks.get('you')!.ws
    const them = tracks.get('them')!.ws
    you.bufferedAmount = bufferedAmount

    session.pushFloat32('you', new Float32Array([0.2]))

    expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(0)
    expect(you.terminateCalls).toBe(1)
    expect(them.terminateCalls).toBe(1)
    expect(errors).toEqual(['Cloud STT transcription stopped because the network send queue exceeded its limit.'])
  })

  it('stops both tracks before overflow callbacks, emits one fixed error, and preserves finalized lines', async () => {
    const finals: unknown[] = []
    const errors: string[] = []
    let session!: CloudSttLiveSession
    session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: ErrorOnTerminateWs as unknown as typeof WebSocket
      },
      {
        onFinal: (line) => finals.push(line),
        onStatus: (status) => {
          if (status === 'closed') session.pushFloat32('them', new Float32Array([0.2]))
        },
        onError: (message) => {
          errors.push(message)
          session.pushFloat32('you', new Float32Array([0.2]))
          session.pushFloat32('them', new Float32Array([0.2]))
        }
      }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: ErrorOnTerminateWs }> }).tracks
    const you = tracks.get('you')!.ws
    const them = tracks.get('them')!.ws
    them.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: {
            alternatives: [
              { words: [{ punctuated_word: 'Already final.', start: 0, end: 0.2, speaker: 0, language: 'en' }] }
            ]
          }
        })
      )
    )
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', text: 'Already final.' })])

    const maxFrame = new Float32Array(16_000 * 30)
    session.pushFloat32('you', maxFrame)
    expect(you.bufferedAmount).toBe(960_000)
    expect(you.sent.filter(Buffer.isBuffer)).toHaveLength(1)
    expect(errors).toEqual([])
    const sentBeforeOverflow = [you.sent.length, them.sent.length]

    // A non-draining socket keeps the first maximum-size frame queued, so this second frame crosses 1 MiB.
    const nextFrame = new Float32Array(48_000)
    session.pushFloat32('you', nextFrame)

    expect(you.terminateCalls).toBe(1)
    expect(them.terminateCalls).toBe(1)
    expect(you.readyState).toBe(MockWs.CLOSED)
    expect(them.readyState).toBe(MockWs.CLOSED)
    expect([you.sent.length, them.sent.length]).toEqual(sentBeforeOverflow)
    expect(errors).toEqual(['Cloud STT transcription stopped because the network send queue exceeded its limit.'])
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', text: 'Already final.' })])

    them.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          channel: {
            alternatives: [
              { words: [{ punctuated_word: 'Late final.', start: 1, end: 1.2, speaker: 0, language: 'en' }] }
            ]
          }
        })
      )
    )
    session.pushFloat32('you', new Float32Array([0.2]))
    session.pushFloat32('them', new Float32Array([0.2]))
    expect([you.sent.length, them.sent.length]).toEqual(sentBeforeOverflow)
    expect(errors).toHaveLength(1)
    expect(finals).toHaveLength(1)
    await expect(session.closeGracefully(100)).resolves.toEqual({ timedOut: true })
  })

  it('normalizer → line mapping (unit, no WS): mic profile + remote cluster', () => {
    const norm = normalizeNova3ResultsMessage(
      {
        type: 'Results',
        is_final: true,
        channel: {
          alternatives: [
            {
              words: [{ punctuated_word: 'Salut', start: 0, end: 0.3, speaker: 1, language: 'fr' }]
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
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', name: 'Speaker 2', text: 'Goodbye' })])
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

  it('refuses a managed profile before any direct-token socket is opened', async () => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        managedProfile: true,
        cloudflareToken: 'synthetic-cf-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    const result = await session.start()
    expect(result).toMatchObject({ ok: false, code: 'MANAGED_DIRECT_TOKEN' })
    expect(TrackingMockWs.instances).toHaveLength(0)
    expect(session.resolvedIdentity).toBeNull()
  })

  it('records the resolved identity of a direct-token start and returns it from the module start', async () => {
    TrackingMockWs.reset()
    const result = await startCloudSttLive(
      {
        provider: 'cloudflare-nova3',
        managedProfile: false,
        cloudflareToken: 'synthetic-cf-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    expect(result).toEqual({
      ok: true,
      identity: {
        provider: 'cloudflare-nova3',
        transport: 'direct-token',
        account: 'cloudflare:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        model: '@cf/deepgram/nova-3'
      }
    })
    expect(JSON.stringify(result)).not.toContain('synthetic-cf-token')
    await stopCloudSttLive()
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

    await expect(second).resolves.toMatchObject({ ok: true, identity: { transport: 'direct-token' } })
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
                words: [{ punctuated_word: 'Done', start: 0, end: 0.4, speaker: 0, language: 'en' }]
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
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', name: 'Speaker 1', text: 'Done' })])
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
            alternatives: [{ words: [{ punctuated_word: 'Earlier.', start: 0, end: 0.2, speaker: 0, language: 'en' }] }]
          }
        })
      )
    )
    tracks.get('you')!.ws.close()
    tracks.get('them')!.ws.close()
    await expect(stopping).resolves.toEqual({ timedOut: true })
  })

  it('sends the Soniox config frame before held PCM and PCM pushed as the socket opens', async () => {
    PushAfterOpenWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: PushAfterOpenWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    PushAfterOpenWs.session = session
    const pending = session.start()
    session.pushFloat32('you', new Float32Array([0.25]))
    session.pushFloat32('them', new Float32Array([-0.25]))
    await expect(pending).resolves.toEqual({ ok: true })

    const you = PushAfterOpenWs.instances[0]!
    const them = PushAfterOpenWs.instances[1]!
    const pcmSamples = (ws: PushAfterOpenWs): number[] => {
      const out: number[] = []
      for (const item of ws.sent.slice(1)) {
        expect(Buffer.isBuffer(item)).toBe(true)
        const buf = item as Buffer
        for (let i = 0; i < buf.length; i += 2) out.push(buf.readInt16LE(i))
      }
      return out
    }
    expect(typeof you.sent[0]).toBe('string')
    expect(typeof them.sent[0]).toBe('string')
    expect(JSON.parse(you.sent[0] as string)).toMatchObject({
      api_key: 'test-key',
      audio_format: 'pcm_s16le',
      sample_rate: 16000,
      num_channels: 1,
      enable_speaker_diarization: false
    })
    expect(JSON.parse(them.sent[0] as string)).toMatchObject({
      api_key: 'test-key',
      enable_speaker_diarization: true
    })
    expect(pcmSamples(you)).toEqual([Math.round(0.25 * 0x7fff), Math.round(0.5 * 0x7fff)])
    expect(pcmSamples(them)).toEqual([Math.round(-0.25 * 0x8000), Math.round(0.75 * 0x7fff)])
    PushAfterOpenWs.reset()
    session.close()
  })

  it('builds the Soniox config from the language in effect when the socket opens', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        asrLanguage: 'auto',
        sonioxApiKey: 'test-key',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    const pending = session.start()
    session.updateLanguage('French', null)
    await expect(pending).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    for (const channel of ['you', 'them'] as const) {
      const config = JSON.parse(tracks.get(channel)!.ws.sent[0] as string) as { language_hints: string[] }
      expect(config.language_hints).toEqual(['fr'])
    }
    session.close()
  })

  it('fails the Soniox session immediately when the config frame cannot be sent', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: RejectConfigWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    const started = Date.now()
    const result = await session.start()
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(result).toEqual({ ok: false, error: 'synthetic config refusal', code: 'CONNECT' })
  })
})

describe('first partial transcript latency (G12)', () => {
  afterEach(() => setResponsivenessRecorderForTest(null))

  function nova(transcript: string, isFinal: boolean): Buffer {
    // A final needs word timings, like the provider sends them; an interim is just the running text.
    const alternative = isFinal
      ? { transcript, words: [{ punctuated_word: transcript, start: 0, end: 0.4, speaker: 0, language: 'fr' }] }
      : { transcript }
    return Buffer.from(JSON.stringify({ type: 'Results', is_final: isFinal, channel: { alternatives: [alternative] } }))
  }

  async function startSession(onFinal: () => void = () => {}) {
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    return { session, them: tracks.get('them')!.ws }
  }

  function recorder() {
    let t = 5_000
    const rec = createResponsivenessRecorder({
      identity: { platform: 'darwin', arch: 'arm64', appVersion: '0.0.0-test' },
      now: () => t
    })
    setResponsivenessRecorderForTest(rec)
    return { rec, advance: (ms: number) => void (t += ms) }
  }

  it('measures from the first PCM chunk sent to the first interim text, once', async () => {
    const { rec, advance } = recorder()
    const { session, them } = await startSession()
    them.emit('message', nova('too early', false)) // text before any audio was sent proves nothing
    session.pushFloat32('you', new Float32Array([0.1, -0.1]))
    advance(350)
    session.pushFloat32('you', new Float32Array([0.1, -0.1]))
    advance(150)
    them.emit('message', nova('bon', false))
    advance(900)
    them.emit('message', nova('bonjour', false))
    expect(rec.snapshot().latencies.first_partial_ms).toEqual([500])
    session.close()
  })

  it('counts a first final as the first text when no interim came before it', async () => {
    const { rec, advance } = recorder()
    const { session, them } = await startSession()
    session.pushFloat32('you', new Float32Array([0.1]))
    advance(700)
    them.emit('message', nova('bonjour', true))
    expect(rec.snapshot().latencies.first_partial_ms).toEqual([700])
    session.close()
  })

  it('records nothing for audio that never produced text, and each session measures on its own', async () => {
    const { rec, advance } = recorder()
    const first = await startSession()
    first.session.pushFloat32('you', new Float32Array([0.1]))
    first.session.close()
    expect(rec.snapshot().latencies).toEqual({})
    const second = await startSession()
    second.session.pushFloat32('you', new Float32Array([0.1]))
    advance(200)
    second.them.emit('message', nova('hello', false))
    expect(rec.snapshot().latencies.first_partial_ms).toEqual([200])
    second.session.close()
  })

  it('keeps carrying the transcript when the recorder faults', async () => {
    const finals: unknown[] = []
    setResponsivenessRecorderForTest({
      beginSpan() {
        throw new Error('synthetic recorder fault')
      }
    } as never)
    const { session, them } = await startSession(() => finals.push('final'))
    session.pushFloat32('you', new Float32Array([0.1]))
    them.emit('message', nova('bonjour', true))
    expect(finals).toEqual(['final'])
    session.close()
  })
})
