import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { COMPANY_AI_OFFLINE } from '@shared/company-ai-copy'

const pin = vi.hoisted(() => vi.fn((_s: unknown, _cap: string, _provider: string, current: string) => current))
vi.mock('./model-policy-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./model-policy-client')>()),
  resolveManagedModel: pin
}))

// These cases run real send code with no profile store. The stored-profile guard is covered against a real
// profile in on-device-fail-closed.test.ts.
vi.mock('./on-device-intent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./on-device-intent')>()),
  onDeviceSendRefusal: () => null,
  onDeviceAskRefusal: () => null,
  onDeviceOnlyRequested: () => false
}))

import { pickImportRecapCandidates, runTranscriptCompletion, type RunImportedRecapDeps } from './import-recap'

const settings = (): Settings => ({
  ...DEFAULT_SETTINGS,
  provider: 'anthropic',
  providerModels: { ...DEFAULT_SETTINGS.providerModels, anthropic: 'synthetic-user-model' }
})

type Opts = {
  model: string
  idleMs: number
  system: string
  apiKey: string
  viaOperator?: boolean
  handlers: { onDelta: (d: string) => void; onDone: (u: object) => void; onError: (e: string) => void }
}

// The personal-key lookups are inert fixtures: a stray key must never change the route.
const personalKey = { getApiKey: () => 'k', providerBaseUrl: () => '' }

const deps = (createStream: unknown): RunImportedRecapDeps => ({
  ...personalKey,
  getSettings: settings,
  getAllowedProviders: () => null,
  operatorFundedProviders: () => ['anthropic'],
  operatorAskTransport: () => ({ url: 'https://operator.example.test', secret: 'synthetic-secret' }),
  redactSecrets: (t) => t,
  createStream: createStream as never
})

const request = (createStream: unknown) => ({
  reqId: 'translation-1',
  system: 'sys',
  transcript: 'bonjour',
  idleMs: 4_000,
  candidates: pickImportRecapCandidates(settings(), deps(createStream)),
  label: 'Translation'
})

describe('runTranscriptCompletion (G73)', () => {
  beforeEach(() => pin.mockClear())

  it('runTranscriptCompletion pins the policy model for the given capability', async () => {
    pin.mockImplementation(() => 'synthetic-policy-model')
    const createStream = vi.fn((opts: Opts) => {
      opts.handlers.onDelta(' hello ')
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    await expect(runTranscriptCompletion(request(createStream), deps(createStream))).resolves.toBe('hello')
    expect(pin).toHaveBeenCalledWith(expect.anything(), 'recap', 'anthropic', expect.any(String))
    const opts = createStream.mock.calls[0][0] as Opts
    expect(opts.model).toBe('synthetic-policy-model')
    expect(opts.idleMs).toBe(4_000)
  })

  it('streams through the Operator with no key', async () => {
    const createStream = vi.fn((opts: Opts) => {
      opts.handlers.onDelta('hello')
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    await runTranscriptCompletion(request(createStream), deps(createStream))
    const opts = createStream.mock.calls[0][0] as Opts
    expect(opts.viaOperator).toBe(true)
    expect(opts.apiKey).toBe('')
  })

  it('falls back to the next candidate and reports labelled failure copy', async () => {
    const createStream = vi.fn((opts: Opts) => {
      opts.handlers.onError('boom')
      return { abort: () => {} }
    })
    await expect(runTranscriptCompletion(request(createStream), deps(createStream))).rejects.toThrow(
      /Translation provider failed before completion/
    )
  })

  it('with no candidate it rejects with the offline line and starts no stream', async () => {
    const createStream = vi.fn()
    await expect(
      runTranscriptCompletion({ ...request(createStream), candidates: [] }, deps(createStream))
    ).rejects.toThrow(COMPANY_AI_OFFLINE)
    expect(createStream).not.toHaveBeenCalled()
  })

  it('aborts the stream and stops when the signal fires', async () => {
    const abort = vi.fn()
    const createStream = vi.fn(() => ({ abort }))
    const controller = new AbortController()
    const pending = runTranscriptCompletion({ ...request(createStream), signal: controller.signal }, deps(createStream))
    controller.abort()
    await expect(pending).rejects.toThrow(/cancelled/)
    expect(abort).toHaveBeenCalledTimes(1)
    expect(createStream).toHaveBeenCalledTimes(1)
  })
})
