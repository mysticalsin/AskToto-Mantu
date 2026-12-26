import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { resetDustConversation, streamDust } from './dust'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../auth', () => ({ authStatus: () => ({ email: null, name: null }) }))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

const posted: string[] = []
let created = 0
let nextPost: { promise: Promise<unknown> } | null = null
const ok = <T>(value: T) => ({ isErr: () => false as const, value })
const err = (error: { type: string; message: string }) => ({ isErr: () => true as const, error })
vi.mock('@dust-tt/client', () => ({
  DustAPI: class {
    async createConversation(): Promise<unknown> {
      created++
      return ok({ conversation: { sId: `conv-${created}` }, message: { sId: `m-${created}` } })
    }
    async postUserMessage(a: { conversationId: string }): Promise<unknown> {
      posted.push(a.conversationId)
      if (nextPost) {
        const pending = nextPost.promise
        nextPost = null
        return pending
      }
      return ok({ sId: 'm', conversationId: a.conversationId })
    }
    async getConversation(a: { conversationId: string }): Promise<unknown> {
      return ok({ sId: a.conversationId })
    }
    async streamAgentAnswerEvents(): Promise<unknown> {
      return ok({
        eventStream: (async function* (): AsyncGenerator<{ type: string }> {
          yield { type: 'agent_message_success' }
        })()
      })
    }
  }
}))

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function drain(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r))
}

type Handlers = {
  onDelta: ReturnType<typeof vi.fn>
  onDone: ReturnType<typeof vi.fn>
  onError: ReturnType<typeof vi.fn>
}
type Started = { handle: ReturnType<typeof streamDust>; handlers: Handlers }
const started: Started[] = []

function ask(mode: string, extra: Record<string, unknown> = {}): Started {
  const handlers: Handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
  const handle = streamDust({
    providerId: 'dust',
    kind: 'dust',
    apiKey: 'k',
    workspaceId: 'ws',
    model: 'agent',
    temperature: 0.5,
    system: '',
    systemParts: { cachedPrefix: '', volatile: '', mode },
    req: { mode: 'answer', prompt: 'q' } as AskStart,
    handlers,
    ...extra
  } as Parameters<typeof streamDust>[0])
  const s = { handle, handlers }
  started.push(s)
  return s
}

async function settle(handlers: Handlers): Promise<'done' | 'error' | 'none'> {
  for (let i = 0; i < 500; i++) {
    if (handlers.onDone.mock.calls.length) return 'done'
    if (handlers.onError.mock.calls.length) return 'error'
    await new Promise((r) => setImmediate(r))
  }
  return 'none'
}

describe('Dust cancel and creation gate', () => {
  beforeEach(() => {
    resetDustConversation()
    created = 0
    posted.length = 0
    nextPost = null
  })
  afterEach(() => {
    for (const s of started.splice(0)) s.handle.abort()
  })

  it('a cancelled ask keeps the meeting conversation cached', async () => {
    const first = ask('answer')
    await settle(first.handlers)
    expect(created).toBe(1)

    const post = deferred<unknown>()
    nextPost = post
    const second = ask('answer')
    for (let i = 0; i < 500 && posted.length < 1; i++) await drain(1)
    expect(posted).toHaveLength(1)
    second.handle.abort()
    post.resolve(err({ type: 'unexpected_network_error', message: 'aborted' }))
    await drain(20)
    expect(created).toBe(1)
    expect(second.handlers.onError).not.toHaveBeenCalled()

    const third = ask('answer')
    await settle(third.handlers)
    expect(created).toBe(1)
    expect(posted.at(-1)).toBe('conv-1')
  })

  it('concurrent first asks in one mode share one conversation, and the gate is released afterwards', async () => {
    const gate = deferred<void>()
    const first = ask('general', { beforeProviderAttempt: () => gate.promise })
    await drain(5)
    expect(created).toBe(0)
    const second = ask('general')
    await drain(5)
    expect(created).toBe(0)

    gate.resolve()
    expect(await settle(first.handlers)).toBe('done')
    expect(await settle(second.handlers)).toBe('done')
    expect(created).toBe(1)

    resetDustConversation()
    const third = ask('general')
    const outcome = await settle(third.handlers)
    expect(created).toBe(2)
    expect(outcome).toBe('done')
  })
})
