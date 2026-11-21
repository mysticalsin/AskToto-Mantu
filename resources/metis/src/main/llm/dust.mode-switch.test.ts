import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { prewarmDustConversation, resetDustConversation, streamDust } from './dust'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../auth', () => ({ authStatus: () => ({ email: null, name: null }) }))
vi.mock('../on-device-intent', () => ({ onDeviceSendRefusal: () => null }))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

const posted: string[] = []
let created = 0
const ok = <T>(value: T) => ({ isErr: () => false as const, value })
vi.mock('@dust-tt/client', () => ({
  DustAPI: class {
    async createConversation(): Promise<unknown> {
      created++
      return ok({ conversation: { sId: `conv-${created}` }, message: { sId: `m-${created}` } })
    }
    async postUserMessage(a: { conversationId: string }): Promise<unknown> {
      posted.push(a.conversationId)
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

async function ask(mode: string): Promise<void> {
  const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
  streamDust({
    providerId: 'dust',
    kind: 'dust',
    apiKey: 'k',
    workspaceId: 'ws',
    model: 'agent',
    temperature: 0.5,
    system: '',
    systemParts: { cachedPrefix: '', volatile: '', mode },
    req: { mode: 'answer', prompt: 'q' } as AskStart,
    handlers
  } as Parameters<typeof streamDust>[0])
  for (let i = 0; i < 500 && !handlers.onDone.mock.calls.length; i++) await new Promise((r) => setImmediate(r))
  expect(handlers.onError).not.toHaveBeenCalled()
}

describe('Dust conversation follows the mode', () => {
  beforeEach(() => {
    resetDustConversation()
    created = 0
    posted.length = 0
  })

  it('a mode change starts a new conversation; the same mode keeps its own', async () => {
    await ask('sales')
    await ask('sales')
    await ask('interview')
    await ask('sales')
    expect(created).toBe(2)
    // Asks 2 and 4 (sales) reuse the sales conversation; the interview ask never posted into it.
    expect(posted).toEqual(['conv-1', 'conv-1'])
  })

  it('the first ask after a prewarm claims the empty prewarmed conversation in any mode', async () => {
    await prewarmDustConversation({ apiKey: 'k', workspaceId: 'ws' }, 'agent')
    expect(created).toBe(1)
    await ask('interview')
    expect(created).toBe(1)
    expect(posted).toEqual(['conv-1'])
  })
})
