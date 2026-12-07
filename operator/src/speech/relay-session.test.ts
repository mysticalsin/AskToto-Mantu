import { describe, expect, it, vi } from 'vitest'
import { hmacHex } from '../hmac'
import { createSpeechStreamBudget } from './limits'
import { holdSocketEvents, SpeechSessionDurableObject } from './relay-session'

function state() {
  return {
    storage: {
      async get() {
        return undefined
      },
      async put() {},
      async setAlarm() {},
      async getAlarm() {
        return null
      }
    },
    async blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
      return callback()
    }
  }
}

function bindTestStream(
  object: SpeechSessionDurableObject,
  shared: Record<string, unknown>,
  client: WebSocket,
  upstream: WebSocket
): { attachment(socket: WebSocket): Record<string, unknown> | null } {
  const internals = object as unknown as {
    liveStreams: Map<string, Record<string, unknown>>
    bindSocket(socket: WebSocket, streamId: string, role: 'client' | 'upstream'): void
    attachment(socket: WebSocket): Record<string, unknown> | null
  }
  internals.liveStreams.set(String(shared.streamId), shared)
  internals.bindSocket(client, String(shared.streamId), 'client')
  internals.bindSocket(upstream, String(shared.streamId), 'upstream')
  return internals
}

function fakeSocket() {
  return {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  } as unknown as WebSocket & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }
}

const CLOSE_BATCH_OK = [
  { success: true, meta: { changes: 1 } },
  { success: true, meta: { changes: 1 } },
  { success: true, meta: { changes: 1 } }
]

function closeRetryStream(streamId: string, now: number): Record<string, unknown> {
  return {
    streamId,
    sessionId: `session-${streamId}`,
    routeEvidenceId: 'evidence-1',
    captureGeneration: 1,
    streamEpoch: 1,
    track: 'microphone' as const,
    deadlineAt: now + 30_000,
    authorizedUntil: now + 10_000,
    budget: createSpeechStreamBudget(now, now + 30_000),
    finishQueued: false,
    finishRequested: false,
    finishRequestedAt: null,
    audioDrained: false,
    providerCompleteAt: null,
    upstreamErrorObserved: false,
    stopRequested: false,
    stopReason: null,
    stopDeadlineAt: null,
    closeControlSent: false,
    upstreamCloseRequested: false,
    closeConfirmed: false,
    lastSequence: 0,
    segmentStartMs: -1,
    segmentIndex: 0,
    segmentRevision: 0,
    segmentStates: new Map()
  }
}

function closeRetryDb(batch: ReturnType<typeof vi.fn>) {
  return {
    prepare: () => ({
      bind() {
        return this
      },
      async run() {
        return { success: true, meta: { changes: 1 } }
      }
    }),
    batch
  }
}

/** Durable Object storage with alarms and prefix listing, as the close-retry queue uses it. */
function fakeAlarmStorage() {
  const stored = new Map<string, unknown>()
  const storage = {
    alarmAt: null as number | null,
    async get<T>(key: string) {
      return structuredClone(stored.get(key)) as T | undefined
    },
    async put(key: string, value: unknown) {
      stored.set(key, structuredClone(value))
    },
    async delete(key: string) {
      return stored.delete(key)
    },
    async list<T>({ prefix }: { prefix: string }) {
      return new Map(
        Array.from(stored.entries())
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key, structuredClone(value) as T])
      )
    },
    async setAlarm(time: number) {
      storage.alarmAt = time
    },
    async getAlarm() {
      return storage.alarmAt
    }
  }
  return { storage, stored }
}

function eventSocket() {
  const listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>()
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      const registered = listeners.get(type) ?? new Set()
      registered.add(listener)
      listeners.set(type, registered)
    }),
    removeEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      listeners.get(type)?.delete(listener)
    })
  }
  return {
    socket: socket as unknown as WebSocket & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const listener of listeners.get(type) ?? []) listener(event)
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('speech session Durable Object internal boundary', () => {
  it('rejects unsigned and stale internal commands before any upstream call', async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 101 }))
    const secret = 'synthetic-internal-secret'
    const object = new SpeechSessionDurableObject(state(), {
      OPERATOR_INGEST_SECRET: secret,
      SPEECH_UPSTREAM_FETCH: upstream as typeof fetch
    } as never)
    const unsigned = await object.fetch(
      new Request('https://speech-session.internal/open', {
        method: 'POST',
        body: JSON.stringify({ operation: 'open-track' })
      })
    )
    expect(unsigned.status).toBe(401)
    const body = '{}'
    const staleTs = String(Date.now() - 60_000)
    const stale = await object.fetch(
      new Request('https://speech-session.internal/open', {
        method: 'POST',
        body,
        headers: {
          'x-metis-speech-internal-ts': staleTs,
          'x-metis-speech-internal-sig': await hmacHex(secret, `${staleTs}\n${body}`)
        }
      })
    )
    expect(stale.status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('rejects a correctly signed command with an unknown operation before using D1 or transport', async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 101 }))
    const secret = 'synthetic-internal-secret'
    const object = new SpeechSessionDurableObject(state(), {
      OPERATOR_INGEST_SECRET: secret,
      SPEECH_UPSTREAM_FETCH: upstream as typeof fetch
    } as never)
    const body = JSON.stringify({ operation: 'unknown' })
    const ts = String(Date.now())
    const response = await object.fetch(
      new Request('https://speech-session.internal/other', {
        method: 'POST',
        body,
        headers: {
          'x-metis-speech-internal-ts': ts,
          'x-metis-speech-internal-sig': await hmacHex(secret, `${ts}\n${body}`)
        }
      })
    )
    expect(response.status).toBe(404)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('keeps client and provider roles separate while forwarding results and settles only on provider close', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-1',
      sessionId: 'session-1',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: now + 10_000,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: false,
      finishRequestedAt: null,
      audioDrained: false,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: null,
      stopDeadlineAt: null,
      closeControlSent: false,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const client = fakeSocket()
    const upstream = fakeSocket()
    const batch = vi.fn(async () => [
      { success: true, meta: { changes: 1 } },
      { success: true, meta: { changes: 1 } },
      { success: true, meta: { changes: 1 } }
    ])
    const db = {
      prepare: () => ({
        bind() {
          return this
        },
        async run() {
          return { success: true, meta: { changes: 1 } }
        }
      }),
      batch
    }
    const objectState = state()
    const object = new SpeechSessionDurableObject(objectState as never, { DB: db } as never)
    const internals = bindTestStream(object, common, client, upstream)

    await object.webSocketMessage(
      upstream,
      JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: false,
        channel: { alternatives: [{ transcript: 'hel' }] }
      })
    )
    await object.webSocketMessage(
      upstream,
      JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: true,
        channel: { alternatives: [{ transcript: 'hello' }] }
      })
    )
    await object.webSocketMessage(
      upstream,
      JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: true,
        channel: { alternatives: [{ transcript: 'changed after final' }] }
      })
    )
    expect(client.send).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'transcript',
        protocolVersion: 1,
        sessionId: 'session-1',
        captureGeneration: 1,
        track: 'microphone',
        streamEpoch: 1,
        sequence: 2,
        segmentIndex: 1,
        revision: 2,
        text: 'hello',
        startMs: 0,
        endMs: 200,
        final: true
      })
    )
    expect(internals.attachment(client)?.role).toBe('client')
    expect(internals.attachment(upstream)?.role).toBe('upstream')
    expect(batch).not.toHaveBeenCalled()

    await Promise.all([
      object.webSocketMessage(
        upstream,
        JSON.stringify({
          type: 'Results',
          start: 0.2,
          duration: 0.2,
          is_final: true,
          channel: { alternatives: [{ transcript: 'world' }] }
        })
      ),
      object.webSocketMessage(
        upstream,
        JSON.stringify({
          type: 'Results',
          start: 0.4,
          duration: 0.2,
          is_final: true,
          channel: { alternatives: [{ transcript: 'again' }] }
        })
      )
    ])
    const transcriptFrames = client.send.mock.calls
      .map(([value]) => (typeof value === 'string' ? JSON.parse(value) : null))
      .filter((value) => value?.type === 'transcript')
    expect(transcriptFrames.map((value) => value.sequence)).toEqual([1, 2, 3, 4])
    expect(transcriptFrames.map((value) => value.segmentIndex)).toEqual([1, 1, 2, 3])
    expect(transcriptFrames.map((value) => value.revision)).toEqual([1, 2, 1, 1])
    expect(transcriptFrames.map((value) => value.text)).toEqual(['hel', 'hello', 'world', 'again'])

    await object.webSocketMessage(client, '{"type":"finish"}')
    expect(upstream.send).toHaveBeenCalledWith('{"type":"CloseStream"}')
    expect(client.close).not.toHaveBeenCalled()
    await object.webSocketMessage(upstream, JSON.stringify({ type: 'Metadata' }))
    expect(client.send).toHaveBeenCalledTimes(4)
    expect(client.close).not.toHaveBeenCalled()

    await object.webSocketClose(upstream, 1000, '', true)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(client.send).toHaveBeenLastCalledWith(
      JSON.stringify({
        type: 'terminal',
        protocolVersion: 1,
        sessionId: 'session-1',
        captureGeneration: 1,
        track: 'microphone',
        streamEpoch: 1,
        lastSequence: 4,
        closeConfirmed: true,
        tail: 'complete',
        reason: 'normal'
      })
    )
    expect(client.close).toHaveBeenCalled()
    expect(upstream.close).toHaveBeenCalled()
  })

  it('drains admitted provider completion before a late transport error after clean close', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-close-error-order',
      sessionId: 'session-close-error-order',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: now + 10_000,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: false,
      finishRequestedAt: null,
      audioDrained: false,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: null,
      stopDeadlineAt: null,
      closeControlSent: false,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const clientSocket = eventSocket()
    const upstreamSocket = eventSocket()
    const finalWriteEntered = deferred<void>()
    const releaseFinalWrite = deferred<void>()
    const counterWrites: Array<{ query: string; values: unknown[] }> = []
    const batchWrites: Array<Array<{ query: string; values: unknown[] }>> = []
    const db = {
      prepare(query: string) {
        return {
          bind(...values: unknown[]) {
            return {
              query,
              values,
              async run() {
                counterWrites.push({ query, values })
                if (query.includes('output_bytes = ?')) {
                  finalWriteEntered.resolve()
                  await releaseFinalWrite.promise
                }
                return { success: true, meta: { changes: 1 } }
              }
            }
          }
        }
      },
      async batch(statements: Array<{ query: string; values: unknown[] }>) {
        batchWrites.push(statements)
        return [
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } }
        ]
      }
    }
    const object = new SpeechSessionDurableObject(state() as never, { DB: db } as never)
    bindTestStream(object, common, clientSocket.socket, upstreamSocket.socket)
    const privateObject = object as unknown as { streamTails: Map<string, Promise<void>> }

    await object.webSocketMessage(clientSocket.socket, '{"type":"finish"}')
    expect(common.finishRequested).toBe(true)
    expect(upstreamSocket.socket.send).toHaveBeenCalledWith('{"type":"CloseStream"}')

    upstreamSocket.dispatch('message', {
      data: JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: true,
        channel: { alternatives: [{ transcript: 'final result' }] }
      })
    })
    await finalWriteEntered.promise

    // These callbacks occur in one turn while the final result's D1 counter write is pending.
    upstreamSocket.dispatch('message', { data: JSON.stringify({ type: 'Metadata' }) })
    upstreamSocket.dispatch('close', { code: 1000, reason: '', wasClean: true })
    upstreamSocket.dispatch('error', {})
    releaseFinalWrite.resolve()

    const tail = privateObject.streamTails.get(common.streamId)
    if (tail) await tail

    const messages = clientSocket.socket.send.mock.calls.map(([value]) => JSON.parse(String(value)))
    expect(messages.map((message) => message.type)).toEqual(['transcript', 'terminal'])
    expect(messages[0]).toMatchObject({ sequence: 1, revision: 1, final: true, text: 'final result' })
    expect(messages[1]).toMatchObject({
      lastSequence: 1,
      closeConfirmed: true,
      tail: 'complete',
      reason: 'normal'
    })
    expect(counterWrites.some(({ query }) => query.includes('provider_complete_at = COALESCE'))).toBe(true)
    expect(batchWrites).toHaveLength(1)
    expect(batchWrites[0][0]?.values[1]).toBe('normal')
    expect(batchWrites[0][0]?.values[7]).toBe('complete')
    expect(batchWrites[0][0]?.values[9]).toEqual(expect.any(Number))
    expect(common.stopRequested).toBe(false)
    expect(common.closeConfirmed).toBe(true)
  })

  it('stops admission on an early upstream error and keeps a missing provider completion incomplete', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-early-upstream-error',
      sessionId: 'session-early-upstream-error',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: now + 10_000,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: true,
      finishRequestedAt: now,
      audioDrained: true,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: 'normal' as const,
      stopDeadlineAt: null,
      closeControlSent: true,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const clientSocket = eventSocket()
    const upstreamSocket = eventSocket()
    const terminalWrites: Array<Array<{ query: string; values: unknown[] }>> = []
    const db = {
      prepare(query: string) {
        return {
          bind(...values: unknown[]) {
            return {
              query,
              values,
              async run() {
                return { success: true, meta: { changes: 1 } }
              }
            }
          }
        }
      },
      async batch(statements: Array<{ query: string; values: unknown[] }>) {
        terminalWrites.push(statements)
        return [
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } }
        ]
      }
    }
    const object = new SpeechSessionDurableObject(state() as never, { DB: db } as never)
    bindTestStream(object, common, clientSocket.socket, upstreamSocket.socket)
    const privateObject = object as unknown as { streamTails: Map<string, Promise<void>> }

    upstreamSocket.dispatch('error', {})
    const errorTail = privateObject.streamTails.get(common.streamId)
    if (errorTail) await errorTail
    expect(common.stopRequested).toBe(true)
    expect(common.stopReason).toBe('unknown')

    await object.webSocketMessage(clientSocket.socket, new ArrayBuffer(8))
    await object.webSocketMessage(upstreamSocket.socket, JSON.stringify({ type: 'Metadata' }))
    expect(common.budget.inputBytes).toBe(0)
    expect(common.providerCompleteAt).toBeNull()

    upstreamSocket.dispatch('close', { code: 1000, reason: '', wasClean: true })
    const closeTail = privateObject.streamTails.get(common.streamId)
    if (closeTail) await closeTail
    const terminal = clientSocket.socket.send.mock.calls.map(([value]) => JSON.parse(String(value)))[0]
    expect(terminal).toMatchObject({ type: 'terminal', tail: 'incomplete', reason: 'unknown' })
    expect(terminalWrites[0]?.[0]?.values[1]).toBe('unknown')
    expect(terminalWrites[0]?.[0]?.values[7]).toBe('incomplete')
  })

  it('stops queued audio after cancellation and bounds repeated stop controls when the provider stalls', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-stalled',
      sessionId: 'session-stalled',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: 0,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: false,
      finishRequestedAt: null,
      audioDrained: false,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: null,
      stopDeadlineAt: null,
      closeControlSent: false,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const client = fakeSocket()
    const upstream = fakeSocket()
    let releaseAuthority!: (value: unknown) => void
    const authority = new Promise<unknown>((resolve) => {
      releaseAuthority = resolve
    })
    const db = {
      prepare: (query: string) => ({
        bind() {
          return this
        },
        async first() {
          return query.includes('SELECT 1 AS ok') ? authority : null
        },
        async run() {
          return { success: true, meta: { changes: 1 } }
        }
      }),
      async batch() {
        return [
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } },
          { success: true, meta: { changes: 1 } }
        ]
      }
    }
    const object = new SpeechSessionDurableObject(state() as never, { DB: db } as never)
    bindTestStream(object, common, client, upstream)

    const queued = object.webSocketMessage(client, new ArrayBuffer(32))
    await Promise.resolve()
    await Promise.resolve()
    const internals = object as unknown as { requestStop(attachment: unknown, reason: string): Promise<void> }
    await internals.requestStop(
      (object as unknown as { attachment(socket: WebSocket): unknown }).attachment(client),
      'cancelled'
    )
    releaseAuthority({ ok: 1 })
    await queued
    expect(upstream.send).toHaveBeenCalledTimes(1)
    expect(upstream.send).toHaveBeenCalledWith('{"type":"CloseStream"}')
    expect(client.close).not.toHaveBeenCalled()

    const stream = (object as unknown as { attachment(socket: WebSocket): Record<string, unknown> }).attachment(client)
    stream.stopDeadlineAt = Date.now() - 1
    await object.alarm()
    await object.webSocketMessage(upstream, '{"type":"unexpected"}')
    await object.webSocketMessage(upstream, '{"type":"unexpected"}')
    expect(upstream.send).toHaveBeenCalledTimes(1)
    expect(upstream.close).toHaveBeenCalledTimes(1)
  })

  it('accepts provider tail during lease drain while rejecting new client audio', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-drain',
      sessionId: 'session-drain',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: now + 10_000,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: false,
      finishRequestedAt: null,
      audioDrained: false,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: null,
      stopDeadlineAt: null,
      closeControlSent: false,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const client = fakeSocket()
    const upstream = fakeSocket()
    const db = {
      prepare: () => ({
        bind() {
          return this
        },
        async run() {
          return { success: true, meta: { changes: 1 } }
        }
      })
    }
    const object = new SpeechSessionDurableObject(state() as never, { DB: db } as never)
    const internals = bindTestStream(object, common, client, upstream)
    await (object as unknown as { requestStop(attachment: unknown, reason: string): Promise<void> }).requestStop(
      internals.attachment(client),
      'lease-expired'
    )

    await object.webSocketMessage(client, new ArrayBuffer(16))
    expect(upstream.send).toHaveBeenCalledTimes(1)
    expect(upstream.send).toHaveBeenCalledWith('{"type":"CloseStream"}')

    await object.webSocketMessage(
      upstream,
      JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: true,
        channel: { alternatives: [{ transcript: 'final tail' }] }
      })
    )
    expect(client.send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(client.send.mock.calls[0][0]))).toMatchObject({
      type: 'transcript',
      text: 'final tail',
      final: true
    })

    await (object as unknown as { requestStop(attachment: unknown, reason: string): Promise<void> }).requestStop(
      internals.attachment(client),
      'cancelled'
    )
    await object.webSocketMessage(
      upstream,
      JSON.stringify({
        type: 'Results',
        start: 0.2,
        duration: 0.2,
        is_final: true,
        channel: { alternatives: [{ transcript: 'must not drain after cancel' }] }
      })
    )
    expect(client.send).toHaveBeenCalledTimes(1)
  })

  it('rejects oversized provider text before UTF-8 encoding or JSON parsing', async () => {
    const now = Date.now()
    const common = {
      streamId: 'stream-oversized-provider',
      sessionId: 'session-oversized-provider',
      routeEvidenceId: 'evidence-1',
      captureGeneration: 1,
      streamEpoch: 1,
      track: 'microphone' as const,
      deadlineAt: now + 30_000,
      authorizedUntil: now + 10_000,
      budget: createSpeechStreamBudget(now, now + 30_000),
      finishQueued: false,
      finishRequested: false,
      finishRequestedAt: null,
      audioDrained: false,
      providerCompleteAt: null,
      upstreamErrorObserved: false,
      stopRequested: false,
      stopReason: null,
      stopDeadlineAt: null,
      closeControlSent: false,
      upstreamCloseRequested: false,
      closeConfirmed: false,
      lastSequence: 0,
      segmentStartMs: -1,
      segmentIndex: 0,
      segmentRevision: 0,
      segmentStates: new Map()
    }
    const client = fakeSocket()
    const upstream = fakeSocket()
    const object = new SpeechSessionDurableObject(state() as never, {} as never)
    bindTestStream(object, common, client, upstream)
    const encode = vi.spyOn(TextEncoder.prototype, 'encode')
    const parse = vi.spyOn(JSON, 'parse')
    try {
      await object.webSocketMessage(upstream, 'x'.repeat(64 * 1024 + 1))
      expect(encode).not.toHaveBeenCalled()
      expect(parse).not.toHaveBeenCalled()
      expect(client.send).not.toHaveBeenCalled()
      expect(upstream.send).toHaveBeenCalledWith('{"type":"CloseStream"}')
    } finally {
      encode.mockRestore()
      parse.mockRestore()
    }
  })

  it('queues a close confirmation D1 refused and lands it from the alarm instead of leaking the stream', async () => {
    const now = Date.now()
    const client = fakeSocket()
    const upstream = fakeSocket()
    const batch = vi
      .fn()
      .mockRejectedValueOnce(new Error('D1 unavailable'))
      .mockRejectedValueOnce(new Error('D1 still unavailable'))
      .mockResolvedValue(CLOSE_BATCH_OK)
    const { storage, stored } = fakeAlarmStorage()
    const object = new SpeechSessionDurableObject({ storage } as never, { DB: closeRetryDb(batch) } as never)
    bindTestStream(object, closeRetryStream('stream-close-retry', now), client, upstream)

    await object.webSocketClose(upstream, 1000, '', true)
    expect(batch).toHaveBeenCalledTimes(1)
    const key = 'speech-pending-close:stream-close-retry'
    const pending = stored.get(key) as { attempts: number; nextAttemptAt: number }
    expect(Array.from(stored.keys())).toEqual([key])
    expect(storage.alarmAt).toBe(pending.nextAttemptAt)
    expect(client.close).toHaveBeenCalledWith(1011, 'speech session ended')
    expect(client.send).not.toHaveBeenCalled()

    const clock = vi.spyOn(Date, 'now')
    try {
      // Not due yet: the alarm keeps the entry and re-arms for its due time without calling D1.
      clock.mockReturnValue(pending.nextAttemptAt - 1)
      await object.alarm()
      expect(batch).toHaveBeenCalledTimes(1)
      expect(storage.alarmAt).toBe(pending.nextAttemptAt)

      // Due, D1 still refuses: the entry stays with a later retry.
      clock.mockReturnValue(pending.nextAttemptAt)
      await object.alarm()
      expect(batch).toHaveBeenCalledTimes(2)
      const retried = stored.get(key) as { attempts: number; nextAttemptAt: number }
      expect(retried.attempts).toBe(2)
      expect(storage.alarmAt).toBe(retried.nextAttemptAt)

      // Due again, D1 accepts: the queue empties and no further alarm is needed for it.
      clock.mockReturnValue(retried.nextAttemptAt)
      const armedBefore = storage.alarmAt
      await object.alarm()
      expect(batch).toHaveBeenCalledTimes(3)
      expect(stored.size).toBe(0)
      expect(storage.alarmAt).toBe(armedBefore)
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps a close queued by another stream while a retry pass awaits D1', async () => {
    const now = Date.now()
    const firstUpstream = fakeSocket()
    const secondUpstream = fakeSocket()
    const { storage, stored } = fakeAlarmStorage()
    let object: SpeechSessionDurableObject
    const batch = vi
      .fn()
      .mockRejectedValueOnce(new Error('D1 unavailable'))
      // The first stream's retry: while it awaits D1, the second stream's close is refused and queued.
      .mockImplementationOnce(async () => {
        await object.webSocketClose(secondUpstream, 1000, '', true)
        return CLOSE_BATCH_OK
      })
      .mockRejectedValueOnce(new Error('D1 unavailable'))
      .mockResolvedValue(CLOSE_BATCH_OK)
    object = new SpeechSessionDurableObject({ storage } as never, { DB: closeRetryDb(batch) } as never)
    bindTestStream(object, closeRetryStream('stream-first', now), fakeSocket(), firstUpstream)
    bindTestStream(object, closeRetryStream('stream-second', now), fakeSocket(), secondUpstream)

    await object.webSocketClose(firstUpstream, 1000, '', true)
    const first = stored.get('speech-pending-close:stream-first') as { nextAttemptAt: number }
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(first.nextAttemptAt)
      await object.alarm()
      expect(batch).toHaveBeenCalledTimes(3)
      expect(Array.from(stored.keys())).toEqual(['speech-pending-close:stream-second'])
      const second = stored.get('speech-pending-close:stream-second') as { attempts: number; nextAttemptAt: number }
      expect(second.attempts).toBe(1)
      expect(storage.alarmAt).toBe(second.nextAttemptAt)
    } finally {
      clock.mockRestore()
    }
  })

  it('stops retrying a close after the attempt budget and says so', async () => {
    const now = Date.now()
    const upstream = fakeSocket()
    const batch = vi.fn().mockRejectedValue(new Error('D1 unavailable'))
    const { storage, stored } = fakeAlarmStorage()
    const object = new SpeechSessionDurableObject({ storage } as never, { DB: closeRetryDb(batch) } as never)
    bindTestStream(object, closeRetryStream('stream-give-up', now), fakeSocket(), upstream)
    await object.webSocketClose(upstream, 1000, '', true)
    const key = 'speech-pending-close:stream-give-up'
    stored.set(key, { ...(stored.get(key) as object), attempts: 119 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue((stored.get(key) as { nextAttemptAt: number }).nextAttemptAt)
      await object.alarm()
      expect(stored.size).toBe(0)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"gaveUp":true'))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('stream-give-up'))
    } finally {
      clock.mockRestore()
      warn.mockRestore()
    }
  })

  it('holds socket events in arrival order until released, then stops recording', () => {
    const upstream = eventSocket()
    const held = holdSocketEvents(upstream.socket)
    upstream.dispatch('message', { data: 'first' })
    upstream.dispatch('error', {})
    upstream.dispatch('close', { code: 1006, reason: 'gone', wasClean: false })
    const events = held.release()
    upstream.dispatch('message', { data: 'after release' })
    expect(events).toEqual([
      { type: 'message', data: 'first' },
      { type: 'error' },
      { type: 'close', code: 1006, reason: 'gone', wasClean: false }
    ])
  })

  it('confirms the close when the provider closes between accept and bind', async () => {
    const now = Date.now()
    const client = eventSocket()
    const upstream = eventSocket()
    const batch = vi.fn().mockResolvedValue(CLOSE_BATCH_OK)
    const { storage, stored } = fakeAlarmStorage()
    const object = new SpeechSessionDurableObject({ storage } as never, { DB: closeRetryDb(batch) } as never)
    const internals = object as unknown as {
      liveStreams: Map<string, Record<string, unknown>>
      bindSocket(socket: WebSocket, streamId: string, role: 'client' | 'upstream', held?: unknown[]): void
    }

    // open() accepts the provider socket, then awaits the final authority check before binding it.
    const held = holdSocketEvents(upstream.socket)
    upstream.dispatch('close', { code: 1006, reason: '', wasClean: false })

    const stream = closeRetryStream('stream-early-close', now)
    internals.liveStreams.set('stream-early-close', stream)
    internals.bindSocket(client.socket, 'stream-early-close', 'client')
    internals.bindSocket(upstream.socket, 'stream-early-close', 'upstream', held.release())

    await vi.waitFor(() => expect(batch).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(stream.closeConfirmed).toBe(true))
    expect(stored.size).toBe(0)
  })
})
