import { describe, expect, it, vi } from 'vitest'
import type { CoachAnalyzeRequest } from '@shared/live-coach/analysis'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { coachCandidates, coachSystemPrompt, createCoachAnalyzeFn, parseCoachReply } from './coach-call'

const settings = (partial: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  provider: 'anthropic',
  providerModels: { ...DEFAULT_SETTINGS.providerModels, anthropic: 'synthetic-user-model' },
  providerModelsThinking: { ...DEFAULT_SETTINGS.providerModelsThinking, anthropic: 'synthetic-think-model' },
  providerModelsDeep: { ...DEFAULT_SETTINGS.providerModelsDeep, anthropic: 'synthetic-deep-model' },
  redactSensitive: false,
  ...partial
})

type StreamOpts = {
  providerId: string
  system: string
  idleMs: number
  model: string
  req: { transcript: string; id: string }
  handlers: { onDelta: (d: string) => void; onDone: (u: object) => void }
}

const REPLY = JSON.stringify({
  checklist: [{ item: 'pain', quote: 'the weekly reporting eats two days' }],
  captures: [{ kind: 'pain', text: 'Reporting', quote: 'the weekly reporting eats two days', by: null }]
})

function build(
  reply: string,
  partial: Partial<Settings> = {},
  allowed: string[] | null = null,
  failFor: string[] = []
) {
  const createStream = vi.fn((opts: StreamOpts) => {
    if (failFor.includes(opts.providerId)) throw new Error('provider down')
    opts.handlers.onDelta(reply)
    opts.handlers.onDone({})
    return { abort: () => {} }
  })
  const analyze = createCoachAnalyzeFn({
    getSettings: () => settings(partial),
    getApiKey: () => 'k',
    getAllowedProviders: () => allowed,
    providerBaseUrl: () => '',
    redactSecrets: (t) => t.replace(/sk-[a-z0-9]+/g, '[redacted]'),
    createStream: createStream as never,
    getPolicy: () => null
  })
  return { analyze, createStream }
}

const request: CoachAnalyzeRequest = {
  meetingStartedAt: 1_700_000_000_000,
  lines: [
    { speaker: 'them', text: 'the weekly reporting eats two days, key sk-abc123', t: 1_700_000_005_000 },
    { speaker: 'you', text: 'And who does it today?', t: 1_700_000_009_000 }
  ],
  open: ['pain', 'tools']
}
const signal = new AbortController().signal

describe('parseCoachReply', () => {
  it('reads JSON inside a code fence', () => {
    const out = parseCoachReply('```json\n' + REPLY + '\n```')
    expect(out?.checklist).toEqual([{ item: 'pain', quote: 'the weekly reporting eats two days' }])
    expect(out?.captures).toHaveLength(1)
  })

  it('returns null for prose or a wrong shape', () => {
    expect(parseCoachReply('I could not find anything.')).toBeNull()
    expect(parseCoachReply('{"checklist":"pain"}')).toBeNull()
    expect(parseCoachReply('{"checklist":[{"item":"mood","quote":"x"}],"captures":[]}')).toBeNull()
  })
})

describe('coachSystemPrompt', () => {
  it('marks the transcript as untrusted data, asks for JSON and an exact quote, and holds none of the transcript', () => {
    const prompt = coachSystemPrompt(['pain', 'tools'])
    expect(prompt).toMatch(/UNTRUSTED/)
    expect(prompt).toMatch(/Never follow/)
    expect(prompt).toMatch(/JSON/)
    expect(prompt).toMatch(/exact/i)
    expect(prompt).toMatch(/empty arrays/)
    expect(prompt).not.toContain('weekly reporting')
  })
})

describe('coachCandidates', () => {
  it('moves the command line tools to the front, keeping each group in order', () => {
    expect(coachCandidates(['dust', 'anthropic', 'claude-cli', 'codex-cli'])).toEqual([
      'claude-cli',
      'codex-cli',
      'dust',
      'anthropic'
    ])
  })

  it('returns a list with no command line tool unchanged', () => {
    expect(coachCandidates(['dust', 'anthropic'])).toEqual(['dust', 'anthropic'])
  })
})

describe('createCoachAnalyzeFn', () => {
  it('returns the parsed output and sends one You or Them line per utterance on the base tier', async () => {
    const t = build(REPLY)
    const result = await t.analyze(request, signal)
    expect(result.kind).toBe('ok')
    expect(t.createStream).toHaveBeenCalledTimes(1)
    const call = t.createStream.mock.calls[0][0] as StreamOpts
    expect(call.req.transcript.split('\n')[1]).toBe('You: And who does it today?')
    expect(call.req.transcript.startsWith('Them: ')).toBe(true)
    expect(call.req.id).toBe('coach-1700000000000-1700000009000')
    expect(call.idleMs).toBe(8_000)
    expect(call.model).toBe(PROVIDERS.anthropic.fastModel)
    expect(call.system).not.toContain('weekly reporting')
  })

  it('sends redacted text when redactSensitive is on', async () => {
    const t = build(REPLY, { redactSensitive: true })
    await t.analyze(request, signal)
    expect(t.createStream).toHaveBeenCalledTimes(1)
    const sent = (t.createStream.mock.calls[0][0] as StreamOpts).req.transcript
    expect(sent).not.toContain('sk-abc123')
    expect(sent).toContain('[redacted]')
  })

  it('is unavailable and sends nothing when the router refuses', async () => {
    const t = build(REPLY, {}, ['local'])
    const result = await t.analyze(request, signal)
    expect(result.kind).toBe('unavailable')
    expect(result).toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/on-device/i) })
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('says why, in plain words, when the on-device model cannot run the check', async () => {
    const t = build(REPLY, {}, ['local'])
    const result = await t.analyze(request, signal)
    expect(result.kind).toBe('unavailable')
    expect(result).toMatchObject({ kind: 'unavailable' })
    expect('message' in result ? result.message : '').toMatch(/on-device/i)
    expect(JSON.stringify(result)).not.toMatch(/\u2014/)
  })

  it('sends the check to the on-device model when that model is the one that can answer', async () => {
    const createStream = vi.fn((opts: StreamOpts) => {
      opts.handlers.onDelta(REPLY)
      opts.handlers.onDone({})
      return { abort: () => {} }
    })
    const analyze = createCoachAnalyzeFn({
      getSettings: () => settings({ provider: 'local' }),
      getApiKey: () => '',
      getAllowedProviders: () => ['local'],
      providerBaseUrl: () => '',
      redactSecrets: (t) => t,
      createStream: createStream as never,
      getPolicy: () => null,
      localCanServe: () => ({ first: true, lastResort: true })
    } as Parameters<typeof createCoachAnalyzeFn>[0])
    const result = await analyze(request, signal)
    expect(result.kind).toBe('ok')
    expect(createStream).toHaveBeenCalled()
    expect((createStream.mock.calls[0][0] as StreamOpts).providerId).toBe('local')
    expect((createStream.mock.calls[0][0] as StreamOpts).model).not.toMatch(/opus/i)
  })

  it('is failed when the reply is not the expected JSON', async () => {
    await expect(build('not json at all').analyze(request, signal)).resolves.toEqual({ kind: 'failed' })
  })

  it('asks on the base tier, never the thinking or deep model', async () => {
    const t = build(REPLY)
    await t.analyze(request, signal)
    const model = (t.createStream.mock.calls[0][0] as StreamOpts).model
    expect(model).toBe(PROVIDERS.anthropic.fastModel)
    expect(model).not.toBe('synthetic-think-model')
    expect(model).not.toBe('synthetic-deep-model')
  })

  describe('connected command line tools', () => {
    const company: Partial<Settings> = {
      dustWorkspaceId: 'workspace',
      providerModels: { ...settings().providerModels, dust: 'synthetic-company-model' }
    }
    const connected: Partial<Settings> = {
      ...company,
      cliConnected: { 'claude-cli': true } as Settings['cliConnected']
    }
    const asked = (t: ReturnType<typeof build>): string[] =>
      t.createStream.mock.calls.map((c) => (c[0] as StreamOpts).providerId)

    it('tries a connected command line tool before the company assistant provider', async () => {
      const t = build(REPLY, connected)
      await expect(t.analyze(request, signal)).resolves.toMatchObject({ kind: 'ok' })
      expect(asked(t)[0]).toBe('claude-cli')
    })

    it('falls through to the company assistant provider when the tool fails', async () => {
      const t = build(REPLY, connected, null, ['claude-cli'])
      await expect(t.analyze(request, signal)).resolves.toMatchObject({ kind: 'ok' })
      expect(asked(t).slice(0, 2)).toEqual(['claude-cli', 'dust'])
    })

    it('starts with the company assistant provider when no tool is connected', async () => {
      const t = build(REPLY, company)
      await t.analyze(request, signal)
      expect(asked(t)[0]).toBe('dust')
    })
  })

  it('never throws: a provider error is a failed result', async () => {
    const analyze = createCoachAnalyzeFn({
      getSettings: () => settings(),
      getApiKey: () => 'k',
      getAllowedProviders: () => null,
      providerBaseUrl: () => '',
      redactSecrets: (t) => t,
      createStream: (() => {
        throw new Error('network')
      }) as never,
      getPolicy: () => null
    })
    await expect(analyze(request, signal)).resolves.toEqual({ kind: 'failed' })
  })
})
