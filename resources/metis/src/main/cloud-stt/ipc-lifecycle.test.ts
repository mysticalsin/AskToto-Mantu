import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { createCloudSttIpcLifecycle } from './ipc-lifecycle'
import { pushCloudSttPcm, startCloudSttLive, stopCloudSttLive } from './live-session'

class MockWs extends EventEmitter {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances: MockWs[] = []
  readyState = MockWs.CONNECTING
  bufferedAmount = 0
  sent: unknown[] = []
  constructor(
    _url: string,
    readonly opts?: unknown
  ) {
    super()
    MockWs.instances.push(this)
    queueMicrotask(() => {
      this.readyState = MockWs.OPEN
      this.emit('open')
    })
  }
  send(data: unknown): void {
    this.sent.push(data)
    // A non-draining socket keeps every queued PCM byte, which is how the outbound queue overflows.
    if (Buffer.isBuffer(data)) this.bufferedAmount += data.byteLength
  }
  close(): void {
    this.readyState = MockWs.CLOSED
    this.emit('close')
  }
  terminate(): void {
    this.close()
  }
}

type Owner = { id: string; webContentsId: number; captureId?: string }
type Overrides = { cloudflareToken?: string }

function harness(startLive: typeof startCloudSttLive = startCloudSttLive) {
  let current: Owner | null = null
  const lifecycle = createCloudSttIpcLifecycle<Owner>({
    getOwner: () => current,
    setOwner: (owner) => {
      current = owner
    },
    startLive,
    stopLive: stopCloudSttLive
  })
  const invalidate = (): void => lifecycle.invalidate()
  const delivered: Record<string, string[]> = {}
  const start = (id: string, liveOverrides: Overrides | (() => Overrides) = {}, captureId?: string) => {
    delivered[id] = []
    return lifecycle.start({
      createOwner: () => ({ id, webContentsId: 1, captureId }),
      isCurrent: (candidate) => current === candidate,
      stale: () => ({ ok: false as const, error: 'replaced', code: 'STALE' }),
      liveOpts: () => ({
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: MockWs as unknown as typeof WebSocket,
        ...(typeof liveOverrides === 'function' ? liveOverrides() : liveOverrides)
      }),
      handlers: (isCurrent) => ({
        onFinal: (line) => {
          if (isCurrent()) delivered[id].push(line.text)
        },
        onError: (message) => {
          if (isCurrent()) delivered[id].push(`error:${message}`)
        }
      })
    })
  }
  return { lifecycle, start, invalidate, delivered, owner: () => current?.id ?? null, ownerObject: () => current }
}

function finalResults(text: string): Buffer {
  return Buffer.from(
    JSON.stringify({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [{ words: [{ punctuated_word: text, start: 0, end: 0.4, speaker: 0, language: 'en' }] }]
      }
    })
  )
}

function authHeader(ws: MockWs): string {
  return (ws.opts as { headers: Record<string, string> }).headers['cf-aig-authorization']
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

afterEach(async () => {
  await stopCloudSttLive()
  MockWs.instances = []
})

describe('cloud STT IPC lifecycle: stop then start', () => {
  it('delivers the flushing session tail to its owner and reports a clean stop when a start arrives mid-flush', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    const ownerA = h.ownerObject()!
    const [you, them] = MockWs.instances

    const stopping = h.lifecycle.stop(ownerA, false)
    await flush()
    const starting = h.start('B')
    await flush()

    // The provider flushes its tail after the new start already arrived.
    them.emit('message', finalResults('Tail.'))
    you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    you.close()
    them.close()

    await expect(stopping).resolves.toEqual({ timedOut: false })
    expect(h.delivered.A).toEqual(['Tail.'])
    await expect(starting).resolves.toMatchObject({ ok: true })
    expect(h.owner()).toBe('B')
  })

  it('cancels a start that is waiting for the previous flush when its own stop arrives', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    const [you, them] = MockWs.instances
    const stopping = h.lifecycle.stop(h.ownerObject()!, false)
    await flush()
    const starting = h.start('B', {}, 'cap-B')
    await flush()

    // Only the waiting start's own renderer and capture can cancel it.
    expect(h.lifecycle.cancelWaitingStart(2, 'cap-B')).toBe(false)
    expect(h.lifecycle.cancelWaitingStart(1, 'cap-other')).toBe(false)
    expect(h.lifecycle.cancelWaitingStart(1, 'cap-B')).toBe(true)

    you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    you.close()
    them.close()
    await expect(stopping).resolves.toEqual({ timedOut: false })
    await expect(starting).resolves.toMatchObject({ ok: false, code: 'STALE' })
    // No socket was opened for B, and nothing is left owning the "active" signal.
    expect(MockWs.instances).toHaveLength(2)
    expect(h.owner()).toBeNull()
  })

  it('returns stale for a start that was waiting when its renderer was invalidated', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    void h.lifecycle.stop(h.ownerObject()!, false)
    await flush()
    const starting = h.start('B')
    await flush()

    h.invalidate()

    await expect(starting).resolves.toMatchObject({ ok: false, code: 'STALE' })
    expect(MockWs.instances).toHaveLength(2)
    expect(h.owner()).toBeNull()
  })

  it('returns stale for a start that was waiting when a force stop hard-closed the session', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    const ownerA = h.ownerObject()!
    void h.lifecycle.stop(ownerA, false)
    await flush()
    const starting = h.start('B')
    await flush()

    await h.lifecycle.stop(ownerA, true)

    await expect(starting).resolves.toMatchObject({ ok: false, code: 'STALE' })
    expect(MockWs.instances).toHaveLength(2)
    expect(h.owner()).toBeNull()
  })

  it('lets a waiting start proceed once the flush times out', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    vi.useFakeTimers()
    try {
      const stopping = h.lifecycle.stop(h.ownerObject()!, false)
      await flush()
      const starting = h.start('B')
      await flush()
      expect(MockWs.instances).toHaveLength(2)

      // The provider never answers CloseStream: the 5 s ceiling ends the flush as timed out.
      await vi.advanceTimersByTimeAsync(5_000)

      await expect(stopping).resolves.toEqual({ timedOut: true })
      await expect(starting).resolves.toMatchObject({ ok: true })
      expect(h.owner()).toBe('B')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the next session with options resolved after the flush', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    const [you, them] = MockWs.instances
    const stopping = h.lifecycle.stop(h.ownerObject()!, false)
    let token = 'request-time'
    const starting = h.start('B', () => ({ cloudflareToken: token }))
    await flush()

    // The credential changes while the previous session is still flushing its tail.
    token = 'post-flush'
    you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    you.close()
    them.close()

    await expect(stopping).resolves.toEqual({ timedOut: false })
    await expect(starting).resolves.toMatchObject({ ok: true })
    // Both of the new session's sockets authenticate with the credential read after the flush.
    expect(MockWs.instances.slice(2).map(authHeader)).toEqual(['Bearer post-flush', 'Bearer post-flush'])
  })

  it('the newer of two waiting starts wins and the older returns stale', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    const [you, them] = MockWs.instances
    void h.lifecycle.stop(h.ownerObject()!, false)
    const starting1 = h.start('B')
    await flush()
    const starting2 = h.start('C', { cloudflareToken: 'c-token' })
    await flush()

    you.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    them.emit('message', Buffer.from(JSON.stringify({ type: 'Metadata' })))
    you.close()
    them.close()

    await expect(starting1).resolves.toMatchObject({ ok: false, code: 'STALE' })
    await expect(starting2).resolves.toMatchObject({ ok: true })
    expect(h.owner()).toBe('C')
    // No socket was opened for B: the only new sockets are C's, with C's credential.
    expect(MockWs.instances).toHaveLength(4)
    expect(MockWs.instances.slice(2).map(authHeader)).toEqual(['Bearer c-token', 'Bearer c-token'])
  })
})

describe('cloud STT IPC lifecycle: session that dies on its own', () => {
  it('clears ownership when the outbound queue overflows', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    expect(h.owner()).toBe('A')

    pushCloudSttPcm('you', new Float32Array(16_000 * 30))
    pushCloudSttPcm('you', new Float32Array(48_000))

    // The error still reaches the renderer as the current owner, then the owner is cleared.
    expect(h.delivered.A).toEqual([
      'error:Cloud STT transcription stopped because the network send queue exceeded its limit.'
    ])
    expect(h.owner()).toBeNull()
  })

  it('clears ownership when a start fails and when a stop completes', async () => {
    const h = harness()
    await expect(h.start('A', { cloudflareToken: '' })).resolves.toMatchObject({ ok: false })
    expect(h.owner()).toBeNull()

    await expect(h.start('B')).resolves.toMatchObject({ ok: true })
    const ownerB = h.ownerObject()!
    await expect(h.lifecycle.stop(ownerB, true)).resolves.toEqual({ timedOut: false })
    expect(h.owner()).toBeNull()
  })

  it('never lets a replaced session close clear the newer owner', async () => {
    const h = harness()
    await expect(h.start('A')).resolves.toMatchObject({ ok: true })
    await expect(h.start('B')).resolves.toMatchObject({ ok: true })
    expect(h.owner()).toBe('B')

    // Session A was closed by the replacement; B stays owned and keeps receiving.
    const bThem = MockWs.instances[3]
    bThem.emit('message', finalResults('Fresh.'))
    expect(h.delivered.B).toEqual(['Fresh.'])
    expect(h.owner()).toBe('B')
  })

  it('reports a session that opened and closed before the start resolved as closed, not replaced', async () => {
    const h = harness(async (_opts, handlers) => {
      handlers.onStatus?.('open')
      handlers.onStatus?.('closed')
      return { ok: true }
    })
    await expect(h.start('A')).resolves.toMatchObject({ ok: false, code: 'CLOSED' })
    expect(h.owner()).toBeNull()
  })
})
