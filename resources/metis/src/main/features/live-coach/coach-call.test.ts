import { describe, expect, it, vi } from 'vitest'
import type { CoachAnalyzeRequest } from '@shared/live-coach/analysis'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { coachSystemPrompt, createCoachAnalyzeFn, parseCoachReply } from './coach-call'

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

function build(reply: string, partial: Partial<Settings> = {}, allowed: string[] | null = null) {
  const createStream = vi.fn((opts: StreamOpts) => {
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
    await expect(t.analyze(request, signal)).resolves.toEqual({ kind: 'unavailable' })
    expect(t.createStream).not.toHaveBeenCalled()
  })

  it('is failed when the reply is not the expected JSON', async () => {
    await expect(build('not json at all').analyze(request, signal)).resolves.toEqual({ kind: 'failed' })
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
