import { describe, expect, it, vi } from 'vitest'
import type { CloudSttLiveHandlers, CloudSttLiveStartOpts, CloudSttLiveStopResult } from './live-session'
import { createCloudSttIpcLifecycle, type CloudSttIpcOwnerShape } from './ipc-lifecycle'

type Owner = CloudSttIpcOwnerShape & { generation: number }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function harness() {
  let owner: Owner | null = null
  const finals: string[] = []
  let generation = 0
  const sessions: Array<{ opts: CloudSttLiveStartOpts; handlers: CloudSttLiveHandlers }> = []
  const stops: Array<{ graceful?: boolean } | undefined> = []
  let releaseGraceful: (result: CloudSttLiveStopResult) => void = () => {}
  const life = createCloudSttIpcLifecycle<Owner>({
    getOwner: () => owner,
    setOwner: (next) => {
      owner = next
    },
    startLive: (opts, handlers) => {
      sessions.push({ opts, handlers })
      handlers.onStatus?.('open')
      return Promise.resolve({ ok: true as const })
    },
    stopLive: (opts) => {
      stops.push(opts)
      if (opts?.graceful) {
        return new Promise((resolve) => {
          releaseGraceful = resolve
        })
      }
      return Promise.resolve({ timedOut: false })
    }
  })
  const start = (webContentsId: number, captureId?: string) =>
    life.start({
      createOwner: () => ({ webContentsId, generation: ++generation, captureId }),
      isCurrent: (candidate) => owner === candidate,
      liveOpts: () => ({ provider: 'cloudflare-nova3', captureId }),
      handlers: (isCurrent) => ({
        onFinal: () => {
          if (!isCurrent()) return
          finals.push(`final:${webContentsId}`)
        },
        onError: (message) => {
          if (isCurrent()) finals.push(`error:${webContentsId}:${message}`)
        }
      }),
      stale: () => ({ ok: false as const, error: 'replaced', code: 'STALE' })
    })
  return {
    life,
    start,
    sessions,
    finals,
    stops,
    get owner() {
      return owner
    },
    releaseStop: () => releaseGraceful({ timedOut: false })
  }
}

describe('cloud speech IPC lifecycle', () => {
  it('keeps a flushing session’s finals with its owner while the next start waits', async () => {
    const h = harness()
    const first = h.start(1, 'cap-a')
    await vi.waitFor(() => expect(h.sessions).toHaveLength(1))
    const stopping = h.life.stop(h.owner!, false)
    const second = h.start(2, 'cap-b')
    h.sessions[0].handlers.onFinal?.({ text: 'tail' } as never)
    expect(h.finals).toEqual(['final:1'])
    expect(h.owner?.webContentsId).toBe(1)
    h.releaseStop()
    await stopping
    await second
    expect(h.owner?.webContentsId).toBe(2)
    expect(h.sessions).toHaveLength(2)
  })

  it('a stop for the waiting start cancels it and leaves the flushing owner', async () => {
    const h = harness()
    const first = h.start(1, 'cap-a')
    await vi.waitFor(() => expect(h.sessions).toHaveLength(1))
    const stopping = h.life.stop(h.owner!, false)
    const second = h.start(2, 'cap-b')
    expect(h.life.cancelWaitingStart(2, 'cap-b')).toBe(true)
    h.releaseStop()
    await stopping
    await expect(second).resolves.toMatchObject({ ok: false, code: 'STALE' })
    await first
    expect(h.sessions).toHaveLength(1)
    expect(h.owner).toBeNull()
  })

  it('invalidate during a wait returns stale and clears the owner', async () => {
    const h = harness()
    const first = h.start(1, 'cap-a')
    await vi.waitFor(() => expect(h.sessions).toHaveLength(1))
    const stopping = h.life.stop(h.owner!, false)
    const second = h.start(2, 'cap-b')
    h.life.invalidate()
    h.releaseStop()
    await stopping
    await expect(second).resolves.toMatchObject({ ok: false, code: 'STALE' })
    await first
    expect(h.owner).toBeNull()
  })

  it('a failed start clears the owner it just took', async () => {
    let owner: Owner | null = null
    const life = createCloudSttIpcLifecycle<Owner>({
      getOwner: () => owner,
      setOwner: (next) => {
        owner = next
      },
      startLive: async () => ({ ok: false, error: 'down', code: 'CONNECT' }),
      stopLive: async () => ({ timedOut: false })
    })
    const result = await life.start({
      createOwner: () => ({ webContentsId: 4, generation: 1 }),
      isCurrent: (candidate) => owner === candidate,
      liveOpts: () => ({ provider: 'cloudflare-nova3' }),
      handlers: () => ({ onFinal: () => undefined }),
      stale: () => ({ ok: false, error: 'replaced', code: 'STALE' })
    })
    expect(result).toMatchObject({ ok: false, code: 'CONNECT' })
    expect(owner).toBeNull()
  })

  it('a replaced session closing does not clear the newer owner', async () => {
    const h = harness()
    const first = h.start(1, 'cap-a')
    await vi.waitFor(() => expect(h.sessions).toHaveLength(1))
    await first
    const stopping = h.life.stop(h.owner!, true)
    await stopping
    const second = h.start(2, 'cap-b')
    await second
    h.sessions[0].handlers.onStatus?.('closed')
    expect(h.owner?.webContentsId).toBe(2)
  })

  it('a closed session clears only its own owner', async () => {
    const h = harness()
    const first = h.start(1, 'cap-a')
    await vi.waitFor(() => expect(h.sessions).toHaveLength(1))
    await first
    h.sessions[0].handlers.onStatus?.('open')
    const stopping = h.life.stop(h.owner!, true)
    h.releaseStop()
    await stopping
    h.sessions[0].handlers.onStatus?.('closed')
    expect(h.owner).toBeNull()
  })

  it('reports a queue overflow before the session is closed', async () => {
    const order: string[] = []
    const { CloudSttLiveSession } = await import('./live-session')
    const { EventEmitter } = await import('node:events')
    class Ws extends EventEmitter {
      static OPEN = 1
      static CONNECTING = 0
      readyState = Ws.CONNECTING
      bufferedAmount = 2_000_000
      constructor(_url: string) {
        super()
        queueMicrotask(() => {
          this.readyState = Ws.OPEN
          this.emit('open')
        })
      }
      send(): void {}
      close(): void {
        this.readyState = 3
        this.emit('close')
      }
      terminate(): void {
        this.close()
      }
    }
    const session = new CloudSttLiveSession(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: 'test-token',
        cloudflareAccountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        gatewayId: 'default',
        WebSocketImpl: Ws as never
      },
      {
        onFinal: () => undefined,
        onError: () => order.push('error'),
        onStatus: (status) => {
          if (status === 'closed') order.push('closed')
        }
      }
    )
    await expect(session.start()).resolves.toEqual({ ok: true })
    session.pushFloat32('you', new Float32Array([0.2]))
    expect(order).toEqual(['error', 'closed'])
  })
})
