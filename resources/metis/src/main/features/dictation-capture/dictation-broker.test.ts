import { describe, expect, it, vi } from 'vitest'
import type { SpeechBrokerClient, SpeechBrokerClientOptions } from '../../cloud-stt/broker-client'
import type { RelaySpeechSession, RelaySpeechSessionOptions } from '../../cloud-stt/relay-session'
import { createDictationBroker, dictationBrokerLanguage } from './dictation-broker'

const credentials: SpeechBrokerClientOptions = {
  operatorUrl: 'https://operator.example',
  operatorLicenseToken: 'seat',
  deviceIdHash: 'device'
}

function readyCapability() {
  return {
    ok: true as const,
    value: {
      ready: true as const,
      routeId: 'deepgram-via-gateway' as const,
      modelId: 'nova-3' as const,
      languages: ['multi', 'en', 'fr'],
      configVersion: 'cfg-1',
      policyVersion: 'pol-1'
    }
  }
}

describe('dictation broker language', () => {
  it('asks for multi on auto, and keeps a pinned language the broker offers', () => {
    expect(dictationBrokerLanguage('auto', ['multi', 'en'])).toBe('multi')
    expect(dictationBrokerLanguage(undefined, ['en'])).toBe('en')
    expect(dictationBrokerLanguage('fr', ['multi', 'fr'])).toBe('fr')
    expect(dictationBrokerLanguage('ja', ['en'])).toBeNull()
  })
})

describe('dictation broker session', () => {
  it('does not open a session when the broker slot is not configured', async () => {
    const createSession = vi.fn()
    const broker = createDictationBroker({
      readBroker: () => ({ transport: 'legacy', engine: 'unconfigured' }),
      readLanguage: () => 'auto',
      readCredentials: () => credentials,
      createClient: () => {
        throw new Error('no client')
      },
      createSession,
      now: () => 1_700_000_000_000
    })
    expect(broker.configured()).toBe(false)
    await expect(broker.open()).resolves.toEqual({ ok: false, reason: 'not_configured' })
    expect(createSession).not.toHaveBeenCalled()
  })

  it('does not open a session when the seat is missing', async () => {
    const createClient = vi.fn()
    const broker = createDictationBroker({
      readBroker: () => ({ transport: 'broker-v1', engine: 'deepgram-nova3' }),
      readLanguage: () => 'auto',
      readCredentials: () => null,
      createClient,
      createSession: vi.fn(),
      now: () => 1_700_000_000_000
    })
    expect(broker.configured()).toBe(true)
    await expect(broker.open()).resolves.toEqual({ ok: false, reason: 'not_configured' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('streams microphone audio, publishes a partial, and commits the final line', async () => {
    const captured = { options: null as RelaySpeechSessionOptions | null }
    const pushFrame = vi.fn(() => ({ ok: true as const }))
    const finish = vi.fn(async () => ({ complete: true, tracks: [], reason: 'normal' as const }))
    const cancel = vi.fn(async () => undefined)
    const session = {
      pushFrame,
      finish,
      cancel,
      identity: { limits: { maxClientFrameBytes: 3200 } }
    } as unknown as RelaySpeechSession
    const broker = createDictationBroker({
      readBroker: () => ({ transport: 'broker-v1', engine: 'deepgram-nova3' }),
      readLanguage: () => 'auto',
      readCredentials: () => credentials,
      createClient: () =>
        ({
          capability: async () => readyCapability()
        }) as unknown as SpeechBrokerClient,
      createSession: async (next) => {
        captured.options = next
        return { ok: true, value: session }
      },
      now: () => 1_700_000_000_000
    })
    const opened = await broker.open()
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const options = captured.options
    expect(options?.createRequest.tracks).toEqual(['microphone'])
    expect(options?.expectedSelection).toEqual({
      routeId: 'deepgram-via-gateway',
      modelId: 'nova-3',
      language: 'multi'
    })
    const seen: string[] = []
    opened.handle.onLine((line) => seen.push(line))
    opened.handle.push(new Float32Array(3200).fill(0.1))
    expect(pushFrame).toHaveBeenCalledTimes(2)
    options?.onTranscript?.(
      {
        type: 'transcript',
        track: 'microphone',
        segmentIndex: 1,
        revision: 1,
        text: 'hel',
        final: false,
        sequence: 1,
        startMs: 0,
        endMs: 200,
        protocolVersion: 1,
        sessionId: '00000000-0000-4000-8000-000000000001',
        captureGeneration: 1,
        streamEpoch: 1
      },
      { timeBase: 'stream', firstCaptureSampleOffset: 0, sessionId: '00000000-0000-4000-8000-000000000001' }
    )
    expect(seen).toEqual(['hel'])
    options?.onTranscript?.(
      {
        type: 'transcript',
        track: 'microphone',
        segmentIndex: 1,
        revision: 2,
        text: 'hello there',
        final: true,
        sequence: 2,
        startMs: 0,
        endMs: 400,
        protocolVersion: 1,
        sessionId: '00000000-0000-4000-8000-000000000001',
        captureGeneration: 1,
        streamEpoch: 1
      },
      { timeBase: 'stream', firstCaptureSampleOffset: 0, sessionId: '00000000-0000-4000-8000-000000000001' }
    )
    await expect(opened.handle.finish()).resolves.toEqual({ ok: true, text: 'hello there' })
    expect(finish).toHaveBeenCalledTimes(1)
    expect(cancel).not.toHaveBeenCalled()
  })
})
