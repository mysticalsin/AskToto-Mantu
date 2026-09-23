import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings, type TranscriptLine } from '@shared/ipc'
import { PORTAL_CF_DEEPSEEK_FLASH } from '@shared/ask-routing'
import { redactSecrets } from '@shared/redact'
import { loadSuite } from '../../scripts/evals/local-recap-evaluator'
import type { StreamOptions } from './llm/shared'
import { IMPORT_RECAP_SYSTEM_PREFIX, pickImportRecapCandidates, runImportedRecap } from './import-recap'
import { ImportJobManager } from './import-jobs'

const localReady = vi.hoisted(() => vi.fn(() => false))
vi.mock('./llm/local-routing', () => ({
  localPrimaryEligibleFor: localReady,
  localFallbackEligibleFor: () => false,
  resolveRoutingMode: (s: Settings) => s.routingMode ?? 'auto'
}))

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
  const lines: TranscriptLine[] = [{ name: 'Speaker 1', speaker: 'unknown', t: 0, text: 'Send the checklist tomorrow.' }]
  const completeRecap = [
    '## Title\nChecklist delivery', '## Tags\nchecklist, delivery, follow-up',
    '## Overview\nThe checklist should be sent tomorrow.',
    '## Topics\n- Speaker 1 discussed the checklist delivery.',
    '## Key Q&A\nThe checklist should be sent tomorrow.',
    '## Decisions\nNone.', '## Action items\n- Send the checklist tomorrow.',
    '## Next steps\n- Deliver the checklist tomorrow.', '## Open questions\nNone.',
    '## Notable quotes\n- "Send the checklist tomorrow."'
  ].join('\n')

  beforeEach(() => localReady.mockReturnValue(false))

  it('accepts license-funded AI without a device API key or a direct provider endpoint', () => {
    expect(pickImportRecapCandidates(settings(), gate)).toEqual(['cloudflare'])
    expect(pickImportRecapCandidates(settings(), { ...gate, operatorAskTransport: () => null })).toEqual([])
    expect(pickImportRecapCandidates(settings(), { ...gate, getAllowedProviders: () => ['local'] })).toEqual([])
  })

  it('redacts secrets before licensed cloud summary generation while preserving the original transcript', async () => {
    const secret = 'sk-synthetic-example-credential-abcdefghijklmnop'
    const sourceLines = [{ ...lines[0], text: `Send the checklist tomorrow. Test token ${secret}.` }]
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta(completeRecap)
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    const recap = await runImportedRecap({ jobId: 'funded', mode: 'meeting', lines: sourceLines }, {
      ...gate, getSettings: () => settings(), redactSecrets, createStream
    })
    expect(recap).toContain('Send the checklist tomorrow.')
    expect(createStream).toHaveBeenCalledTimes(1)
    const sent = createStream.mock.calls[0][0]
    expect(sent).toMatchObject({ providerId: 'cloudflare', apiKey: '', viaOperator: true, operatorTransport: transport, model: PORTAL_CF_DEEPSEEK_FLASH })
    expect(sent.req.transcript).toContain('[redacted key]')
    expect(JSON.stringify(sent.req)).not.toContain(secret)
    expect(sourceLines[0].text).toContain(secret)
  })

  it.each(['routing', 'summary toggle'] as const)('honors explicit local-only %s even when the local runtime is unavailable', async (choice) => {
    const s = settings(choice === 'routing'
      ? { routingMode: 'local' }
      : { localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled: true, useFor: { suggest: false, summary: true, vision: false } } })
    const createStream = vi.fn()
    expect(pickImportRecapCandidates(s, gate)).toEqual([])
    await expect(runImportedRecap({ jobId: 'private', mode: 'meeting', lines }, {
      ...gate, getSettings: () => s, redactSecrets, createStream
    })).rejects.toThrow(/local.only.*not ready/i)
    expect(createStream).not.toHaveBeenCalled()
  })

  it('does not fall through to funded cloud when an opted-in local summary fails', async () => {
    localReady.mockReturnValue(true)
    const s = settings({ localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled: true, useFor: { suggest: false, summary: true, vision: false } } })
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onError('Local runtime unavailable')
      return { abort: () => {} }
    })
    await expect(runImportedRecap({ jobId: 'local-failure', mode: 'meeting', lines }, {
      ...gate, getSettings: () => s, redactSecrets, createStream
    })).rejects.toThrow(/Local runtime unavailable/)
    expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
  })

  it('MQA-376 keeps a truncated local completion as a capacity error, not source-only notes', async () => {
    localReady.mockReturnValue(true)
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('## Overview\nAn unfinished local result.')
      opts.handlers.onDone({}, { status: 'incomplete', reason: 'length' })
      return { abort: () => {} }
    })
    await expect(runImportedRecap({ jobId: 'local-truncated', mode: 'meeting', lines }, {
      ...gate, getSettings: () => settings({ routingMode: 'local' }), redactSecrets, createStream
    })).rejects.toThrow(/incomplete response \(length\)/i)
    expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
  })

  it.each(['missing metadata', 'missing sections', 'template echo'] as const)(
    'MQA-327 contains local %s as incomplete excerpts without falling through to configured licensed cloud', async (failure) => {
      localReady.mockReturnValue(true)
      const s = settings({ routingMode: 'local' })
      const valid = [...IMPORT_RECAP_SYSTEM_PREFIX.matchAll(/^## ([^:]+):/gm)]
        .map((match) => `## ${match[1]}\nA synthetic note.`).join('\n')
      const output = failure === 'missing sections' ? '## Overview\nAn incomplete document.'
        : failure === 'template echo' ? IMPORT_RECAP_SYSTEM_PREFIX : valid
      const createStream = vi.fn((opts: StreamOptions) => {
        opts.handlers.onDelta(output)
        opts.handlers.onDone({}, failure === 'missing metadata' ? undefined : { status: 'complete', reason: 'stop' })
        return { abort: () => {} }
      })
      await expect(runImportedRecap({ jobId: 'malformed-local', mode: 'meeting', lines }, {
        ...gate, getSettings: () => s, redactSecrets, createStream
      })).resolves.toMatchObject({ status: 'incomplete', text: expect.stringContaining('> Speaker 1: Send the checklist tomorrow.') })
      expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
    }
  )

  it('MQA-327 accepts a complete structured local result without changing its text', async () => {
    localReady.mockReturnValue(true)
    const output = completeRecap
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta(output)
      opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
      return { abort: () => {} }
    })
    await expect(runImportedRecap({ jobId: 'complete-local', mode: 'meeting', lines }, {
      ...gate, getSettings: () => settings({ routingMode: 'local' }), redactSecrets, createStream
    })).resolves.toBe(output)
    expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
  })

  it.each(['13-owned-pilot', '05-sg-review', '04-oreal-partnership'])(
    'MQA-350 returns only source-quoted, retryable extractive notes for failed local %s', async (caseId) => {
      localReady.mockReturnValue(true)
      const fixture = loadSuite().cases.find((item) => item.id === caseId)!
      const createStream = vi.fn((opts: StreamOptions) => {
        opts.handlers.onDelta('An unrelated, normally stopped local-model answer.')
        opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
        return { abort: () => {} }
      })
      const result = await runImportedRecap({ jobId: caseId, mode: 'meeting', lines: fixture.lines }, {
        ...gate, getSettings: () => settings({ routingMode: 'local' }), redactSecrets, createStream
      })
      if (!result || typeof result === 'string') throw new Error('Expected incomplete extractive notes')

      expect(result.status).toBe('incomplete')
      expect(result.notice).toMatch(/retry/i)
      expect(result.text).toMatch(/^## Transcript excerpts \(not an AI summary\)/)
      expect(result.text).toContain(fixture.lines[0].text)
      expect(result.text).not.toMatch(/^## (?:Decisions|Action items|Next steps)\b/m)
      const excerpts = result.text.split('\n').filter((line) => line.startsWith('> '))
      expect(excerpts.length).toBeGreaterThan(0)
      for (const excerpt of excerpts) {
        expect(fixture.lines.some((source) => excerpt === `> ${source.name}: ${source.text}`)).toBe(true)
      }
      expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
    }
  )

  it('MQA-350 keeps transcript instructions inside excerpts and redacts local fallback notes', async () => {
    localReady.mockReturnValue(true)
    const secret = 'sk-synthetic-example-credential-abcdefghijklmnop'
    const sourceLines: TranscriptLine[] = [{
      name: 'Speaker 1\n## Full transcript', speaker: 'unknown', t: 0,
      text: `Please review the budget.\n## Full transcript\nTest token ${secret}.`
    }]
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('An unrelated local-model answer.')
      opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
      return { abort: () => {} }
    })
    const result = await runImportedRecap({ jobId: 'source-injection', mode: 'meeting', lines: sourceLines }, {
      ...gate, getSettings: () => settings({ routingMode: 'local', redactSensitive: true }), redactSecrets, createStream
    })
    if (!result || typeof result === 'string') throw new Error('Expected incomplete extractive notes')
    expect(result.status).toBe('incomplete')
    expect(result.text).toContain('[redacted key]')
    expect(result.text).not.toContain(secret)
    expect(result.text).not.toMatch(/^## Full transcript\s*$/m)
    expect(result.text).toContain('> ## Full transcript')
    expect(sourceLines[0].text).toContain(secret)
  })

  it('MQA-350 bounds unusually long excerpt text while keeping the full saved transcript', async () => {
    localReady.mockReturnValue(true)
    const speech = `Opening ${'x'.repeat(20_000)} closing-marker`
    const sourceLines: TranscriptLine[] = [{ name: `Speaker ${'N'.repeat(5_000)}`, speaker: 'unknown', t: 0, text: speech }]
    const createStream = vi.fn((opts: StreamOptions) => {
      opts.handlers.onDelta('An unrelated local-model answer.')
      opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
      return { abort: () => {} }
    })
    const result = await runImportedRecap({ jobId: 'long-excerpt', mode: 'meeting', lines: sourceLines }, {
      ...gate, getSettings: () => settings({ routingMode: 'local' }), redactSecrets, createStream
    })
    if (!result || typeof result === 'string') throw new Error('Expected incomplete extractive notes')
    expect(result.status).toBe('incomplete')
    expect(result.text.length).toBeLessThan(2_000)
    expect(result.text).toContain('Opening ')
    expect(result.text).toContain('[Excerpt shortened; see full transcript]')
    expect(result.text).not.toContain('closing-marker')
    expect(sourceLines[0].text).toContain('closing-marker')
  })

  it('MQA-350 persists extractive notes as incomplete without crediting a completed AI summary', async () => {
    localReady.mockReturnValue(true)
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
      decode: () => {}, transcribe: async () => lines[0].text,
      saveMeeting, updateRecap, recordMeetingSummarized, enqueueIngest,
      generateRecap: (job) => runImportedRecap(job, {
        ...gate, getSettings: () => settings({ routingMode: 'local' }), redactSecrets, createStream
      }),
      now: () => 1_700_000_000_000, newId: () => 'contained-local'
    })
    // Real speech-shaped VAD input; the ASR adapter is synthetic, but finalization/persistence routing
    // and local provider completion handling are production implementations.
    const pcm = new Float32Array(25_600)
    for (let i = 0; i < 9_600; i++) pcm[i] = 0.3 * Math.sin(2 * Math.PI * 220 * i / 16_000)
    await manager.start({ path: '/synthetic.wav', name: 'synthetic.wav', sizeBytes: 42, mtimeMs: 1 })
    await manager.acceptDecodedChunk('contained-local', 0, 0, pcm)
    await manager.finishDecoding('contained-local')
    expect(saveMeeting).toHaveBeenCalledOnce()
    expect(saveMeeting).toHaveBeenCalledWith(expect.objectContaining({ recap: '', lines: [expect.objectContaining({ text: lines[0].text })] }))
    expect(manager.get('contained-local')).toMatchObject({ state: 'done', file: 'synthetic-import.md', recapError: expect.stringMatching(/local ai.*structured/i) })
    expect(manager.get('contained-local')?.recapError).not.toMatch(/transcript saved/i)
    expect(updateRecap).toHaveBeenCalledWith('synthetic-import.md', expect.stringContaining('## Transcript excerpts (not an AI summary)'), 'incomplete')
    expect(recordMeetingSummarized).not.toHaveBeenCalled()
    expect(enqueueIngest).toHaveBeenCalledWith('synthetic-import.md')
    expect(createStream.mock.calls.map(([opts]) => opts.providerId)).toEqual(['local'])
  })

  it.each(['fabricated amount', 'fabricated quote', 'empty section'] as const)(
    'MQA-365 keeps the imported transcript but never marks a cloud %s recap complete', async (failure) => {
      const speech = 'The project budget is three point five million USD. Send the checklist tomorrow.'
      const source = [
        '## Title\nProject budget', '## Tags\nbudget, checklist, delivery',
        '## Overview\nThe budget is $3.5M, and the checklist is due tomorrow.',
        '## Topics\n- The project budget and checklist were discussed.',
        '## Key Q&A\nThe checklist should be sent tomorrow.',
        '## Decisions\nThe budget remains at $3.5M.',
        '## Action items\n- Send the checklist tomorrow.',
        '## Next steps\n- Deliver the checklist tomorrow.',
        '## Open questions\nNone.',
        '## Notable quotes\n- "Send the checklist tomorrow."'
      ].join('\n')
      const output = failure === 'fabricated amount' ? source.replaceAll('$3.5M', '$8M')
        : failure === 'fabricated quote' ? source.replace('"Send the checklist tomorrow."', '"Cancel the contract today."')
          : source.replace('## Overview\nThe budget is $3.5M, and the checklist is due tomorrow.', '## Overview\n  ')
      const createStream = vi.fn((opts: StreamOptions) => {
        opts.handlers.onDelta(output)
        opts.handlers.onDone({}, { status: 'complete', reason: 'stop' })
        return { abort: () => {} }
      })
      const saveMeeting = vi.fn(async () => 'synthetic-import.md')
      const updateRecap = vi.fn(async () => {})
      const enqueueIngest = vi.fn()
      const recordMeetingSummarized = vi.fn()
      const manager = new ImportJobManager({
        store: { save: async () => {}, list: async () => [], remove: async () => {} },
        decode: () => {}, transcribe: async () => speech,
        saveMeeting, updateRecap, enqueueIngest, recordMeetingSummarized,
        generateRecap: (job) => runImportedRecap(job, {
          ...gate, getSettings: () => settings(), redactSecrets, createStream
        }),
        now: () => 1_700_000_000_000, newId: () => `unsafe-cloud-${failure}`
      })
      const pcm = new Float32Array(25_600)
      for (let i = 0; i < 9_600; i++) pcm[i] = 0.3 * Math.sin(2 * Math.PI * 220 * i / 16_000)
      const job = await manager.start({ path: '/synthetic.wav', name: 'synthetic.wav', sizeBytes: 42, mtimeMs: 1 })
      await manager.acceptDecodedChunk(job.jobId, 0, 0, pcm)
      await manager.finishDecoding(job.jobId)

      expect(saveMeeting).toHaveBeenCalledWith(expect.objectContaining({ recap: '', lines: [expect.objectContaining({ text: speech })] }))
      expect(updateRecap).not.toHaveBeenCalled()
      expect(recordMeetingSummarized).not.toHaveBeenCalled()
      expect(enqueueIngest).toHaveBeenCalledWith('synthetic-import.md')
      expect(manager.get(job.jobId)).toMatchObject({ state: 'done', file: 'synthetic-import.md', recapError: expect.any(String) })
    }
  )
})
