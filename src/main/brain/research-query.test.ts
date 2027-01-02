import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { AskStartSchema, type AskStart } from '@shared/ipc'
import { CloudSpeechEventSchema, type CloudSpeechEvent } from '@shared/cloud-speech'
import { LAST_THEM_SLOT, TRANSCRIPT_SLOT, askContext } from '@shared/session-context-request'
import { applyAskContext, createAskContextGate } from '../features/session-context/ask-context'
import { createMeetingContextRegistry, type FrameKey } from '../features/session-context/meeting-context-registry'
import { meetingPermissions } from '../features/session-context/wiring'
import { createBrainContextDispatch } from './context-dispatch'
import { unavailableBrainContextEnvelope, type BrainContextOwner } from './context-envelope'
import { ownerTypedResearchQuery } from './research-query'

vi.mock('electron')
vi.mock('./context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context')>()),
  areBrainContextRecordsCurrent: vi.fn(async () => true),
  areBrainContextSourcesCurrent: vi.fn(async () => true)
}))

const FRAME: FrameKey = { processId: 7, routingId: 2 }
const STARTED = 1_700_000_000_000
const HEX = 'a'.repeat(64)
const SECRET_LINE = 'SYNTHETIC-PRIVATE-MEETING-LINE budget is forty thousand'
const owner: BrainContextOwner = { authSessionGeneration: 2, contextRevision: 3, brainRevision: 4, profileKey: HEX }

function final(index: number, text: string): CloudSpeechEvent {
  return CloudSpeechEventSchema.parse({
    type: 'segment',
    captureId: '11111111-1111-4111-8111-111111111111',
    captureGeneration: 1,
    sequence: index,
    segment: {
      stream: { generation: 1, track: 'system', epoch: 1 },
      engine: 'deepgram-nova3',
      index,
      revision: 1,
      final: true,
      text,
      startMs: index * 1_000,
      endMs: index * 1_000 + 500
    }
  })
}

function registryWithTranscript() {
  const registry = createMeetingContextRegistry({
    resolveScope: (_frame, startedAt) => ({
      ownerKey: HEX,
      scope: { tenantId: 'a'.repeat(64), userId: HEX, sessionId: `meeting-${startedAt}` }
    }),
    permissions: () => meetingPermissions(false)
  })
  registry.ingestDelivered(FRAME, STARTED, final(1, SECRET_LINE))
  return registry
}

const parse = (over: Record<string, unknown>): AskStart =>
  AskStartSchema.parse({ id: 'r1', mode: 'answer', prompt: 'q', ...over })

/** The real path: applyAskContext (fills the transcript into req.prompt) then the brain dispatch with a research spy. */
async function run(over: Record<string, unknown>) {
  const recall = vi.fn(async (_q: string) => ({ status: 'no-results' as const }))
  const req = parse(over)
  const gate = createAskContextGate()
  const refusal = applyAskContext(req, { registry: registryWithTranscript(), frame: FRAME, redact: true }, gate)
  expect(refusal).toBeNull()
  const gather = vi.fn(async (_q: string, _s?: AbortSignal) => ({ blocks: [], sources: [] }))
  const dispatch = vi.fn()
  const brain = createBrainContextDispatch({
    getSettings: () => ({}) as Settings,
    currentOwner: () => owner,
    req,
    streams: new Map<string, { abort: () => void }>(),
    onError: vi.fn(),
    research: { question: gate.researchQuestion, gather },
    memoryServer: { recall }
  })
  brain.set(unavailableBrainContextEnvelope(owner))
  brain.dispatch(undefined, dispatch)
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
  return { req, gather, recall }
}

const withTranscriptSlot = (q: string): string => `${q}\n\ntranscript:\n"""\n${TRANSCRIPT_SLOT}\n"""`

describe('research query never carries meeting content (REVIEW-S1419-P1-1)', () => {
  it('a plain typed Ask researches exactly the typed question, and a transcript is present in the ledger', async () => {
    const { gather } = await run({ prompt: 'What is the synthetic roadmap?', inputOrigin: 'user-typed' })
    expect(gather).toHaveBeenCalledTimes(1)
    expect(gather.mock.calls[0][0]).toBe('What is the synthetic roadmap?')
  })

  it('a typed question over a live transcript: the prompt holds the transcript, the research query is never built from it', async () => {
    const { req, gather } = await run({
      prompt: withTranscriptSlot('What did they decide?'),
      inputOrigin: 'user-typed',
      context: askContext('manual')
    })
    expect(req.prompt).toContain(SECRET_LINE)
    for (const call of gather.mock.calls) expect(call[0]).not.toContain('SYNTHETIC-PRIVATE')
    expect(gather).not.toHaveBeenCalled()
  })

  it.each([
    'Which reference do we have about the pilot?',
    'Do we have a reference in the energy sector?',
    'Quelles références avons-nous dans la banque ?'
  ])('a typed question that takes the screen along in case it helps is asked, in its own words only: %s', async (q) => {
    const { gather, recall } = await run({ prompt: q, wantsScreenContext: true, inputOrigin: 'user-typed' })
    expect(gather.mock.calls.map((call) => call[0])).toEqual([q])
    expect(recall.mock.calls).toEqual([[q]])
  })

  it('"this" points at the screen only while the screen goes along', async () => {
    const question = { prompt: 'Do we have a reference for this sector?', inputOrigin: 'user-typed' }
    expect((await run(question)).gather.mock.calls.map((call) => call[0])).toEqual([question.prompt])
    expect((await run({ ...question, wantsScreenContext: true })).gather).not.toHaveBeenCalled()
  })

  it.each([
    ['suggest', { mode: 'suggest', context: askContext('conversation', { field: true }), inputOrigin: 'user-typed' }],
    ['vision', { mode: 'vision', prompt: 'what is on screen', inputOrigin: 'user-typed' }],
    [
      'assist',
      { prompt: withTranscriptSlot('assist'), context: askContext('conversation'), inputOrigin: 'user-typed' }
    ],
    [
      'fact-check',
      { kind: 'factcheck', prompt: `claim ${LAST_THEM_SLOT}`, context: askContext('manual'), inputOrigin: 'user-typed' }
    ],
    ['fact-check typed', { kind: 'factcheck', prompt: 'is this true', inputOrigin: 'user-typed' }],
    [
      'explain from transcript',
      { prompt: withTranscriptSlot('explain'), redactPrompt: true, context: askContext('manual') }
    ],
    ['coaching (redacted prompt)', { prompt: 'coach me', redactPrompt: true, inputOrigin: 'user-typed' }],
    ['ambient', { outputIntent: 'ambient', prompt: 'nudge', inputOrigin: 'user-typed' }],
    ['screen answer', { prompt: 'screen', wantsScreenContext: true, inputOrigin: 'user-typed' }],
    ['about the screen', { prompt: 'What does this slide say?', wantsScreenContext: true, inputOrigin: 'user-typed' }],
    ['spoken by owner', { prompt: 'spoken question', inputOrigin: 'user-spoken-by-owner' }],
    ['no origin mark', { prompt: 'unmarked question' }],
    ['pinned agent (cascade)', { prompt: 'follow up', agentOverride: 'x', inputOrigin: 'user-typed' }],
    ['pinned provider (cascade)', { prompt: 'follow up', providerOverride: 'dust', inputOrigin: 'user-typed' }]
  ])('%s never calls research', async (_name, over) => {
    const { gather } = await run(over as Record<string, unknown>)
    expect(gather).not.toHaveBeenCalled()
  })

  it('the memory-server recall query is the typed question only, never the transcript-filled prompt (QA212-10)', async () => {
    const typed = await run({ prompt: 'What is the synthetic roadmap?', inputOrigin: 'user-typed' })
    expect(typed.recall).toHaveBeenCalledWith('What is the synthetic roadmap?')
    const withTranscript = await run({
      prompt: withTranscriptSlot('What did they decide?'),
      inputOrigin: 'user-typed',
      context: askContext('manual')
    })
    expect(withTranscript.req.prompt).toContain(SECRET_LINE)
    expect(withTranscript.recall).not.toHaveBeenCalled()
  })

  it.each([
    ['suggest', { mode: 'suggest', context: askContext('conversation', { field: true }), inputOrigin: 'user-typed' }],
    ['vision', { mode: 'vision', prompt: 'x', inputOrigin: 'user-typed' }],
    ['fact-check', { kind: 'factcheck', prompt: 'claim', inputOrigin: 'user-typed' }],
    ['ambient', { outputIntent: 'ambient', prompt: 'nudge', inputOrigin: 'user-typed' }],
    ['redacted prompt', { prompt: 'coach', redactPrompt: true, inputOrigin: 'user-typed' }],
    ['no origin mark', { prompt: 'unmarked' }]
  ])('%s makes no remote recall (QA212-10)', async (_n, over) => {
    const { recall } = await run(over as Record<string, unknown>)
    expect(recall).not.toHaveBeenCalled()
  })

  it('redacts secrets from the captured question and caps it', () => {
    const key = 'sk-test-not-a-real-key-0123456789abcdef'
    const q = ownerTypedResearchQuery(parse({ prompt: `plan ${key} ${'x'.repeat(5000)}`, inputOrigin: 'user-typed' }))
    expect(q).not.toContain(key)
    expect(q?.length).toBeLessThanOrEqual(4000)
    expect(ownerTypedResearchQuery(parse({ prompt: '   ', inputOrigin: 'user-typed' }))).toBeUndefined()
  })
})
