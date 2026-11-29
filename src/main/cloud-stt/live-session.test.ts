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
    if (data === '') throw new Error('synthetic close-frame failure')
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

describe('CloudSttLiveSession', () => {
  it.each([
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
      const finalMessage = { tokens: [{ text: 'Preserved', is_final: true, start_ms: 0, end_ms: 200 }] }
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: (line) => finals.push(line), onError: (message) => errors.push(message) }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    const [you, them] = TrackingMockWs.instances
    you.emit(
      'message',
      Buffer.from(JSON.stringify({ tokens: [{ text: 'Preserved', is_final: true, start_ms: 0, end_ms: 200 }] }))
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
      provider: 'soniox' as const,
      asrLanguage: 'English',
      sonioxApiKey: 'tok',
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
        expect(TrackingMockWs.instances).toHaveLength(2)

        session.updateLanguage('Spanish', null)
        for (let i = 0; i < 20; i++) await Promise.resolve()
        const open = TrackingMockWs.instances.filter((ws) => ws.readyState === MockWs.OPEN)
        expect(open).toHaveLength(2)
        const you = open.find((ws) => {
          const start = JSON.parse(String(ws.sent[0])) as { enable_speaker_diarization?: boolean }
          return start.enable_speaker_diarization === false
        })
        const them = open.find((ws) => {
          const start = JSON.parse(String(ws.sent[0])) as { enable_speaker_diarization?: boolean }
          return start.enable_speaker_diarization === true
        })
        if (!you || !them) throw new Error('language retarget did not reopen both tracks')
        expect(JSON.parse(String(them.sent[0])).language_hints).toContain('es')

        them.close()
        expect(infos).toEqual([{ channel: 'them', recovering: true }])

        await vi.advanceTimersByTimeAsync(1_000)

        const reopened = TrackingMockWs.instances.at(-1)
        if (!reopened) throw new Error('reconnect did not open a socket')
        const reopenedStart = JSON.parse(String(reopened.sent[0])) as {
          language_hints: string[]
          enable_speaker_diarization: boolean
        }
        expect(reopenedStart.language_hints).toContain('es')
        expect(reopenedStart.enable_speaker_diarization).toBe(true)
        expect(events).toEqual([expect.stringContaining('error:'), 'recovered:them'])
        expect(you.readyState).toBe(MockWs.OPEN)

        session.pushFloat32('them', new Float32Array([0.1]))
        expect(reopened.sent.filter(Buffer.isBuffer)).toHaveLength(1)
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

  it('returns an honest CREDENTIALS error without opening sockets when the Soniox key is missing', async () => {
    const onFinal = vi.fn()
    const session = new CloudSttLiveSession(
      { provider: 'soniox', sonioxApiKey: '', WebSocketImpl: MockWs as unknown as typeof WebSocket },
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

  it('refuses Nova-3 (direct Cloudflare path retired) with DIRECT_RETIRED and opens no socket', async () => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    const r = await session.start()
    expect(r).toMatchObject({ ok: false, code: 'DIRECT_RETIRED' })
    expect(TrackingMockWs.instances).toHaveLength(0)
    expect(session.resolvedIdentity).toBeNull()
  })

  it('opens the Soniox WS without any Cloudflare header and streams PCM; maps finals to lines', async () => {
    const finals: unknown[] = []
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        asrLanguage: 'French',
        profile: { name: 'Tony' },
        sonioxApiKey: 'tok',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: (l) => finals.push(l) }
    )
    const r = await session.start()
    expect(r).toEqual({ ok: true })

    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const them = tracks.get('them')!
    expect(them.ws.opts).toBeUndefined()
    expect(them.ws.url).toBe('wss://stt-rt.soniox.com/transcribe-websocket')
    const sonioxMsg = {
      tokens: [{ text: 'Bonjour', is_final: true, start_ms: 0, end_ms: 400, speaker: '0', language: 'fr' }]
    }
    them.ws.emit('message', Buffer.from(JSON.stringify(sonioxMsg)))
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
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
          tokens: [{ text: 'Already final.', is_final: true, start_ms: 0, end_ms: 200, speaker: '0', language: 'en' }]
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
          tokens: [{ text: 'Late final.', is_final: true, start_ms: 1000, end_ms: 1200, speaker: '0', language: 'en' }]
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

  it('refuses Soniox WebSocket egress outside an explicit managed allowlist', async () => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        egressAllowlist: [],
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toMatchObject({ ok: false, code: 'EGRESS' })
    expect(TrackingMockWs.instances).toHaveLength(0)
  })

  it('opens only a Soniox host explicitly allowed by managed egress policy', async () => {
    TrackingMockWs.reset()
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        egressAllowlist: ['stt-rt.soniox.com'],
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: FailingCloseFrameWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    await expect(session.closeGracefully(1_000)).resolves.toEqual({ timedOut: true })
  })

  it('records the resolved identity of a Soniox start and returns it from the module start', async () => {
    TrackingMockWs.reset()
    const result = await startCloudSttLive(
      {
        provider: 'soniox',
        sonioxApiKey: 'synthetic-soniox-key',
        WebSocketImpl: TrackingMockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )
    expect(result).toEqual({
      ok: true,
      identity: { provider: 'soniox', transport: 'direct-token', account: 'soniox-key', model: null }
    })
    expect(JSON.stringify(result)).not.toContain('synthetic-soniox-key')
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
        provider: 'soniox',
        sonioxApiKey: 'test-key',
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
          tokens: [{ text: 'New session', is_final: true, start_ms: 0, end_ms: 400, speaker: '0', language: 'en' }]
        })
      )
    )
    expect(finals).toEqual([expect.objectContaining({ speaker: 'them', text: 'New session' })])

    await expect(stopCloudSttLive()).resolves.toEqual({ timedOut: false })
  })

  it('reports incomplete when Soniox closes without terminal provider evidence', async () => {
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
        WebSocketImpl: MockWs as unknown as typeof WebSocket
      },
      { onFinal: () => {} }
    )

    await expect(session.start()).resolves.toEqual({ ok: true })
    const tracks = (session as unknown as { tracks: Map<string, { ws: MockWs }> }).tracks
    const stopping = session.closeGracefully(1_000)
    // A finalized utterance may have been queued before the end frame. It is not completion evidence for
    // the full stream (no `finished`), so a later bare close must still surface as incomplete.
    tracks.get('them')!.ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          tokens: [{ text: 'Earlier.', is_final: true, start_ms: 0, end_ms: 200, speaker: '0', language: 'en' }]
        })
      )
    )
    tracks.get('you')!.ws.close()
    tracks.get('them')!.ws.close()
    await expect(stopping).resolves.toEqual({ timedOut: true })
  })
})

describe('first partial transcript latency (G12)', () => {
  afterEach(() => setResponsivenessRecorderForTest(null))

  function nova(text: string, isFinal: boolean): Buffer {
    // A Soniox token frame: non-final tokens are the running interim text.
    return Buffer.from(
      JSON.stringify({ tokens: [{ text, is_final: isFinal, start_ms: 0, end_ms: 400, speaker: '0', language: 'fr' }] })
    )
  }

  async function startSession(onFinal: () => void = () => {}) {
    const session = new CloudSttLiveSession(
      {
        provider: 'soniox',
        sonioxApiKey: 'test-key',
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
