import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings, type TranscriptLine } from '@shared/ipc'
import { PORTAL_CF_DEEPSEEK_FLASH } from '@shared/ask-routing'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import { redactSecrets } from '@shared/redact'
import type { StreamOptions } from './llm/shared'
import { pickImportRecapCandidates, runImportedRecap } from './import-recap'
import { ImportJobManager } from './import-jobs'

// These cases model the choice on the Settings object they pass in. The stored-profile guard is covered
// against a real profile in on-device-fail-closed.test.ts.
vi.mock('./on-device-intent', async () => {
  const { intelligenceRequiresLocal } = await import('@shared/intelligence-pass')
  return { onDeviceOnlyRequested: (s?: Settings) => s !== undefined && intelligenceRequiresLocal(s) }
})

describe('MQA-297 automatic summaries with a Métis license', () => {
  const transport = { url: 'https://operator.test', secret: 'synthetic-seat-license' }
  const gate = {
    getApiKey: () => '',
    providerBaseUrl: () => '',
    getAllowedProviders: (): string[] | null => null,
    operatorFundedProviders: () => ['cloudflare'],
    operatorAskTransport: () => transport
  }
  const settings = (patch: Partial<Settings> = {}): Settings => ({
    ...DEFAULT_SETTINGS,
    provider: 'cloudflare',
    ...patch
  })
  const lines: TranscriptLine[] = [
    { name: 'Speaker 1', speaker: 'unknown', t: 0, text: 'Send the checklist tomorrow.' }
  ]

  const ids = (list: Array<{ provider: string }>): string[] => list.map((c) => c.provider)

  it('accepts license-funded AI without a device API key or a direct provider endpoint', () => {
    expect(ids(pickImportRecapCandidates(settings(), gate))).toEqual(['cloudflare'])
    expect(pickImportRecapCandidates(settings(), { ...gate, operatorAskTransport: () => null })).toEqual([])
    expect(pickImportRecapCandidates(settings(), { ...gate, getAllowedProviders: () => ['local'] })).toEqual([])
  })

  it.each([
    { label: 'funded transport', key: '', funded: true, connected: true, endpoint: '', route: 'managed' },
    { label: 'transport without funding', key: '', funded: false, connected: true, endpoint: '', route: 'refused' },
    { label: 'funding without transport', key: '', funded: true, connected: false, endpoint: '', route: 'refused' },
    {
      label: 'BYOK without endpoint',
      key: 'synthetic-key',
      funded: false,
      connected: false,
      endpoint: '',
      route: 'refused'
    },
    // A personal key and a direct endpoint no longer open a direct route: the funded transport is the only route.
    {
      label: 'funded BYOK without endpoint',
      key: 'synthetic-key',
      funded: true,
      connected: true,
      endpoint: '',
      route: 'managed'
    },
    {
      label: 'funded BYOK with endpoint',
      key: 'synthetic-key',
      funded: true,
      connected: true,
      endpoint: 'https://worker.example.test/v1',
      route: 'managed'
    }
  ])('MQA-215 routes the real import recap for $label without unintended stream work', async ({
    key,
    funded,
    connected,
    endpoint,
    route
  }) => {
    const s = settings({ cloudflareBaseUrl: endpoint, redactSensitive: true })
    const providerBaseUrl = vi.fn(() => endpoint)
    const candidateGate = {
      getApiKey: (provider: ProviderId) => (provider === 'cloudflare' ? key : ''),
      providerBaseUrl,
      getAllowedProviders: () => ['cloudflare'],
      operatorFundedProviders: () => (funded ? ['cloudflare'] : []),
      operatorAskTransport: () => (connected ? transport : null)
    }
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('## Overview\nSynthetic routed recap.')
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    const redact = vi.fn((text: string) => text)
    expect(ids(pickImportRecapCandidates(s, candidateGate))).toEqual(route === 'refused' ? [] : ['cloudflare'])
    const recap = await runImportedRecap(
      { jobId: 'endpoint-gate', mode: 'meeting', lines },
      { ...candidateGate, getSettings: () => s, redactSecrets: redact, createStream }
    )
    if (route === 'refused') {
      expect(recap).toBeUndefined()
      expect(createStream).not.toHaveBeenCalled()
      expect(redact).not.toHaveBeenCalled()
      return
    }
    expect(recap).toBe('## Overview\nSynthetic routed recap.')
    expect(createStream).toHaveBeenCalledOnce()
    expect(redact).toHaveBeenCalledOnce()
    expect(createStream.mock.calls[0][0]).toMatchObject({
      providerId: 'cloudflare',
      apiKey: '',
      viaOperator: true,
      operatorTransport: transport
    })
    expect(createStream.mock.calls[0][0].baseURL).toBeUndefined()
    expect(providerBaseUrl).not.toHaveBeenCalled()
  })

  it.each([
    'success',
    'failure'
  ] as const)('MQA-215 never attempts a personal-key provider: only the company route runs, and preserves its %s', async (outcome) => {
    const personal: ProviderId[] = ['anthropic', 'openai', 'deepseek']
    const s = settings({
      provider: 'cloudflare',
      cloudflareBaseUrl: '',
      cliConnected: { 'claude-cli': true },
      providerModels: {
        ...DEFAULT_SETTINGS.providerModels,
        anthropic: PROVIDERS.anthropic.defaultModel,
        openai: PROVIDERS.openai.defaultModel,
        deepseek: PROVIDERS.deepseek.defaultModel
      }
    })
    const candidateGate = {
      getApiKey: (provider: ProviderId) => ([...personal, 'cloudflare'].includes(provider) ? 'synthetic-key' : ''),
      providerBaseUrl: () => '',
      getAllowedProviders: () => null,
      operatorFundedProviders: () => ['cloudflare'],
      operatorAskTransport: () => transport
    }
    const createStream = vi.fn((opts: StreamOptions) => {
      if (opts.viaOperator && outcome === 'success') {
        opts.handlers.onDelta('## Overview\nThe company route completed.')
        opts.handlers.onDone({})
      } else {
        opts.handlers.onError(`synthetic ${opts.providerId} cause`)
      }
      return { abort: () => {} }
    })
    expect(ids(pickImportRecapCandidates(s, candidateGate))).toEqual(['claude-cli', 'cloudflare'])
    const recap = runImportedRecap(
      { jobId: 'endpoint-attempts', mode: 'meeting', lines },
      { ...candidateGate, getSettings: () => s, redactSecrets, createStream }
    )
    if (outcome === 'success') {
      await expect(recap).resolves.toBe('## Overview\nThe company route completed.')
    } else {
      await expect(recap).rejects.toThrow(
        'Summary provider failed before completion (synthetic cloudflare cause). Please retry.'
      )
    }
    expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['claude-cli', 'cloudflare'])
    for (const [sent] of createStream.mock.calls) expect(sent.apiKey).toBe('')
    expect(createStream.mock.calls.map(([opts]) => opts.viaOperator)).toEqual([false, true])
  })

  it('redacts secrets before licensed cloud summary generation while preserving the original transcript', async () => {
    const secret = 'sk-synthetic-example-credential-abcdefghijklmnop'
    const sourceLines = [{ ...lines[0], text: `Send the checklist tomorrow. Test token ${secret}.` }]
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('## Action items\n- Send the checklist tomorrow.')
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    const recap = await runImportedRecap(
      { jobId: 'funded', mode: 'meeting', lines: sourceLines },
      {
        ...gate,
        getSettings: () => settings(),
        redactSecrets,
        createStream
      }
    )
    expect(recap).toContain('Send the checklist tomorrow.')
    expect(createStream).toHaveBeenCalledTimes(1)
    const sent = createStream.mock.calls[0][0]
    expect(sent).toMatchObject({
      providerId: 'cloudflare',
      apiKey: '',
      viaOperator: true,
      operatorTransport: transport,
      model: PORTAL_CF_DEEPSEEK_FLASH
    })
    expect(sent.req.transcript).toContain('[redacted key]')
    expect(JSON.stringify(sent.req)).not.toContain(secret)
    expect(sourceLines[0].text).toContain(secret)
  })

  it.each([
    'routing',
    'summary toggle'
  ] as const)('honors explicit local-only %s even when the local runtime is unavailable', async (choice) => {
    const s = settings(
      choice === 'routing'
        ? { routingMode: 'local' }
        : {
            localLlm: {
              ...DEFAULT_SETTINGS.localLlm,
              enabled: true,
              useFor: { suggest: false, summary: true, vision: false }
            }
          }
    )
    const createStream = vi.fn()
    expect(pickImportRecapCandidates(s, gate)).toEqual([])
    await expect(
      runImportedRecap(
        { jobId: 'private', mode: 'meeting', lines },
        {
          ...gate,
          getSettings: () => s,
          redactSecrets,
          createStream
        }
      )
    ).rejects.toThrow(/on-device processing is no longer available/i)
    expect(createStream).not.toHaveBeenCalled()
  })

  it('MQA-327 preserves and indexes the transcript without saving or crediting a recap no provider can make', async () => {
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('A normally stopped but unrelated response.')
      opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
      return { abort: () => {} }
    })
    const saveMeeting = vi.fn(async () => 'synthetic-import.md')
    const updateRecap = vi.fn(async () => {})
    const recordMeetingSummarized = vi.fn()
    const enqueueIngest = vi.fn()
    const manager = new ImportJobManager({
      store: { save: async () => {}, list: async () => [], remove: async () => {} },
      decode: () => {},
      transcribe: async () => lines[0].text,
      saveMeeting,
      updateRecap,
      recordMeetingSummarized,
      enqueueIngest,
      generateRecap: (job) =>
        runImportedRecap(job, {
          ...gate,
          getSettings: () => settings({ routingMode: 'local' }),
          redactSecrets,
          createStream
        }),
      now: () => 1_700_000_000_000,
      newId: () => 'contained-local'
    })
    // Real speech-shaped VAD input; the ASR adapter is synthetic, but finalization/persistence routing
    // and local provider completion handling are production implementations.
    const pcm = new Float32Array(25_600)
    for (let i = 0; i < 9_600; i++) pcm[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / 16_000)
    await manager.start({ path: '/synthetic.wav', name: 'synthetic.wav', sizeBytes: 42, mtimeMs: 1 })
    await manager.acceptDecodedChunk('contained-local', 0, 0, pcm)
    await manager.finishDecoding('contained-local')
    expect(saveMeeting).toHaveBeenCalledOnce()
    expect(saveMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ recap: '', lines: [expect.objectContaining({ text: lines[0].text })] }),
      expect.any(Function)
    )
    expect(manager.get('contained-local')).toMatchObject({
      state: 'done',
      file: 'synthetic-import.md',
      recapError: expect.stringMatching(/on-device processing is no longer available/i)
    })
    expect(manager.get('contained-local')?.recapError).not.toMatch(/transcript saved/i)
    expect(updateRecap).not.toHaveBeenCalled()
    expect(recordMeetingSummarized).not.toHaveBeenCalled()
    expect(enqueueIngest).toHaveBeenCalledWith('synthetic-import.md', undefined, expect.any(Function))
    expect(createStream).not.toHaveBeenCalled()
  })
})
