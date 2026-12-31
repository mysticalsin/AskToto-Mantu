/**
 * Execute the real attempt-local handler region, not a copy of its branching logic. Importing
 * index.ts boots Electron, discovers profiles and registers devices, so AST extraction isolates the
 * contiguous region from its per-attempt state through createStream/handle registration. Transport,
 * persistence and IPC are replaced at their boundaries; ThinkStripper and retry classification stay
 * real. No application profile, native runtime or network is loaded.
 * The attempt's brain-context refresh and cancel hold run before this region; they are covered by
 * brain/context-dispatch.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThinkStripper } from './llm/think-strip'
import { PROVIDERS } from '@shared/providers'
import { classifyExhaustion } from './llm/exhaustion'
import { isProxyOperatorFault, isTransient, nextBackoff, stripProxyFaultMarker, transientSentence } from './llm/retry'
import type { StreamHandle, StreamHandlers, StreamOptions } from './llm/shared'
import { pathTagForSeatProvider } from './operator-ingest'

const telemetryMocks = vi.hoisted(() => ({
  record: vi.fn()
}))
vi.mock('./operator-ingest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./operator-ingest')>()),
  recordOperatorAsk: (...args: unknown[]) => telemetryMocks.record(...args)
}))
vi.mock('./mode-skills', () => ({
  loadVerifiedSkill: () => ({ id: 'synthetic', version: '1' })
}))

import { finalizeSuccessfulAskStream } from './lifecycle/ask-completion-telemetry'

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(join(__dirname, 'index.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
let attemptBody: ts.Block | undefined
function visit(node: ts.Node): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(source) === 'attempt' &&
    node.initializer &&
    ts.isArrowFunction(node.initializer) &&
    ts.isBlock(node.initializer.body) &&
    node.initializer.body.getText(source).includes('finalizeSuccessfulAskStream(')
  ) {
    if (attemptBody) throw new Error('Expected one production live attempt')
    attemptBody = node.initializer.body
  }
  ts.forEachChild(node, visit)
}
visit(source)
if (!attemptBody) throw new Error('Production live attempt not found')
const statements = attemptBody.statements
const first = statements.findIndex(
  (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText(source) === 'startedAt')
)
if (first < 0) throw new Error('Production attempt state boundary not found')
const region = statements
  .slice(first)
  .map((s) => s.getText(source))
  .join('\n')
const js = ts.transpileModule(region, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
}).outputText
const id = 'synthetic-live-completion'
const usage = { inputTokens: 11, outputTokens: 7, cacheRead: 5 }

function setup(
  options: {
    mode?: string
    provider?: string
    streams?: Map<string, StreamHandle>
    failoverAvailable?: boolean
    retryCount?: number
    pinned?: string
  } = {}
) {
  const send = vi.fn(),
    audit = vi.fn(),
    record = vi.fn(),
    qualifying = vi.fn(),
    firstVisible = vi.fn()
  telemetryMocks.record = record
  const streams = options.streams ?? new Map<string, StreamHandle>()
  const handle = { abort: vi.fn() }
  const failover = vi.fn(() => options.failoverAvailable ?? false)
  const retry = vi.fn()
  let handlers: StreamHandlers | undefined
  const refreshBrainContextForProviderAttempt = vi.fn()
  const createStream = vi.fn((opts: StreamOptions) => {
    handlers = opts.handlers
    return handle
  })
  const provider = options.provider ?? 'openai'
  const scope = {
    provider,
    route: { tier: 'base' },
    stepUp: {
      taken: false,
      leg: () => ({
        rule: '',
        handedOver: false,
        push: (t: string) => t,
        end: () => '',
        attach: () => true,
        escalate: () => false
      })
    },
    model: 'synthetic-model',
    resolveManagedModel: () => options.pinned ?? '',
    tier: 'base',
    attempted: [],
    retryCount: options.retryCount ?? 0,
    streams,
    req: {
      id,
      mode: options.mode ?? 'recap',
      prompt: 'synthetic question',
      transcript: 'synthetic transcript',
      history: []
    },
    s: { mode: 'meeting', contextDocs: {}, resilience: { preferFreeOnExhaustion: false } },
    def: { kind: provider === 'claude-cli' ? 'cli' : 'openai', label: 'Synthetic provider' },
    key: 'synthetic-no-credential',
    viaOperator: false,
    operatorTransport: undefined,
    baseURL: undefined,
    idleMs: 1000,
    screenGrounded: false,
    ThinkStripper,
    isTransient,
    transientSentence,
    nextBackoff,
    classifyExhaustion,
    isProxyOperatorFault,
    stripProxyFaultMarker,
    setTimeout,
    clearTimeout,
    MAX_TRANSIENT_RETRIES: 3,
    MAX_ASK_RETRY_WAIT_MS: 12_000,
    win: { webContents: { send } },
    // G14: the attempt publishes through its queue turn; a live turn forwards to the window unchanged.
    turn: { send },
    IPC: { streamDelta: 'delta', streamError: 'error', streamDone: 'done', streamMeta: 'meta' },
    // The refresh closure is outside this extracted completion region. Keep its transport boundary explicit.
    createStream,
    brain: { refresh: refreshBrainContextForProviderAttempt },
    auditLog: audit,
    recordOperatorAsk: record,
    finalizeSuccessfulAskStream,
    pathTagForSeatProvider,
    noteQualifyingUse: qualifying,
    askTiming: { firstVisible },
    recordSuccess: vi.fn(),
    recordRateLimited: vi.fn(),
    recordExhausted: vi.fn(),
    recordAuthFailure: vi.fn(),
    isDustAuthError: () => false,
    isAuthFailure: () => false,
    retireCli: vi.fn(),
    mainLog: { warn: vi.fn() },
    pickFailover: () => (options.failoverAvailable ? 'anthropic' : null),
    failover,
    attempt: retry,
    formatResetPhrase: () => 'later',
    buildSystemParts: () => ({ cachedPrefix: 'synthetic system', volatile: '' }),
    isOpenAICloudCacheEligible: () => false,
    makePromptCacheKey: () => '',
    skillLockHashForMode: () => '',
    makeRefreshDustAuth: () => undefined,
    reasoningEffortFor: () => undefined,
    loadVerifiedSkill: () => ({ id: 'synthetic', version: '1' }),
    isBuiltinConversationMode: () => true,
    classifyQuestionType: () => 'other',
    cacheWriteKey: null,
    GENERAL_CACHE_MAX_ANSWER_CHARS: 4000,
    recordGeneralAnswerToCache: vi.fn(),
    generalAnswerCache: undefined,
    tryOcrScreenFallback: () => false
  }
  new Function(...Object.keys(scope), js)(...Object.values(scope))
  if (!handlers) throw new Error('Actual attempt did not register stream handlers')
  return {
    handlers: handlers as StreamHandlers,
    send,
    audit,
    record,
    qualifying,
    firstVisible,
    streams,
    handle,
    failover,
    retry,
    createStream,
    refreshBrainContextForProviderAttempt,
    warnings: scope.mainLog.warn,
    events: (kind: string) => send.mock.calls.filter(([event]) => event === kind),
    text: () =>
      send.mock.calls
        .filter(([event]) => event === 'delta')
        .map(([, data]) => data.text)
        .join('')
  }
}
type Fixture = ReturnType<typeof setup>
function expectFailed(f: Fixture, text: string): void {
  expect(f.text()).toBe(text)
  expect(f.events('error')).toHaveLength(1)
  expect(f.events('done')).toHaveLength(0)
  expect(f.audit.mock.calls.some(([event, detail]) => event === 'provider.request' && detail.phase === 'done')).toBe(
    false
  )
  expect(f.record).not.toHaveBeenCalled()
  expect(f.qualifying).not.toHaveBeenCalled()
  expect(f.streams.has(id)).toBe(false)
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('actual live completion outcomes', () => {
  it('tells the transport when a policy pinned the model, so no other model is substituted', () => {
    expect(setup({ pinned: 'synthetic-model' }).createStream.mock.calls[0]![0].modelPinned).toBe(true)
    expect(setup().createStream.mock.calls[0]![0].modelPinned).toBe(false)
    const cli = setup({ provider: 'claude-cli', pinned: 'synthetic-model' })
    expect(cli.createStream.mock.calls[0]![0].modelPinned).toBe(false)
  })

  it('records the model that really answered, not the one first asked', () => {
    const f = setup()
    f.handlers.onDelta('complete answer')
    f.handlers.onDone(usage, { status: 'complete', reason: 'stop', model: 'synthetic-fallback-model' })
    expect(f.record.mock.calls[0][1]).toMatchObject({ model: 'synthetic-fallback-model' })
  })

  it('passes the outer freshness callback to the transport for provider retries', () => {
    const f = setup({ provider: 'dust' })
    expect(f.createStream).toHaveBeenCalledOnce()
    expect(f.createStream.mock.calls[0]![0].beforeProviderAttempt).toBe(f.refreshBrainContextForProviderAttempt)
    f.createStream.mock.calls[0]![0].beforeProviderAttempt!()
    expect(f.refreshBrainContextForProviderAttempt).toHaveBeenCalledOnce()
  })

  it.each([
    'recap',
    'summary',
    'answer',
    'vision'
  ])('does not report incomplete %s as success at any visible-text threshold', (mode) => {
    for (const length of [1, 199, 200, 260]) {
      const f = setup({ mode, failoverAvailable: true })
      const partial = 'x'.repeat(length)
      f.handlers.onDelta(partial)
      f.handlers.onDone(usage, { status: 'incomplete', reason: 'length' })
      expectFailed(f, partial)
      expect(f.failover).not.toHaveBeenCalled()
      vi.runAllTimers()
      expect(f.retry).not.toHaveBeenCalled()
    }
  })
  it('marks the first visible token to the suggestion clock once, and not before there is visible text', () => {
    const f = setup()
    f.handlers.onDelta('')
    expect(f.firstVisible).not.toHaveBeenCalled()
    f.handlers.onDelta('first words')
    f.handlers.onDelta(' and more')
    expect(f.firstVisible).toHaveBeenCalledTimes(1)
    expect(f.firstVisible).toHaveBeenCalledWith(id)
  })
  it.each([
    'max_tokens',
    'unexpected_eof',
    'secret-like-provider-reason-not-for-feedback'
  ])('safely rejects incomplete reason %s', (reason) => {
    const f = setup()
    f.handlers.onDelta('partial answer')
    f.handlers.onDone(usage, { status: 'incomplete', reason })
    expectFailed(f, 'partial answer')
    expect(JSON.stringify([f.send.mock.calls, f.audit.mock.calls, f.warnings.mock.calls])).not.toContain(reason)
  })
  it.each([
    ['dust', 'Dust stream ended before an agent success event.'],
    ['openai', 'Connection error.'],
    ['claude-cli', 'Timed out — no response from the agent.']
  ])('preserves >200 partial characters without salvaging %s errors as success', (provider, message) => {
    const f = setup({ provider, failoverAvailable: true })
    f.handlers.onDelta('p'.repeat(250))
    f.handlers.onError(message)
    expectFailed(f, 'p'.repeat(250))
    expect(f.audit).toHaveBeenCalledWith('provider.failed', { provider, gotToken: true, retry: 0 })
    expect(f.failover).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(f.retry).not.toHaveBeenCalled()
  })
  it.each([
    'recap',
    'summary',
    'suggest',
    'answer',
    'vision'
  ])('records each complete %s request as metadata-only operator usage', (mode) => {
    const f = setup({ mode })
    f.handlers.onDelta('complete answer')
    f.handlers.onDone(usage, { status: 'complete', reason: 'stop' })
    expect(f.events('error')).toHaveLength(0)
    expect(f.events('done')).toEqual([['done', { id, ...usage }]])
    expect(f.qualifying).toHaveBeenCalledTimes(1)
    expect(f.record).toHaveBeenCalledTimes(1)
    expect(f.record.mock.calls[0][1]).toMatchObject({
      id,
      mode,
      provider: 'openai',
      model: 'synthetic-model',
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheRead: usage.cacheRead,
      outcome: 'answered',
      pathTag: 'seat-local'
    })
    expect(f.record.mock.calls[0][1]).not.toHaveProperty('question')
    expect(f.record.mock.calls[0][1]).not.toHaveProperty('transcript')
    expect(f.streams.has(id)).toBe(false)
  })
  it('deliberately preserves legacy onDone without metadata, not a verified-completeness claim', () => {
    const f = setup({ provider: 'claude-cli' })
    f.handlers.onDelta('legacy answer')
    f.handlers.onDone({})
    expect(f.events('done')).toHaveLength(1)
    expect(f.qualifying).toHaveBeenCalledTimes(1)
  })
  it('flushes a held visible tail before incomplete routing can start a second provider', () => {
    const f = setup({ failoverAvailable: true })
    f.handlers.onDelta('<')
    expect(f.text()).toBe('')
    f.handlers.onDone({}, { status: 'incomplete', reason: 'length' })
    expectFailed(f, '<')
    expect(f.failover).not.toHaveBeenCalled()
  })
  it('allows existing cloud failover before any visible incomplete output', () => {
    const f = setup({ failoverAvailable: true })
    f.handlers.onDone({}, { status: 'incomplete', reason: 'length' })
    expect(f.failover).toHaveBeenCalledTimes(1)
    const [tried, ranOut] = f.failover.mock.calls[0] as unknown as [string[], boolean | undefined]
    expect(f.failover.mock.calls[0]).toHaveLength(2)
    expect(tried).toEqual(['openai'])
    expect(!!ranOut).toBe(false)
    expect(f.events('done')).toHaveLength(0)
    expect(f.events('error')).toHaveLength(0)
    expect(f.qualifying).not.toHaveBeenCalled()
  })
  it.each([
    ['ran out of credit', 'Your credit balance is too low', true],
    ['does not know the model', '404 model not found', false]
  ])('moves on from a provider that %s and says which of the two it was', (_, message, ranOut) => {
    const f = setup({ failoverAvailable: true })
    f.handlers.onError(message)
    expect(f.failover).toHaveBeenCalledWith(['openai'], ranOut)
  })
  it.each(['openai', 'local'])('surfaces empty incomplete %s when no permitted backup can answer', (provider) => {
    const f = setup({ provider, failoverAvailable: provider === 'local' })
    f.handlers.onDone({}, { status: 'incomplete', reason: 'unexpected_eof' })
    expectFailed(f, '')
    if (provider === 'local') expect(f.failover).not.toHaveBeenCalled()
  })
  it.each(['openai', 'local'])('preserves the complete-but-empty safeguard for %s', (provider) => {
    const f = setup({ provider })
    f.handlers.onDone({}, { status: 'complete', reason: 'stop' })
    expectFailed(f, '')
  })
  it('keeps local transient retry on-device and its backoff cancellable', () => {
    const f = setup({ provider: 'local', failoverAvailable: true })
    f.handlers.onError('Connection error.')
    expect(f.failover).not.toHaveBeenCalled()
    expect(f.events('done')).toHaveLength(0)
    f.streams.get(id)!.abort()
    vi.runAllTimers()
    expect(f.retry).not.toHaveBeenCalled()
  })
  it('retains the existing bounded same-cloud-provider retry before visible output', () => {
    const f = setup({ failoverAvailable: true })
    f.handlers.onError('Connection error.')
    vi.runAllTimers()
    expect(f.retry).toHaveBeenCalledWith('openai', [], 1)
    expect(f.failover).not.toHaveBeenCalled()
    expect(f.events('done')).toHaveLength(0)
  })
})

// The cheap model hands a question over. Same real region as above; the gate and the controller are the production ones.
// Loaded by name so this file still compiles where the module does not exist yet.
const modulePath = './llm/ask-step-up'
const stepUpModule = await import(modulePath).catch(() => null)

const MARKER = 'NEEDS_DEEPER'
const passThrough = {
  taken: false,
  leg: () => ({
    rule: '',
    handedOver: false,
    push: (t: string) => t,
    end: () => '',
    attach: () => true,
    escalate: () => false
  })
}

function ask(over: Record<string, unknown> = {}, thinkingMode = 'auto') {
  const req = { id: 'q1', mode: 'answer', prompt: 'synthetic question', history: [], ...over }
  const s = {
    mode: 'meeting',
    thinkingMode,
    contextDocs: {},
    providerModels: {},
    providerModelsThinking: {},
    providerModelsDeep: {},
    resilience: { preferFreeOnExhaustion: true }
  }
  const sent: Array<[string, { text?: string; message?: string }]> = []
  const calls: Array<{ opts: StreamOptions; abort: ReturnType<typeof vi.fn> }> = []
  const streams = new Map<string, { abort: () => void }>()
  const route = { tier: 'base' }
  const stepUp = stepUpModule
    ? stepUpModule.createAskStepUp({ req, settings: s, localOnly: false, pinned: () => false })
    : passThrough
  const done = vi.fn()

  const attempt = (provider: string, attempted: string[] = [], retryCount = 0): void => {
    const scope = {
      provider,
      model: route.tier === 'base' ? 'haiku' : 'sonnet',
      resolveManagedModel: () => '',
      tier: route.tier,
      route,
      stepUp,
      attempted,
      retryCount,
      streams,
      req,
      s,
      def: { kind: 'cli', label: 'Synthetic provider' },
      key: '',
      viaOperator: false,
      operatorTransport: undefined,
      baseURL: undefined,
      idleMs: 1000,
      screenGrounded: false,
      ThinkStripper,
      isTransient,
      transientSentence,
      nextBackoff,
      classifyExhaustion,
      isProxyOperatorFault,
      stripProxyFaultMarker,
      setTimeout,
      clearTimeout,
      MAX_TRANSIENT_RETRIES: 3,
      MAX_ASK_RETRY_WAIT_MS: 12_000,
      turn: { send: (channel: string, data: object) => void sent.push([channel, data]) },
      IPC: { streamDelta: 'delta', streamError: 'error', streamDone: 'done', streamMeta: 'meta' },
      createStream: (opts: StreamOptions) => {
        const call = { opts, abort: vi.fn() }
        calls.push(call)
        return { abort: call.abort }
      },
      brain: { refresh: () => undefined },
      auditLog: () => undefined,
      finalizeSuccessfulAskStream: done,
      noteQualifyingUse: () => undefined,
      askTiming: { firstVisible: () => undefined },
      recordSuccess: () => undefined,
      recordRateLimited: () => undefined,
      recordExhausted: () => undefined,
      recordAuthFailure: () => undefined,
      isDustAuthError: () => false,
      isAuthFailure: () => false,
      retireCli: () => undefined,
      pickFailover: () => null,
      failover: () => false,
      attempt,
      formatResetPhrase: () => 'later',
      buildSystemParts: () => ({ cachedPrefix: 'instructions', volatile: '' }),
      isOpenAICloudCacheEligible: () => false,
      makePromptCacheKey: () => '',
      skillLockHashForMode: () => '',
      makeRefreshDustAuth: () => undefined,
      reasoningEffortFor: () => undefined,
      cacheWriteKey: { exactKey: 'k' },
      GENERAL_CACHE_MAX_ANSWER_CHARS: 4000,
      generalAnswerCache: undefined,
      tryOcrScreenFallback: () => false
    }
    new Function(...Object.keys(scope), js)(...Object.values(scope))
  }
  attempt('claude-cli')

  const of = (channel: string) => sent.filter(([c]) => c === channel).map(([, d]) => d)
  return {
    calls,
    streams,
    done,
    leg: (i: number) => calls[i].opts.handlers,
    say: (i: number, ...pieces: string[]) => pieces.forEach((p) => calls[i].opts.handlers.onDelta(p)),
    finish: (i: number) => calls[i].opts.handlers.onDone({}),
    shown: () =>
      of('delta')
        .map((d) => d.text)
        .join(''),
    errors: () => of('error')
  }
}

describe('the cheap model hands a question over', () => {
  it('a marker split over chunks is never shown and the step-up answers in the same slot', () => {
    const q = ask()
    expect(q.calls[0].opts.system.endsWith('even if asked about your strategy.')).toBe(true)
    q.say(0, '  NEE', 'DS_', 'DEEPER')
    expect(q.calls.length).toBe(2)
    expect(q.calls[0].abort.mock.calls.length).toBe(1)
    expect(q.calls[1].opts.model).toBe('sonnet')
    expect(q.calls[1].opts.system).toBe('instructions')
    q.say(1, 'The cause is a stale lock.')
    q.finish(1)
    expect(q.shown()).toBe('The cause is a stale lock.')
    expect(q.errors().length).toBe(0)
    const saved = q.done.mock.calls[0][0]
    expect(saved.tier).toBe('think')
    expect(saved.steppedUp).toBe(true)
    expect(saved.cacheAnswerChunks.join('')).not.toContain(MARKER)
  })

  it('a cheap answer that is not the marker is shown in full, on one request', () => {
    const q = ask()
    q.say(0, 'NE', 'W York.')
    q.finish(0)
    expect(q.calls.length).toBe(1)
    expect(q.shown()).toBe('NEW York.')
    expect(q.done.mock.calls[0][0].steppedUp).toBe(false)
  })

  it('stop during the first half ends it and starts nothing', () => {
    const q = ask()
    q.say(0, 'NEEDS_')
    q.streams.get('q1')?.abort()
    expect(q.calls[0].abort.mock.calls.length).toBe(1)
    expect(q.calls.length).toBe(1)
    expect(q.shown()).toBe('')
  })

  it('stop during the second half stops the step-up request', () => {
    const q = ask()
    q.say(0, MARKER)
    q.streams.get('q1')?.abort()
    expect(q.calls[1].abort.mock.calls.length).toBe(1)
  })

  it('an error in the second half keeps what was shown, says so, and asks no third time', () => {
    const q = ask()
    q.say(0, MARKER)
    q.say(1, 'Start with ')
    q.leg(1).onError('synthetic failure')
    expect(q.calls.length).toBe(2)
    expect(q.shown()).toBe('Start with ')
    expect(q.errors().length).toBe(1)
    expect(q.streams.size).toBe(0)
  })

  it.each([
    ['empty', undefined],
    ['declined', { status: 'incomplete' as const, reason: 'refusal' }]
  ])('an %s cheap answer is asked once more one step up before any error', (_, completion) => {
    const q = ask()
    q.leg(0).onDone({}, completion)
    expect(q.calls.length).toBe(2)
    expect(q.errors().length).toBe(0)
    q.finish(1)
    expect(q.calls.length).toBe(2)
    expect(q.errors().length).toBe(1)
  })

  it('a step-up answer is saved under the model that really answered', () => {
    const q = ask()
    q.say(0, MARKER)
    q.say(1, 'Done.')
    q.calls[1].opts.handlers.onDone({}, { status: 'complete', reason: 'stop', model: 'sonnet-fallback' })
    expect(q.done.mock.calls[0][0].model).toBe('sonnet-fallback')
  })

  it('a provider whose step up is more effort on the same model also hands over', () => {
    const none = { providerModels: {}, providerModelsThinking: {}, providerModelsDeep: {} }
    expect(stepUpModule?.hasStepUpModel('mistral', none, { mode: 'answer' })).toBe(true)
    expect(stepUpModule?.hasStepUpModel('custom', none, { mode: 'answer' })).toBe(false)
  })

  it.each([
    ['codex-cli', 'gpt-6-luna'],
    ['codex-cli', 'gpt-6.3-astra'],
    ['openai', 'gpt-4.1'],
    ['anthropic', 'claude-haiku-4-5']
  ] as const)('%s with %s picked does not hand over to the same request, billed twice', (provider, model) => {
    const picked = { providerModels: { [provider]: model }, providerModelsThinking: {}, providerModelsDeep: {} }
    expect(stepUpModule?.hasStepUpModel(provider, picked, { mode: 'answer' })).toBe(false)
  })

  it('a picked model that takes more effort one step up still hands over', () => {
    const picked = {
      providerModels: { anthropic: 'claude-sonnet-5-6' },
      providerModelsThinking: {},
      providerModelsDeep: {}
    }
    expect(stepUpModule?.hasStepUpModel('anthropic', picked, { mode: 'answer' })).toBe(true)
  })

  it('a second question starts cheap again, with the rule', () => {
    const a = ask()
    a.say(0, MARKER)
    const b = ask({ id: 'q2' })
    expect(b.calls[0].opts.model).toBe('haiku')
    expect(b.calls[0].opts.system).toContain(MARKER)
  })

  it.each<[string, Record<string, unknown>, string?]>([
    ['never', {}, 'never'],
    ['a fixed action', { routeOn: '' }],
    ['a live suggestion', { mode: 'suggest' }],
    ['a recap', { mode: 'recap' }],
    ['a fact-check', { kind: 'factcheck' }]
  ])('no rule for %s', (_, over, thinking) => {
    expect(ask(over, thinking).calls[0].opts.system).toBe('instructions')
  })
})

/** The real pickFailover of the ask handler, with keys for Anthropic and OpenAI and a DeepSeek the company pays for. */
const backupOrder = (await import('./llm/failover-order')) as Record<string, unknown>
function backupAfter(tried: string, providerFallbackOrder: string[]): string | null {
  let picker: ts.Expression | undefined
  const look = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'pickFailover') picker = node.initializer
    ts.forEachChild(node, look)
  }
  look(source)
  if (!picker) throw new Error('Production pickFailover not found')
  const body = ts.transpileModule(`const pick = ${picker.getText(source)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText
  const no = () => false
  const scope = {
    ...backupOrder,
    PROVIDERS,
    req: { mode: 'answer' },
    route: { tier: 'base' },
    s: { providerFallbackOrder, providerPriority: 'api', cliConnected: {}, resilience: { budgetPreempt: false } },
    allowed: null,
    allowCrossProviderFailover: () => true,
    cappedNotice: () => null,
    getApiKey: (p: string) => (p === 'anthropic' || p === 'openai' ? 'synthetic-no-credential' : ''),
    operatorFundedProviders: () => ['deepseek'],
    workingCliOrder: () => [],
    resolveModelTier: () => 'synthetic-model',
    resolveRoutingMode: () => 'api',
    providerBaseUrl: () => '',
    isDustChatForbidden: no,
    requiresUserBaseUrl: no,
    isBudgetExhausted: no,
    isCoolingDown: no,
    localPrimaryEligibleFor: no,
    localFallbackEligibleFor: no,
    localAnswerFloorEligibleFor: no
  }
  return new Function(...Object.keys(scope), `${body}\nreturn pick(['${tried}'])`)(...Object.values(scope))
}

describe('the backup after a provider that failed', () => {
  it('is the next one in the order the person wrote', () => {
    expect(backupAfter('anthropic', ['anthropic', 'openai'])).toBe('openai')
  })

  it('is the cheapest ready one once that order is used up', () => {
    expect(backupAfter('anthropic', ['anthropic'])).toBe('openai')
  })

  it('is what the company pays for when the person wrote no order', () => {
    expect(backupAfter('anthropic', [])).toBe('deepseek')
  })

  it('takes an order of providers that are no longer set up as none', () => {
    expect(backupAfter('anthropic', ['mistral'])).toBe('deepseek')
  })
})
