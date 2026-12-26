import { describe, expect, it, vi } from 'vitest'
import type { SpeechBrokerClient } from '../cloud-stt/broker-client'
import { bindCreateToCapability } from './cloud-speech-ipc-support'

describe('cloud speech IPC capability binding', () => {
  it('preserves the owner signal and absolute operation deadline on create', async () => {
    const response = {
      ok: true as const,
      value: {
        sessionId: '93d23d44-347e-490c-841b-0ff31facbc7e',
        routeId: 'deepgram-via-gateway' as const,
        model: 'nova-3' as const,
        language: 'en',
        configVersion: 'config-r1',
        policyVersion: 'policy-r1'
      }
    }
    const client = {
      createSession: vi.fn(async () => response),
      cancel: vi.fn(async () => ({ ok: true as const }))
    } as unknown as SpeechBrokerClient
    const signal = new AbortController().signal
    const operation = { signal, deadlineAt: 1_500 }
    const wrapped = bindCreateToCapability(
      client,
      {
        routeId: 'deepgram-via-gateway',
        modelId: 'nova-3',
        language: 'en',
        configVersion: 'config-r1',
        policyVersion: 'policy-r1'
      },
      vi.fn()
    )
    const request = { operation: 'create-session' }

    await expect(wrapped.createSession(request, operation)).resolves.toEqual(response)
    expect(client.createSession).toHaveBeenCalledWith(request, operation)
  })

  it('snapshots the allocation slot before a delayed create response arrives', async () => {
    let resolveCreate!: (result: Awaited<ReturnType<SpeechBrokerClient['createSession']>>) => void
    const response = {
      ok: true as const,
      value: {
        sessionId: '93d23d44-347e-490c-841b-0ff31facbc7e',
        routeId: 'deepgram-via-gateway' as const,
        model: 'nova-3' as const,
        language: 'en',
        configVersion: 'config-r1',
        policyVersion: 'policy-r1'
      }
    }
    const client = {
      createSession: vi.fn(() => new Promise((resolve) => (resolveCreate = resolve))),
      cancel: vi.fn(async () => ({ ok: true as const }))
    } as unknown as SpeechBrokerClient
    const onAllocated = vi.fn()
    const slot = { attempted: false, sessionId: null }
    const beginAttempt = vi.fn(() => slot)
    const wrapped = bindCreateToCapability(
      client,
      {
        routeId: 'deepgram-via-gateway',
        modelId: 'nova-3',
        language: 'en',
        configVersion: 'config-r1',
        policyVersion: 'policy-r1'
      },
      onAllocated,
      beginAttempt
    )
    const pending = wrapped.createSession({ operation: 'create-session' })
    expect(beginAttempt).toHaveBeenCalledTimes(1)
    resolveCreate(response as Awaited<ReturnType<SpeechBrokerClient['createSession']>>)
    await expect(pending).resolves.toEqual(response)
    expect(onAllocated).toHaveBeenCalledWith(response.value.sessionId, slot)
    expect(slot).toEqual({ attempted: true, sessionId: response.value.sessionId })
  })

  it('returns the slot to unattempted when the broker proves nothing was allocated, and keeps it for an unknown allocation', async () => {
    const client = {
      createSession: vi.fn(async () => ({ ok: false as const, code: 'REFUSED' as const })),
      cancel: vi.fn(async () => ({ ok: true as const }))
    } as unknown as SpeechBrokerClient
    const onAllocated = vi.fn()
    const slot = { attempted: false, sessionId: null }
    const beginAttempt = vi.fn(() => slot)
    const wrapped = bindCreateToCapability(
      client,
      {
        routeId: 'deepgram-via-gateway',
        modelId: 'nova-3',
        language: 'en',
        configVersion: 'config-r1',
        policyVersion: 'policy-r1'
      },
      onAllocated,
      beginAttempt
    )
    await expect(wrapped.createSession({ operation: 'create-session' })).resolves.toEqual({
      ok: false,
      code: 'REFUSED'
    })
    expect(slot).toEqual({ attempted: false, sessionId: null })
    expect(onAllocated).not.toHaveBeenCalled()

    client.createSession = vi.fn(async () => ({
      ok: false as const,
      code: 'UNKNOWN_ALLOCATION' as const
    })) as SpeechBrokerClient['createSession']
    await expect(wrapped.createSession({ operation: 'create-session' })).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_ALLOCATION'
    })
    expect(slot).toEqual({ attempted: true, sessionId: null })
  })
})
