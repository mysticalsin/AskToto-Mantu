/**
 * The cheap model hands a question over, driven through the real attempt region of index.ts (same extraction as
 * live-completion.test.ts). Only the transport and the window are replaced; the gate, the controller, the think
 * stripper and the completion path are the production ones.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { ThinkStripper } from './llm/think-strip'
import { classifyExhaustion } from './llm/exhaustion'
import { isProxyOperatorFault, isTransient, nextBackoff, stripProxyFaultMarker } from './llm/retry'
import type { StreamOptions } from './llm/shared'

// Loaded by name so this file still compiles where the module does not exist yet.
const modulePath = './llm/ask-step-up'
const stepUpModule = await import(modulePath).catch(() => null)

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(join(__dirname, 'index.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
let body: ts.Block | undefined
function visit(node: ts.Node): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(source) === 'attempt' &&
    node.initializer &&
    ts.isArrowFunction(node.initializer) &&
    ts.isBlock(node.initializer.body) &&
    node.initializer.body.getText(source).includes('finalizeSuccessfulAskStream(')
  ) {
    body = node.initializer.body
  }
  ts.forEachChild(node, visit)
}
visit(source)
if (!body) throw new Error('Production live attempt not found')
const statements = body.statements
const first = statements.findIndex(
  (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText(source) === 'startedAt')
)
const region = ts.transpileModule(
  statements
    .slice(first)
    .map((s) => s.getText(source))
    .join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }
).outputText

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
    new Function(...Object.keys(scope), region)(...Object.values(scope))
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
