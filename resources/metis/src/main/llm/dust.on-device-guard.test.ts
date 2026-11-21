// A choice that flips to on-device while Dust awaits its provider-attempt hook must not reach the Dust API.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { AskStart, Settings } from '@shared/ipc'
import { areBrainContextRecordsCurrent, areBrainContextSourcesCurrent } from '../brain/context'
import { createBrainContextEnvelope } from '../brain/context-envelope'
import type { BrainContextOwner } from '../brain/context-envelope'
import { createBrainContextDispatch } from '../brain/context-dispatch'
import { ON_DEVICE_CHOICES, writeStoredProfile } from '../brain/__fixtures__/stored-on-device-profile'
import { withOnDeviceGate } from '../on-device-intent'
import { streamDust, resetDustConversation } from './dust'

vi.mock('electron')
vi.mock('../auth', () => ({ authStatus: () => ({ email: null, name: null }) }))
vi.mock('../brain/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brain/context')>()),
  areBrainContextRecordsCurrent: vi.fn(),
  areBrainContextSourcesCurrent: vi.fn()
}))

const calls = { create: 0, post: 0 }

function ok<T>(value: T): { isErr: () => false; value: T } {
  return { isErr: () => false, value }
}

vi.mock('@dust-tt/client', () => {
  class DustAPI {
    async createConversation(): Promise<unknown> {
      calls.create++
      return ok({ conversation: { sId: 'conv-1' }, message: { sId: 'msg-1' } })
    }
    async postUserMessage(): Promise<unknown> {
      calls.post++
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

const owner: BrainContextOwner = {
  authSessionGeneration: 1,
  contextRevision: 1,
  brainRevision: 1,
  profileKey: 'a'.repeat(64)
}

describe('Dust send guard', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-dust-guard-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    calls.create = 0
    calls.post = 0
    resetDustConversation()
    vi.mocked(areBrainContextSourcesCurrent).mockReset()
    vi.mocked(areBrainContextSourcesCurrent).mockResolvedValue(true)
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  /** Starts Dust with the brain dispatch's own provider-attempt hook; the proof it awaits settles when told. */
  const start = (flip: boolean) => {
    vi.mocked(areBrainContextRecordsCurrent).mockImplementation(async () => {
      if (flip) writeStoredProfile(userData, ON_DEVICE_CHOICES['local routing'])
      return true
    })
    const req = { id: 'ask-1', mode: 'answer', prompt: 'Transcript: Maria said 40k' } as AskStart
    const brain = createBrainContextDispatch({
      getSettings: () => ({}) as Settings,
      currentOwner: () => owner,
      req,
      streams: new Map<string, { abort: () => void }>(),
      onError: vi.fn(),
      gate: withOnDeviceGate({ refusal: () => null })
    })
    brain.set(
      createBrainContextEnvelope(owner, {
        block: 'Maria promised pricing.',
        matched: true,
        sourceReferences: [],
        sourceReferencesComplete: true,
        recordFingerprints: [{ kind: 'person', slug: 'maria-silva', digest: 'b'.repeat(64) }]
      })
    )
    const handlers = { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    streamDust({
      providerId: 'dust',
      kind: 'dust',
      apiKey: 'key',
      workspaceId: 'ws-1',
      model: 'agent-1',
      temperature: 0.5,
      system: '',
      req,
      beforeProviderAttempt: brain.refresh,
      handlers
    } as Parameters<typeof streamDust>[0])
    return handlers
  }

  it('posts nothing when the choice flipped during the attempt hook', async () => {
    const handlers = start(true)
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledTimes(1))

    expect(handlers.onError.mock.calls[0]![0]).toContain('On-device processing is no longer available')
    expect(calls.create).toBe(0)
    expect(calls.post).toBe(0)
  })

  it('reaches the Dust API for an ordinary profile', async () => {
    const handlers = start(false)
    await vi.waitFor(() => expect(calls.create + calls.post + handlers.onError.mock.calls.length).toBeGreaterThan(0))

    expect(handlers.onError.mock.calls).toEqual([])
    expect(calls.create + calls.post).toBeGreaterThan(0)
  })

  it('a refused send does not hold the creation gate: the next ask still reaches the Dust API', async () => {
    const refused = start(true)
    await vi.waitFor(() => expect(refused.onError).toHaveBeenCalledTimes(1))
    expect(calls.create + calls.post).toBe(0)

    writeStoredProfile(userData, {})
    const next = start(false)
    await vi.waitFor(() => expect(calls.create + calls.post + next.onError.mock.calls.length).toBeGreaterThan(0))

    expect(next.onError.mock.calls).toEqual([])
    expect(calls.create + calls.post).toBeGreaterThan(0)
  })
})
