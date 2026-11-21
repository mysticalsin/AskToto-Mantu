// Dust sends that never pass the provider-attempt hook (Spotlight, the screenshot upload, the reused-thread
// posts) re-read the on-device choice after their own awaits and stop before the content leaves.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { AskStart } from '@shared/ipc'
import { DUST_SPOTLIGHT_REF_AGENT_ID } from '@shared/ipc'
import { LOCAL_ONLY_ASK_UNAVAILABLE } from '@shared/intelligence-pass'
import { ON_DEVICE_CHOICES, writeStoredProfile } from '../brain/__fixtures__/stored-on-device-profile'
import { streamDust, resetDustConversation } from './dust'

vi.mock('electron')
vi.mock('../auth', () => ({ authStatus: () => ({ email: null, name: null }) }))

const hooks = vi.hoisted(() => ({
  /** Runs inside the named Dust call, so a test can flip the stored choice at exactly that await. */
  during: null as null | { call: string; run: () => void },
  calls: [] as string[]
}))

vi.mock('../dust-projects', () => ({
  fetchDustProjects: async () => {
    hooks.calls.push('fetchDustProjects')
    if (hooks.during?.call === 'fetchDustProjects') hooks.during.run()
    return { ok: true, projects: [] }
  },
  matchDataAndAiProjects: () => []
}))
vi.mock('../dust-cli-chat', () => ({
  runManagedDustChat: async () => {
    hooks.calls.push('runManagedDustChat')
    return { ok: true, text: 'answer' }
  },
  projectNameForDataAndAiAsk: () => undefined
}))

function ok<T>(value: T): { isErr: () => false; value: T } {
  return { isErr: () => false, value }
}

vi.mock('@dust-tt/client', () => {
  const step = (call: string): void => {
    hooks.calls.push(call)
    if (hooks.during?.call === call) hooks.during.run()
  }
  class DustAPI {
    files = {
      upload: async (): Promise<{ id: string }> => {
        step('upload')
        return { id: 'file-1' }
      }
    }
    async createConversation(): Promise<unknown> {
      step('createConversation')
      return ok({ conversation: { sId: 'conv-1' }, message: { sId: 'msg-1' } })
    }
    async postContentFragment(): Promise<unknown> {
      step('postContentFragment')
      return ok({})
    }
    async postUserMessage(): Promise<unknown> {
      step('postUserMessage')
      return ok({ sId: 'msg-2' })
    }
    async getConversation(): Promise<unknown> {
      return ok({ sId: 'conv-1' })
    }
    async streamAgentAnswerEvents(): Promise<unknown> {
      return ok({
        eventStream: (async function* (): AsyncGenerator<{ type: string }> {
          yield { type: 'agent_message_success' }
        })()
      })
    }
  }
  return { DustAPI }
})

const SENDS = ['createConversation', 'postContentFragment', 'postUserMessage', 'runManagedDustChat']

describe('Dust sends re-check the on-device choice after their own awaits', () => {
  let userData: string
  const flip = (call: string): void => {
    hooks.during = { call, run: () => writeStoredProfile(userData, ON_DEVICE_CHOICES['local routing']) }
  }

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-dust-send-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    hooks.during = null
    hooks.calls = []
    resetDustConversation()
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const ask = (over: Partial<AskStart> = {}, model = 'agent-1', beforeProviderAttempt?: () => Promise<void>) => {
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    streamDust({
      providerId: 'dust',
      kind: 'dust',
      apiKey: 'key',
      workspaceId: 'ws-1',
      model,
      temperature: 0.5,
      system: '',
      beforeProviderAttempt,
      req: { id: 'ask-1', mode: 'answer', prompt: 'Transcript: Maria said 40k', history: [], ...over } as AskStart,
      handlers
    } as Parameters<typeof streamDust>[0])
    return handlers
  }
  const sentContent = (): string[] => hooks.calls.filter((c) => SENDS.includes(c))

  it('Spotlight: a choice made during the project listing never reaches the managed chat', async () => {
    writeStoredProfile(userData, {})
    flip('fetchDustProjects')

    const handlers = ask({ mode: 'answer' }, DUST_SPOTLIGHT_REF_AGENT_ID)
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(hooks.calls).toContain('fetchDustProjects')
    expect(hooks.calls).not.toContain('runManagedDustChat')
    expect(handlers.onError.mock.calls[0]![0]).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
  })

  it('Spotlight: an ordinary profile still reaches the managed chat', async () => {
    writeStoredProfile(userData, {})

    const handlers = ask({ mode: 'answer' }, DUST_SPOTLIGHT_REF_AGENT_ID)
    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1))

    expect(hooks.calls).toContain('runManagedDustChat')
  })

  it('a screen question: a choice made during the screenshot upload creates no conversation', async () => {
    writeStoredProfile(userData, {})
    flip('upload')

    const handlers = ask({ mode: 'vision', image: 'aGVsbG8=' })
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(sentContent()).toEqual([])
    expect(handlers.onError.mock.calls[0]![0]).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
  })

  it('a reused thread: a choice made during the fragment upload posts no message', async () => {
    writeStoredProfile(userData, {})
    const first = ask({ mode: 'vision', image: 'aGVsbG8=' })
    await vi.waitFor(() => expect(first.onDone).toHaveBeenCalledTimes(1))
    hooks.calls = []
    flip('postContentFragment')

    const second = ask({ mode: 'vision', image: 'aGVsbG8=' })
    await vi.waitFor(() => expect(second.onError).toHaveBeenCalledTimes(1))

    expect(hooks.calls).toContain('postContentFragment')
    expect(hooks.calls).not.toContain('postUserMessage')
    expect(hooks.calls).not.toContain('createConversation')
  })

  it('a choice made during the attempt hook is caught before the create, and releases the creation gate', async () => {
    writeStoredProfile(userData, {})
    const refused = ask({}, 'agent-1', async () => writeStoredProfile(userData, ON_DEVICE_CHOICES['local routing']))
    await vi.waitFor(() => expect(refused.onError).toHaveBeenCalledTimes(1))
    expect(sentContent()).toEqual([])

    writeStoredProfile(userData, {})
    const next = ask()
    await vi.waitFor(() => expect(next.onDone).toHaveBeenCalledTimes(1))

    expect(hooks.calls).toContain('createConversation')
  })
})
