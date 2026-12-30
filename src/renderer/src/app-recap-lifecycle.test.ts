import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { AnswerState } from './state'
import type { SaveDraftTranscriptResult, SaveMeeting, TranscriptLine } from '@shared/ipc'
import { readModuleSource } from '../../test-helpers/module-source'
import { recapPersistAction } from './lib/transcript'
import { startDraftAutosave } from './lib/draft-autosave'
import { meetingNotes } from './lib/meeting-notes-live'
import { errorWithSavedNote, saveRevokedMeeting } from './lib/revoked-meeting-save'
import { retiringMeeting } from './lib/retiring-meeting'
import * as meetingSession from './lib/meeting-session'
import { createLatestGate } from './lib/latest-request'
import { STOP_STILL_FINISHING_MSG, createStartWatchdog, type StartWatchdog } from './lib/listen-toggle'
import { LISTEN_RIGHTS_MSG, rememberRights, runPendingStart, type RightsEntry } from './lib/listen-preflight'
import { createSurfaceExit, createViewSetter, type ViewRequestListener } from './lib/surface-exit'
import { openedMeetingStillWanted, withWrittenRecap } from './lib/past-meeting'
import { IDLE_SESSION, meetingSessionNext } from './lib/meeting-session'
import { QUIT_DRAIN_CAP_MS, askBeforeDroppingSpeech, drainWithCap } from './lib/quit-flush'
import { signInWallRequired } from '@shared/sso-onboarding'
import {
  OwnedOperationGate,
  RecapWriteCoordinator,
  beginOwnedMeetingExit,
  persistRecapOnExit,
  recapFileIdentity,
  retireRecapWriteKeys
} from './lib/recap-write-coordinator'
import { resolveReviewRecap } from './lib/review-recap'
import { keepGainedOwners } from '@shared/recap-saved-owners'
import { draftWithFileOwners } from './components/review/useReviewLines'
import { freshMeetingPauseClock, savedLengthMs } from './lib/meeting-clock'
import { coldCallSummarySelected } from './lib/mode-summary-gate'
import { classifiedLiveMode, savedRecapMode } from './lib/modes-used'

// Execute the application's actual boundary callbacks without importing App (which boots many hooks).
const rendererSources = (
  [
    ['./App', ts.ScriptKind.TSX],
    ['./lib/save-failure', ts.ScriptKind.TS],
    ['./features/answer/useAskController', ts.ScriptKind.TS],
    ['./features/answer/useQuickActions', ts.ScriptKind.TS],
    ['./features/answer/AnswerContainer', ts.ScriptKind.TSX],
    ['./features/bar/AppGates', ts.ScriptKind.TSX],
    ['./features/bar/useOverlayChrome', ts.ScriptKind.TS],
    ['./features/bar/useGlobalHotkeys', ts.ScriptKind.TS],
    ['./features/bar/BarContainer', ts.ScriptKind.TSX]
  ] as const
).map(([specifier, kind]) => {
  const mod = readModuleSource(__dirname, specifier)
  return ts.createSourceFile(mod.path, mod.text, ts.ScriptTarget.Latest, true, kind)
})
const app = rendererSources[0]!

const owningSourceCache = new Map<string, ts.SourceFile>()

function owningSource(name: string): ts.SourceFile {
  const cached = owningSourceCache.get(name)
  if (cached) return cached
  const hits = rendererSources.filter((source) => {
    let found = false
    const visit = (node: ts.Node): void => {
      if (found) return
      const declared =
        (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) ||
        (ts.isFunctionDeclaration(node) && node.name?.text === name)
      if (declared) {
        found = true
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return found
  })
  if (hits.length !== 1) throw new Error(`Expected one ${name} declaration, found ${hits.length}`)
  owningSourceCache.set(name, hits[0]!)
  return hits[0]!
}
const review = ts.createSourceFile(
  'Review.tsx',
  readFileSync(join(__dirname, 'components/Review.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
)

function uniqueNode(source: ts.SourceFile, predicate: (node: ts.Node) => boolean): ts.Node {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (predicate(node)) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (found.length !== 1) throw new Error(`Expected one actual callback boundary, found ${found.length}`)
  return found[0]!
}

const namedExpressionCache = new WeakMap<ts.SourceFile, Map<string, string>>()

function namedExpression(source: ts.SourceFile, name: string): string {
  let byName = namedExpressionCache.get(source)
  if (!byName) {
    byName = new Map()
    namedExpressionCache.set(source, byName)
  }
  const cached = byName.get(name)
  if (cached !== undefined) return cached
  const node = uniqueNode(
    source,
    (node) =>
      (ts.isVariableDeclaration(node) && node.name.getText(source) === name) ||
      (ts.isFunctionDeclaration(node) && node.name?.text === name)
  )
  let expr: string
  if (ts.isFunctionDeclaration(node)) {
    expr = node.getText(source).replace(/^export\s+/, '')
  } else {
    if (!ts.isVariableDeclaration(node) || !node.initializer) throw new Error(`Missing ${name} initializer`)
    const initializer = node.initializer
    expr = (
      ts.isCallExpression(initializer) && initializer.expression.getText(source) === 'useCallback'
        ? initializer.arguments[0]!
        : initializer
    ).getText(source)
  }
  byName.set(name, expr)
  return expr
}

const compiledScripts = new Map<string, vm.Script>()

function evaluate<T>(expression: string, context: vm.Context): T {
  context.startUnlessRightsOff ??= (_source: unknown, _notify: unknown, start: () => void) => start()
  if (!context.rightsStart) {
    const remembered = { current: null as RightsEntry | null }
    const notifyFor = (entry: RightsEntry) =>
      rememberRights(remembered, entry, (m) => (context.setOperatorGateNotice as (m: string) => void)(m))
    context.rightsStart = {
      refuseTo: notifyFor,
      sourceFor: (saved: unknown) => saved ?? 'both',
      forMeeting: (saved: unknown) => saved,
      spend: (source: unknown) => source,
      start: (entry: RightsEntry, source: unknown, run: () => void) =>
        (context.startUnlessRightsOff as (...a: unknown[]) => void)(source, notifyFor(entry), run),
      runPending: (handlers: Record<RightsEntry, () => void>, listening: boolean) =>
        runPendingStart(remembered, handlers, listening)
    }
  }
  if (!('settings' in context)) context.settings = undefined
  context.signInWallRequired ??= signInWallRequired
  context.setOperatorGateNotice ??= () => undefined
  // A join of the Stop drain asks before it drops waiting speech; a late yes calls the newest startListen.
  context.askBeforeDroppingSpeech ??= askBeforeDroppingSpeech
  context.navigationGuard ??= { request: async () => 'cancel' }
  context.startListenRef ??= {
    current: (...args: unknown[]) => (context.startListen as (...a: unknown[]) => void)(...args)
  }
  let script = compiledScripts.get(expression)
  if (!script) {
    const code = ts.transpileModule(`globalThis.result = (${expression});`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
    }).outputText
    script = new vm.Script(code)
    compiledScripts.set(expression, script)
  }
  script.runInContext(context, { timeout: 1_000 })
  return context.result as T
}

function callback<T>(name: string, context: vm.Context, source = owningSource(name)): T {
  return evaluate<T>(namedExpression(source, name), context)
}

const appEffectCache = new Map<string, string>()

function appEffectExpression(needle: string): string {
  let expr = appEffectCache.get(needle)
  if (expr === undefined) {
    const effect = uniqueNode(
      app,
      (node) =>
        ts.isCallExpression(node) &&
        node.expression.getText(app) === 'useEffect' &&
        (node.arguments[0]?.getText(app).includes(needle) ?? false)
    ) as ts.CallExpression
    expr = effect.arguments[0]!.getText(app)
    appEffectCache.set(needle, expr)
  }
  return expr
}

const reviewPropCache = new Map<string, string>()

function reviewProp<T>(name: string, context: vm.Context): T {
  let expr = reviewPropCache.get(name)
  if (expr === undefined) {
    const prop = uniqueNode(
      app,
      (node) =>
        ts.isJsxAttribute(node) &&
        node.name.getText(app) === name &&
        ts.isJsxAttributes(node.parent) &&
        (ts.isJsxSelfClosingElement(node.parent.parent) || ts.isJsxOpeningElement(node.parent.parent)) &&
        node.parent.parent.tagName.getText(app) === 'Review'
    ) as ts.JsxAttribute
    if (!prop.initializer || !ts.isJsxExpression(prop.initializer) || !prop.initializer.expression) {
      throw new Error(`Review ${name} is not an executable prop expression`)
    }
    expr = prop.initializer.expression.getText(app)
    reviewPropCache.set(name, expr)
  }
  return evaluate<T>(expr, context)
}

const reviewJsxHandlerCache = new Map<string, string>()

function reviewJsxHandler(
  tagName: string,
  attributeName: string,
  options: { ariaLabel?: string; calls?: string } = {}
): string {
  const key = `${tagName}\0${attributeName}\0${options.ariaLabel ?? ''}\0${options.calls ?? ''}`
  const cached = reviewJsxHandlerCache.get(key)
  if (cached !== undefined) return cached
  const attribute = uniqueNode(review, (node) => {
    if (!ts.isJsxAttribute(node) || node.name.getText(review) !== attributeName) return false
    const attributes = node.parent
    if (!ts.isJsxAttributes(attributes)) return false
    const owner = attributes.parent
    if (
      (!ts.isJsxOpeningElement(owner) && !ts.isJsxSelfClosingElement(owner)) ||
      owner.tagName.getText(review) !== tagName
    )
      return false
    if (options.ariaLabel) {
      const label = owner.attributes.properties.find(
        (property): property is ts.JsxAttribute =>
          ts.isJsxAttribute(property) && property.name.getText(review) === 'aria-label'
      )
      if (!label?.initializer || !ts.isStringLiteral(label.initializer) || label.initializer.text !== options.ariaLabel)
        return false
    }
    if (options.calls) {
      let foundCall = false
      const visit = (candidate: ts.Node): void => {
        if (
          ts.isCallExpression(candidate) &&
          ((ts.isIdentifier(candidate.expression) && candidate.expression.text === options.calls) ||
            (ts.isPropertyAccessExpression(candidate.expression) && candidate.expression.name.text === options.calls))
        )
          foundCall = true
        ts.forEachChild(candidate, visit)
      }
      visit(node)
      if (!foundCall) return false
    }
    return true
  }) as ts.JsxAttribute
  if (!attribute.initializer || !ts.isJsxExpression(attribute.initializer) || !attribute.initializer.expression) {
    throw new Error(`Review ${tagName}.${attributeName} is not an executable callback`)
  }
  const expr = attribute.initializer.expression.getText(review)
  reviewJsxHandlerCache.set(key, expr)
  return expr
}

const optionalReviewExpressionCache = new Map<string, string | null>()

function optionalReviewExpression(name: string): string | null {
  if (optionalReviewExpressionCache.has(name)) return optionalReviewExpressionCache.get(name)!
  let found = false
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) && node.name.getText(review) === name) ||
      (ts.isFunctionDeclaration(node) && node.name?.text === name)
    )
      found = true
    ts.forEachChild(node, visit)
  }
  visit(review)
  const result = found ? namedExpression(review, name) : null
  optionalReviewExpressionCache.set(name, result)
  return result
}

function reviewEffectExpression(predicate: (callback: ts.ArrowFunction) => boolean): string {
  const effect = uniqueNode(
    review,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText(review) === 'useEffect' &&
      node.arguments[0] !== undefined &&
      ts.isArrowFunction(node.arguments[0]) &&
      predicate(node.arguments[0])
  ) as ts.CallExpression
  return effect.arguments[0]!.getText(review)
}

function reviewUseRef(name: string, renderValues: Record<string, unknown>): { current: unknown } | undefined {
  const initializer = optionalReviewExpression(name)
  if (!initializer) return undefined
  return evaluate<{ current: unknown }>(
    initializer,
    vm.createContext({ ...renderValues, useRef: (current: unknown) => ref(current) })
  )
}

let cachedReviewEditBody: string | null = null

function reviewEditBody(): string {
  if (cachedReviewEditBody !== null) return cachedReviewEditBody
  const optionalDraftHandler = optionalReviewExpression('handleRecapDraftChange') ?? 'undefined'
  const savedPathRefEffect = reviewEffectExpression((callback) => {
    let matches = false
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.expression.getText(review) === 'savedPathRef' &&
        node.left.name.text === 'current' &&
        node.right.getText(review) === 'savedPath'
      )
        matches = true
      ts.forEachChild(node, visit)
    }
    visit(callback)
    return matches
  })
  const savedPathResetEffect = reviewEffectExpression((callback) => {
    const calls = new Set<string>()
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text)
      ts.forEachChild(node, visit)
    }
    visit(callback)
    return calls.has('setEditingRecap') && calls.has('setEditedRecap') && calls.has('setRecapEditError')
  })
  cachedReviewEditBody = `
      const recapDirty = ${namedExpression(review, 'recapDirty')};
      const startEditRecap = ${namedExpression(review, 'startEditRecap')};
      const cancelEditRecap = ${namedExpression(review, 'cancelEditRecap')};
      const recapEditSnapshot = ${namedExpression(review, 'recapEditSnapshot')};
      const saveRecap = ${namedExpression(review, 'saveRecap')};
      const guardRecapEditNavigation = ${namedExpression(review, 'guardRecapEditNavigation')};
      const requestCancelEditRecap = ${namedExpression(review, 'requestCancelEditRecap')};
      const handleRecapDraftChange = ${optionalDraftHandler};
      return {
        recapDirty,
        recapDraft,
        startEditRecap,
        cancelEditRecap,
        requestCancelEditRecap,
        saveRecap,
        guardRecapEditNavigation,
        draftOnChange: ${reviewJsxHandler('textarea', 'onChange', { ariaLabel: 'Edit meeting notes' })},
        draftOnKeyDown: ${reviewJsxHandler('textarea', 'onKeyDown', { ariaLabel: 'Edit meeting notes' })},
        doneOnClick: ${reviewJsxHandler('Chip', 'onClick', { calls: 'onDone' })},
        resumeOnClick: ${reviewJsxHandler('Chip', 'onClick', { calls: 'onResume' })},
        recentOnClick: ${reviewJsxHandler('button', 'onClick', { calls: 'onOpenPastMeeting' })},
        savedPathRefEffect: ${savedPathRefEffect},
        savedPathResetEffect: ${savedPathResetEffect}
      };`
  return cachedReviewEditBody
}

function reviewEditCallbacks(renderValues: Record<string, unknown>) {
  const bindings = Object.keys(renderValues).join(', ')
  const context = vm.createContext({ render: renderValues, Error, Promise })
  return evaluate<{
    recapDirty: boolean
    recapDraft: string
    startEditRecap: () => void
    cancelEditRecap: () => void
    requestCancelEditRecap: () => Promise<void>
    saveRecap: () => Promise<boolean>
    guardRecapEditNavigation: () => Promise<boolean>
    draftOnChange: (event: { target: { value: string } }) => void
    draftOnKeyDown: (event: Record<string, unknown>) => void
    doneOnClick: () => void
    resumeOnClick: () => void
    recentOnClick: () => void
    savedPathRefEffect: () => void
    savedPathResetEffect: () => void
  }>(`(() => {\n      const { ${bindings} } = render;${reviewEditBody()}\n    })()`, context)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

type DiscardSavedTranscript = (
  startedAt: number,
  title: string,
  path?: string
) => Promise<{ ok: boolean; error?: string; deletedPaths?: string[] }>
type DiscardDraftTranscript = (startedAt: number) => Promise<{ ok: boolean; error?: string }>

const ref = <T>(current: T) => ({ current })
const lines: TranscriptLine[] = [{ speaker: 'them', text: 'Synthetic meeting A speech.', t: 1 }]
const partial: AnswerState = {
  id: 'run-a',
  prompt: '',
  text: 'Current partial notes.',
  streaming: false,
  error: null,
  completion: 'incomplete'
}

function lifecycleHost(save: (payload: SaveMeeting) => Promise<{ path: string }>) {
  const events: string[] = []
  const ui = {
    setSavedPath: vi.fn(),
    setSaveError: vi.fn(),
    setSaveAttempts: vi.fn(),
    setSaveGaveUp: vi.fn(),
    setRecapSaveError: vi.fn(),
    setNewMeetingToast: vi.fn()
  }
  const saveTranscript = vi.fn(save)
  const recallUpdateRecap = vi.fn(async (..._args: unknown[]) => ({ ok: true }))
  const preserveDraftTranscript = vi.fn(async (_startedAt: number) => ({ ok: true }))
  const discardSavedTranscript = vi.fn<DiscardSavedTranscript>(async (startedAt, _title, path) => ({
    ok: true,
    deletedPaths: path ? [path] : []
  }))
  const discardDraftTranscript = vi.fn<DiscardDraftTranscript>(async (_startedAt) => ({ ok: true }))
  const setDiscardPendingOwner = vi.fn()
  const reset = vi.fn()
  const retryCallbacks: Array<() => void> = []
  const retryIds: number[] = []
  const clearedRetryIds: number[] = []
  let nextRetryId = 0
  const setTimeoutSpy = vi.fn((callback: () => void, _delay: number) => {
    const id = ++nextRetryId
    retryIds.push(id)
    retryCallbacks.push(callback)
    return id as unknown as ReturnType<typeof setTimeout>
  })
  const clearTimeoutSpy = vi.fn((timer: ReturnType<typeof setTimeout>) => {
    clearedRetryIds.push(timer as unknown as number)
  })
  const context = vm.createContext({
    Error,
    meetingNotes,
    Promise,
    Set,
    Date: class extends Date {
      static now(): number {
        return 10_000
      }
    },
    savedLengthMs,
    meetingPauseRef: ref(null),
    MAX_SAVE_RETRIES: 0,
    TITLE_BUDGET: 50,
    IPC_INVOKE_WRAPPER: /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/,
    ...ui,
    mode: 'meeting',
    // The live save reads the mode frozen for this meeting, which this host keeps at its own mode.
    meetingRunMode: () => context.mode,
    modesUsedFor: () => ['meeting'],
    setPastMeeting: vi.fn(),
    withWrittenRecap,
    savedPath: null,
    saveError: null,
    saveAttempts: 0,
    // The question slot and the summary slot, as App holds them.
    ask: { answer: null as AnswerState | null, cancel: vi.fn(() => null), clear: vi.fn() },
    recap: {
      answer: partial as AnswerState | null,
      cancel: vi.fn(() => {
        events.push('cancel')
        return partial
      }),
      clear: vi.fn()
    },
    listen: {
      lines: [...lines],
      getLines() {
        return this.lines
      }
    },
    meetingStartRef: ref(100),
    savedRef: ref(''),
    discardPendingOwnerRef: ref<string | null>(null),
    discardedMeetingRef: ref<string | null>(null),
    deletedTranscriptForDiscardRef: ref<{ ownerId: string; paths: string[] } | null>(null),
    saveRetryTimerRef: ref<ReturnType<typeof setTimeout> | null>(null),
    claimedSavesRef: ref(new Set<string>()),
    liveRecapWritesRef: ref(new Set<string>()),
    meetingSaveGateRef: ref(new OwnedOperationGate()),
    savingPromiseRef: ref<Promise<string | null> | null>(null),
    recapWriteCoordinatorRef: ref(new RecapWriteCoordinator()),
    liveRecapTargetRef: ref({ ownerId: '100', runId: 'run-a', file: null, priorText: '' }),
    recapPersistAction,
    beginOwnedMeetingExit,
    persistRecapOnExit,
    retireRecapWriteKeys,
    setDiscardPendingOwner,
    reset,
    setTimeout: setTimeoutSpy,
    clearTimeout: clearTimeoutSpy,
    window: {
      toto: {
        saveTranscript,
        recallUpdateRecap,
        preserveDraftTranscript,
        discardSavedTranscript,
        discardDraftTranscript
      }
    }
  })
  for (const name of [
    'cancelForExit',
    'recapWriteKey',
    'defaultMeetingTitle',
    'meetingSaveIsRedundant',
    'saveFailureReason',
    'saveMeetingNow',
    'saveLiveMeetingNow',
    'persistLiveMeetingOnExit',
    'persistAndRetireLiveMeeting'
  ]) {
    context[name] = callback(name, context)
  }
  const exitPromises: Promise<void>[] = []
  const persist = context.persistAndRetireLiveMeeting as (...args: unknown[]) => Promise<void>
  context.persistAndRetireLiveMeeting = (...args: unknown[]) => {
    events.push(`persist:${context.meetingStartRef.current}`)
    const promise = persist(...args)
    exitPromises.push(promise)
    return promise
  }
  const startListen = vi.fn((rescue: boolean) => {
    events.push(`start:${String(rescue)}`)
    context.meetingStartRef.current = 200
    context.liveRecapTargetRef.current = null
    context.savingPromiseRef.current = null
    context.savedRef.current = ''
    context.listen.lines = [{ speaker: 'you', text: 'Synthetic meeting B speech.', t: 2 }]
  })
  context.startListen = startListen
  return {
    context,
    events,
    ui,
    saveTranscript,
    recallUpdateRecap,
    preserveDraftTranscript,
    discardSavedTranscript,
    discardDraftTranscript,
    setDiscardPendingOwner,
    reset,
    retryCallbacks,
    retryIds,
    clearedRetryIds,
    setTimeout: setTimeoutSpy,
    clearTimeout: clearTimeoutSpy,
    startListen,
    exitPromises,
    manualSave: callback<() => Promise<void>>('manualSave', context),
    newMeeting: callback<() => void>('newMeeting', context),
    saveLiveMeetingNow: callback<
      (lines: TranscriptLine[], started: number, recapText: string) => Promise<string | null>
    >('saveLiveMeetingNow', context),
    persistLiveMeetingOnExit: callback<(snapshot: AnswerState | null, maxAttempts?: number) => Promise<void>>(
      'persistLiveMeetingOnExit',
      context
    ),
    discardMeeting: callback<() => Promise<void>>('discardMeeting', context),
    autosave() {
      const run = evaluate<() => void>(
        appEffectExpression('const actionKey = recapWriteKey(action.ownerId, action.runId)'),
        context
      )
      return run()
    }
  }
}

describe('actual App live recap lifecycle', () => {
  it('New meeting snapshots and starts persistence before start(false) advances the owner', async () => {
    const h = lifecycleHost(async () => ({ path: 'a.md' }))
    h.newMeeting()
    expect(h.events).toEqual(['cancel', 'persist:100', 'start:false'])
    // The third argument confirms the new meeting once it has really started.
    expect(h.startListen).toHaveBeenCalledExactlyOnceWith(false, undefined, expect.any(Function))
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledExactlyOnceWith({
      title: 'Synthetic meeting A speech.',
      mode: 'meeting',
      modesUsed: ['meeting'],
      startedAt: 100,
      durationMs: 9000,
      lines,
      recap: 'Current partial notes.',
      recapStatus: 'incomplete'
    })
    expect(h.ui.setSavedPath).not.toHaveBeenCalled()
    expect(h.recallUpdateRecap).not.toHaveBeenCalled()
  })

  it('a forced revoke with lines saves once; a later reset does not save again', async () => {
    const h = lifecycleHost(async () => ({ path: 'a.md' }))
    const handled = { current: null as string | null }
    const ownership = {
      meetingStartRef: h.context.meetingStartRef,
      discardedMeetingRef: h.context.discardedMeetingRef,
      discardPendingOwnerRef: h.context.discardPendingOwnerRef,
      claimedSavesRef: h.context.claimedSavesRef,
      savedRef: h.context.savedRef
    }
    const ended = { reason: 'screen-locked', startedAt: 100 }
    const run = (override: Partial<Parameters<typeof saveRevokedMeeting>[0]> = {}) =>
      saveRevokedMeeting({
        ended,
        lineCount: lines.length,
        handled,
        ownership,
        persist: () => h.context.persistAndRetireLiveMeeting(h.context.recap.cancel()),
        ...override
      })

    // The banner may claim "saved" only once this resolves.
    await expect(run()).resolves.toBe('100')
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    expect(errorWithSavedNote('Listening stopped when your Mac locked.', ended, '100')).toBe(
      'Listening stopped when your Mac locked. Your transcript is saved.'
    )

    // The same end observed again (re-render, effect re-run) is a no-op.
    await expect(run()).resolves.toBeNull()
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)

    // A later New meeting / reset rescue of the same owner finds it claimed and writes nothing more.
    h.newMeeting()
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
  })

  it('never saves for a sign-in that ended, an empty transcript, a discarded owner or a successor meeting', async () => {
    const h = lifecycleHost(async () => ({ path: 'a.md' }))
    const base = {
      lineCount: lines.length,
      handled: { current: null as string | null },
      ownership: {
        meetingStartRef: h.context.meetingStartRef,
        discardedMeetingRef: h.context.discardedMeetingRef,
        discardPendingOwnerRef: h.context.discardPendingOwnerRef,
        claimedSavesRef: h.context.claimedSavesRef,
        savedRef: h.context.savedRef
      },
      persist: () => h.context.persistAndRetireLiveMeeting(h.context.recap.cancel())
    }
    for (const reason of ['sign-out', 'auth-revoked'])
      await expect(saveRevokedMeeting({ ...base, ended: { reason, startedAt: 100 } })).resolves.toBeNull()
    await expect(
      saveRevokedMeeting({ ...base, lineCount: 0, ended: { reason: 'screen-locked', startedAt: 100 } })
    ).resolves.toBeNull()
    await expect(saveRevokedMeeting({ ...base, ended: { reason: 'screen-locked', startedAt: 99 } })).resolves.toBeNull()
    h.context.discardedMeetingRef.current = '100'
    await expect(
      saveRevokedMeeting({ ...base, ended: { reason: 'system-suspend', startedAt: 100 } })
    ).resolves.toBeNull()
    expect(h.saveTranscript).not.toHaveBeenCalled()
  })

  it('reports no saved note when the revoke-time save gives up', async () => {
    const h = lifecycleHost(async () => {
      throw new Error('disk full')
    })
    const saved = await saveRevokedMeeting({
      ended: { reason: 'system-suspend', startedAt: 100 },
      lineCount: lines.length,
      handled: { current: null },
      ownership: {
        meetingStartRef: h.context.meetingStartRef,
        discardedMeetingRef: h.context.discardedMeetingRef,
        discardPendingOwnerRef: h.context.discardPendingOwnerRef,
        claimedSavesRef: h.context.claimedSavesRef,
        savedRef: h.context.savedRef
      },
      persist: () => h.context.persistAndRetireLiveMeeting(h.context.recap.cancel())
    })
    expect(saved).toBeNull()
    expect(errorWithSavedNote('Listening stopped.', { reason: 'system-suspend', startedAt: 100 }, saved)).toBe(
      'Listening stopped.'
    )
  })

  it('joins an in-flight manual save before exit, without duplicate create or recap update', async () => {
    const storage = deferred<{ path: string }>()
    const h = lifecycleHost(() => storage.promise)
    const manual = h.manualSave()
    const joined = h.context.savingPromiseRef.current as Promise<string | null>
    h.newMeeting()
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    expect(h.recallUpdateRecap).not.toHaveBeenCalled()
    storage.resolve({ path: 'a.md' })
    await expect(joined).resolves.toBe('a.md')
    await manual
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    expect(h.recallUpdateRecap).not.toHaveBeenCalled()
    expect(h.ui.setSavedPath).not.toHaveBeenCalled()
    expect(h.context.savingPromiseRef.current).toBeNull()
  })

  it('after a joined manual-save failure, exit rescues the exact old partial into one new file', async () => {
    const storage = deferred<{ path: string }>()
    let attempt = 0
    const h = lifecycleHost(() => (++attempt === 1 ? storage.promise : Promise.resolve({ path: 'a-rescued.md' })))
    const manual = h.manualSave()
    h.newMeeting()
    storage.reject(new Error('Synthetic save failure'))
    await manual
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(2)
    expect(h.saveTranscript.mock.calls.map(([payload]) => payload)).toEqual([
      {
        title: 'Synthetic meeting A speech.',
        mode: 'meeting',
        modesUsed: ['meeting'],
        startedAt: 100,
        durationMs: 9000,
        lines,
        recap: 'Current partial notes.',
        recapStatus: 'incomplete'
      },
      {
        title: 'Synthetic meeting A speech.',
        mode: 'meeting',
        modesUsed: ['meeting'],
        startedAt: 100,
        durationMs: 9000,
        lines,
        recap: 'Current partial notes.',
        recapStatus: 'incomplete'
      }
    ])
    expect(h.recallUpdateRecap).not.toHaveBeenCalled()
    expect(h.ui.setSavedPath).not.toHaveBeenCalled()
    expect(h.ui.setSaveError).not.toHaveBeenCalled()
  })

  it('joins an earlier transcript-only manual save then updates that file with the newly cancelled recap', async () => {
    const storage = deferred<{ path: string }>()
    const h = lifecycleHost(() => storage.promise)
    h.context.recap.answer = null
    const manual = h.manualSave()
    h.newMeeting()
    storage.resolve({ path: '/synthetic/meetings/a.md' })
    await manual
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledExactlyOnceWith({
      title: 'Synthetic meeting A speech.',
      mode: 'meeting',
      modesUsed: ['meeting'],
      startedAt: 100,
      durationMs: 9000,
      lines,
      recap: ''
    })
    expect(h.recallUpdateRecap).toHaveBeenCalledExactlyOnceWith(
      '/synthetic/meetings/a.md',
      'Current partial notes.',
      'incomplete'
    )
    expect(h.ui.setSavedPath).not.toHaveBeenCalled()
  })

  it.each([
    'success',
    'failure'
  ] as const)('a stale A %s cannot paint or unlock the active B manual save', async (outcome) => {
    const a = deferred<{ path: string }>(),
      b = deferred<{ path: string }>()
    const h = lifecycleHost((payload) => (payload.startedAt === 100 ? a.promise : b.promise))
    const first = h.manualSave()
    h.context.meetingStartRef.current = 200
    h.context.recap.answer = { ...partial, id: 'run-b', text: 'Meeting B notes.' }
    h.context.liveRecapTargetRef.current = { ownerId: '200', runId: 'run-b', file: null, priorText: '' }
    const second = h.manualSave()
    const bPath = h.context.savingPromiseRef.current as Promise<string | null>
    if (outcome === 'success') a.resolve({ path: 'a.md' })
    else a.reject(new Error('Synthetic A failure'))
    await first
    expect(h.context.meetingSaveGateRef.current.isActive('200')).toBe(true)
    expect(h.context.savingPromiseRef.current).toBe(bPath)
    for (const setter of Object.values(h.ui)) expect(setter).not.toHaveBeenCalled()
    await h.manualSave()
    expect(h.saveTranscript).toHaveBeenCalledTimes(2)
    b.resolve({ path: 'b.md' })
    await second
    await expect(bPath).resolves.toBe('b.md')
    expect(h.ui.setSavedPath).toHaveBeenCalledExactlyOnceWith('b.md')
    expect(h.context.savedRef.current).toBe('200')
  })

  it.each([
    'success',
    'failure'
  ] as const)('a stale initial autosave A %s cannot paint or unlock B', async (outcome) => {
    const a = deferred<{ path: string }>(),
      b = deferred<{ path: string }>()
    const h = lifecycleHost((payload) => (payload.startedAt === 100 ? a.promise : b.promise))
    Object.assign(h.context, {
      view: 'review',
      answerId: 'run-a',
      answerText: 'Meeting A summary.',
      answerStreaming: false,
      answerError: null,
      answerCompletion: 'complete',
      saveAttempts: 0
    })
    const autosave = evaluate<() => void>(
      appEffectExpression('const actionKey = recapWriteKey(action.ownerId, action.runId)'),
      h.context
    )
    autosave()
    const aPath = h.context.savingPromiseRef.current as Promise<string | null>
    h.context.meetingStartRef.current = 200
    h.context.answerId = 'run-b'
    h.context.answerText = 'Meeting B summary.'
    h.context.liveRecapTargetRef.current = { ownerId: '200', runId: 'run-b', file: null, priorText: '' }
    h.context.listen.lines = [{ speaker: 'you', text: 'Synthetic B speech.', t: 2 }]
    autosave()
    const bPath = h.context.savingPromiseRef.current as Promise<string | null>
    if (outcome === 'success') a.resolve({ path: 'a.md' })
    else a.reject(new Error('Synthetic autosave A failure'))
    await expect(aPath).resolves.toBe(outcome === 'success' ? 'a.md' : null)
    expect(h.context.meetingSaveGateRef.current.isActive('200')).toBe(true)
    expect(h.context.savingPromiseRef.current).toBe(bPath)
    for (const setter of Object.values(h.ui)) expect(setter).not.toHaveBeenCalled()
    autosave()
    expect(h.saveTranscript).toHaveBeenCalledTimes(2)
    expect(h.saveTranscript.mock.calls[0]![0]).toMatchObject({
      startedAt: 100,
      durationMs: 9000,
      lines,
      recap: 'Meeting A summary.',
      recapStatus: 'complete'
    })
    b.resolve({ path: 'b.md' })
    await expect(bPath).resolves.toBe('b.md')
    expect(h.ui.setSavedPath).toHaveBeenCalledExactlyOnceWith('b.md')
    expect(h.ui.setSaveError).toHaveBeenCalledExactlyOnceWith(null)
    expect(h.context.savedRef.current).toBe('200')
    expect(h.context.meetingSaveGateRef.current.isActive('200')).toBe(false)
  })

  it.each([
    null,
    { ...partial, id: 'unrelated-run', text: 'Unrelated answer.' }
  ])('manual Save retains ASR without attributing absent or unowned recap text', async (answer) => {
    const h = lifecycleHost(async () => ({ path: 'transcript-only.md' }))
    h.context.recap.answer = answer
    await h.manualSave()
    expect(h.saveTranscript).toHaveBeenCalledExactlyOnceWith({
      title: 'Synthetic meeting A speech.',
      mode: 'meeting',
      modesUsed: ['meeting'],
      startedAt: 100,
      durationMs: 9000,
      lines,
      recap: ''
    })
    expect(h.ui.setSavedPath).toHaveBeenCalledExactlyOnceWith('transcript-only.md')
  })

  it('holds the pending and completed discard fence to A while owner B remains saveable', async () => {
    const joinedSave = deferred<string | null>()
    const h = lifecycleHost(async () => ({ path: 'b.md' }))
    try {
      h.context.view = 'review'
      h.context.answerId = 'run-a'
      h.context.answerText = 'Meeting A summary.'
      h.context.answerStreaming = false
      h.context.answerError = null
      h.context.answerCompletion = 'complete'
      h.context.saveAttempts = 1
      h.context.savingPromiseRef.current = joinedSave.promise

      h.autosave()
      expect(h.retryCallbacks).toHaveLength(1)
      const retainedRetry = h.retryCallbacks[0]!
      const discard = h.discardMeeting()
      expect(h.context.discardPendingOwnerRef.current).toBe('100')
      expect(h.clearTimeout).toHaveBeenCalledExactlyOnceWith(1)

      await h.manualSave()
      h.autosave()
      await h.persistLiveMeetingOnExit(partial, 0)
      retainedRetry() // A retry already queued by the event loop still sees the pending owner fence.
      await Promise.resolve()
      expect(h.saveTranscript).not.toHaveBeenCalled()
      expect(h.preserveDraftTranscript).not.toHaveBeenCalled()

      joinedSave.resolve('a.md')
      await discard
      expect(h.discardSavedTranscript).toHaveBeenCalledExactlyOnceWith(100, 'Synthetic meeting A speech.', 'a.md')
      expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
      expect(h.context.discardedMeetingRef.current).toBe('100')
      expect(h.context.discardPendingOwnerRef.current).toBeNull()

      await h.manualSave()
      h.autosave()
      await h.persistLiveMeetingOnExit(partial, 0)
      expect(h.saveTranscript).not.toHaveBeenCalled()
      expect(h.preserveDraftTranscript).not.toHaveBeenCalled()

      h.context.meetingStartRef.current = 200
      h.context.recap.answer = { ...partial, id: 'run-b', text: 'Meeting B notes.' }
      h.context.liveRecapTargetRef.current = { ownerId: '200', runId: 'run-b', file: null, priorText: '' }
      h.context.listen.lines = [{ speaker: 'them', text: 'Synthetic meeting B speech.', t: 2 }]
      await h.manualSave()
      expect(h.saveTranscript).toHaveBeenCalledExactlyOnceWith({
        title: 'Synthetic meeting B speech.',
        mode: 'meeting',
        modesUsed: ['meeting'],
        startedAt: 200,
        durationMs: 9000,
        lines: h.context.listen.lines,
        recap: 'Meeting B notes.',
        recapStatus: 'incomplete'
      })
    } finally {
      joinedSave.resolve(null)
      await Promise.allSettled(h.exitPromises)
    }
  })

  it('preserves the exact owner draft after failed or skipped terminal persistence', async () => {
    const storage = deferred<{ path: string }>()
    const failed = lifecycleHost(() => storage.promise)
    try {
      const exit = failed.persistLiveMeetingOnExit(partial, 0)
      failed.context.meetingStartRef.current = 200
      failed.context.recap.answer = { ...partial, id: 'run-b', text: 'Meeting B notes.' }
      storage.reject(new Error('Synthetic save failure'))
      await exit
      expect(failed.preserveDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
      expect(failed.ui.setSavedPath).not.toHaveBeenCalled()
    } finally {
      storage.resolve({ path: 'cleanup.md' })
    }

    const skipped = lifecycleHost(async () => ({ path: 'unused.md' }))
    skipped.context.listen.lines = []
    await skipped.persistLiveMeetingOnExit(partial, 0)
    expect(skipped.preserveDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
    expect(skipped.saveTranscript).not.toHaveBeenCalled()

    const durable = lifecycleHost(async () => ({ path: 'unused.md' }))
    durable.context.savedPath = '/synthetic/meetings/a.md'
    durable.context.savedRef.current = '100'
    durable.context.liveRecapTargetRef.current = null
    await durable.persistLiveMeetingOnExit(null, 0)
    expect(durable.preserveDraftTranscript).not.toHaveBeenCalled()
    expect(durable.saveTranscript).not.toHaveBeenCalled()
  })

  it('saves a meeting that has notes but no transcript line when it is left', async () => {
    const h = lifecycleHost(async () => ({ path: 'notes-only.md' }))
    h.context.listen.lines = []
    h.context.meetingStartRef.current = 8300
    h.context.recap.answer = null
    h.context.liveRecapTargetRef.current = null
    vi.stubGlobal('window', { toto: { meetingNotesSet: async () => true } })
    meetingNotes.attach(8300)
    meetingNotes.add('call them back')
    meetingNotes.leave()
    await h.persistLiveMeetingOnExit(null, 0)
    expect(h.saveTranscript.mock.calls.map(([m]) => [m.startedAt, m.lines.length])).toEqual([[8300, 0]])
    expect(h.preserveDraftTranscript).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('keeps the no-provider live save reachable by Disregard and joins it before deleting', async () => {
    const storage = deferred<{ path: string }>()
    const h = lifecycleHost(() => storage.promise)
    try {
      const liveSave = h.saveLiveMeetingNow([...lines], 100, '')
      const discard = h.discardMeeting()
      expect(h.saveTranscript).toHaveBeenCalledExactlyOnceWith({
        title: 'Synthetic meeting A speech.',
        mode: 'meeting',
        modesUsed: ['meeting'],
        startedAt: 100,
        durationMs: 9000,
        lines,
        recap: ''
      })
      expect(h.discardSavedTranscript).not.toHaveBeenCalled()
      expect(h.discardDraftTranscript).not.toHaveBeenCalled()
      expect(h.reset).not.toHaveBeenCalled()

      storage.resolve({ path: '/synthetic/meetings/a.md' })
      await expect(liveSave).resolves.toBe('/synthetic/meetings/a.md')
      await discard
      expect(h.discardSavedTranscript).toHaveBeenCalledExactlyOnceWith(
        100,
        'Synthetic meeting A speech.',
        '/synthetic/meetings/a.md'
      )
      expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
      expect(h.reset).toHaveBeenCalledTimes(1)
      expect(h.context.discardedMeetingRef.current).toBe('100')
    } finally {
      storage.resolve({ path: '/synthetic/meetings/cleanup.md' })
    }
  })

  it.each([
    { result: { ok: false, error: 'cancelled' }, label: 'native cancel' },
    { result: { ok: false, error: 'durable delete failed' }, label: 'durable-delete failure' }
  ] as const)('$label keeps the draft and leaves Disregard retryable', async ({ result }) => {
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    h.context.savedPath = '/synthetic/meetings/a.md'
    h.discardSavedTranscript.mockResolvedValueOnce(result)
    await h.discardMeeting()
    expect(h.discardSavedTranscript).toHaveBeenCalledExactlyOnceWith(
      100,
      'Synthetic meeting A speech.',
      '/synthetic/meetings/a.md'
    )
    expect(h.discardDraftTranscript).not.toHaveBeenCalled()
    expect(h.context.discardedMeetingRef.current).toBeNull()
    expect(h.context.discardPendingOwnerRef.current).toBeNull()
    expect(h.reset).not.toHaveBeenCalled()
  })

  it('retries failed draft retirement without repeating confirmed saved-file deletion', async () => {
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    const savedPath = '/synthetic/meetings/a.md'
    h.context.savedPath = savedPath
    h.discardDraftTranscript
      .mockResolvedValueOnce({ ok: false, error: 'draft retirement failed' })
      .mockResolvedValueOnce({ ok: true })

    await h.discardMeeting()
    expect(h.discardSavedTranscript).toHaveBeenCalledExactlyOnceWith(100, 'Synthetic meeting A speech.', savedPath)
    expect(h.context.deletedTranscriptForDiscardRef.current).toEqual({ ownerId: '100', paths: [savedPath] })
    expect(h.context.discardedMeetingRef.current).toBeNull()
    expect(h.context.discardPendingOwnerRef.current).toBeNull()
    expect(h.reset).not.toHaveBeenCalled()

    await h.discardMeeting()
    expect(h.discardSavedTranscript).toHaveBeenCalledTimes(2)
    expect(h.discardSavedTranscript.mock.calls[1]).toEqual([100, 'Synthetic meeting A speech.', undefined])
    expect(h.discardDraftTranscript).toHaveBeenCalledTimes(2)
    expect(h.context.discardedMeetingRef.current).toBe('100')
    expect(h.context.discardPendingOwnerRef.current).toBeNull()
    expect(h.reset).toHaveBeenCalledTimes(1)
  })

  it('does not pass B data to A discard when ownership changes during the save join', async () => {
    const storage = deferred<{ path: string }>()
    const h = lifecycleHost(() => storage.promise)
    try {
      h.saveLiveMeetingNow([...lines], 100, '')
      const discard = h.discardMeeting()
      h.context.meetingStartRef.current = 200
      h.context.savedPath = '/synthetic/meetings/b.md'
      storage.resolve({ path: '/synthetic/meetings/a.md' })
      await discard
      expect(h.discardSavedTranscript).not.toHaveBeenCalled()
      expect(h.discardDraftTranscript).not.toHaveBeenCalled()
      expect(h.context.discardedMeetingRef.current).toBeNull()
      expect(h.context.discardPendingOwnerRef.current).toBeNull()
      expect(h.reset).not.toHaveBeenCalled()
    } finally {
      storage.resolve({ path: '/synthetic/meetings/cleanup.md' })
    }
  })

  it.each([
    'resolved cancellation',
    'IPC rejection'
  ] as const)('does not paint A’s late delete %s over successor B', async (failure) => {
    const deletion = deferred<{ ok: boolean; error?: string }>()
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    h.context.savedPath = '/synthetic/meetings/a.md'
    h.discardSavedTranscript.mockImplementation(async () => deletion.promise)
    try {
      const discard = h.discardMeeting()
      await Promise.resolve()
      h.context.meetingStartRef.current = 200
      if (failure === 'resolved cancellation') deletion.resolve({ ok: false, error: 'cancelled' })
      else deletion.reject(new Error('Synthetic discard IPC failure'))
      await discard
      expect(h.ui.setSaveError).not.toHaveBeenCalled()
      expect(h.discardDraftTranscript).not.toHaveBeenCalled()
      expect(h.context.discardedMeetingRef.current).toBeNull()
      expect(h.context.discardPendingOwnerRef.current).toBeNull()
      expect(h.reset).not.toHaveBeenCalled()
    } finally {
      deletion.resolve({ ok: false, error: 'cleanup' })
    }
  })

  it('does not paint A’s late draft-retirement failure over successor B', async () => {
    const savedPath = '/synthetic/meetings/a.md'
    const draftRetirement = deferred<{ ok: boolean; error?: string }>()
    const draftStarted = deferred<number>()
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    h.context.savedPath = savedPath
    h.discardDraftTranscript.mockImplementation(async (startedAt) => {
      draftStarted.resolve(startedAt)
      return draftRetirement.promise
    })
    try {
      const discard = h.discardMeeting()
      await expect(draftStarted.promise).resolves.toBe(100)
      h.context.meetingStartRef.current = 200
      draftRetirement.resolve({ ok: false, error: 'draft retirement failed' })
      await discard
      expect(h.ui.setSaveError).not.toHaveBeenCalled()
      expect(h.context.deletedTranscriptForDiscardRef.current).toEqual({ ownerId: '100', paths: [savedPath] })
      expect(h.context.discardedMeetingRef.current).toBeNull()
      expect(h.context.discardPendingOwnerRef.current).toBeNull()
      expect(h.reset).not.toHaveBeenCalled()
    } finally {
      draftRetirement.resolve({ ok: false, error: 'cleanup' })
    }
  })

  it('finishes A deletion and draft cleanup without painting or resetting a successor B', async () => {
    const savedPath = '/synthetic/meetings/a.md'
    const savedDelete = deferred<{ ok: boolean; deletedPaths?: string[] }>()
    const draftRetirement = deferred<{ ok: boolean }>()
    const draftStarted = deferred<number>()
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    h.context.savedPath = savedPath
    h.discardSavedTranscript.mockImplementation(async () => savedDelete.promise)
    h.discardDraftTranscript.mockImplementation(async (startedAt) => {
      draftStarted.resolve(startedAt)
      return draftRetirement.promise
    })
    try {
      const discard = h.discardMeeting()
      expect(h.discardSavedTranscript).toHaveBeenCalledExactlyOnceWith(100, 'Synthetic meeting A speech.', savedPath)
      h.context.meetingStartRef.current = 200
      h.context.savedPath = '/synthetic/meetings/b.md'
      h.context.savedRef.current = 'b-prior-state'
      savedDelete.resolve({ ok: true, deletedPaths: [savedPath] })
      await expect(draftStarted.promise).resolves.toBe(100)
      expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
      draftRetirement.resolve({ ok: true })
      await discard
      expect(h.context.discardedMeetingRef.current).toBe('100')
      expect(h.context.savedRef.current).toBe('b-prior-state')
      expect(h.context.discardPendingOwnerRef.current).toBeNull()
      expect(h.reset).not.toHaveBeenCalled()
      expect(h.ui.setSavedPath).not.toHaveBeenCalled()
    } finally {
      savedDelete.resolve({ ok: false })
      draftRetirement.resolve({ ok: false })
      await Promise.allSettled(h.exitPromises)
    }
  })
})

type ReviewRecapResult = { ok: boolean; error?: string }

function reviewRecapHost() {
  const state: {
    editingRecap: boolean
    recapDraft: string
    recapSaving: boolean
    recapEditError: string | null
    editedRecap: { base: string; text: string } | null
  } = {
    editingRecap: false,
    recapDraft: '',
    recapSaving: false,
    recapEditError: null,
    editedRecap: null
  }
  const writes: Array<{
    file: string
    text: string
    result: ReturnType<typeof deferred<ReviewRecapResult>>
  }> = []
  const updateRecap = vi.fn((file: string, text: string) => {
    const result = deferred<ReviewRecapResult>()
    writes.push({ file, text, result })
    return result.promise
  })
  const setEditingRecap = vi.fn((value: boolean) => {
    state.editingRecap = value
  })
  const setRecapDraft = vi.fn((value: string) => {
    state.recapDraft = value
  })
  const setRecapSaving = vi.fn((value: boolean) => {
    state.recapSaving = value
  })
  const setRecapEditError = vi.fn((value: string | null) => {
    state.recapEditError = value
  })
  const setEditedRecap = vi.fn((value: { base: string; text: string } | null) => {
    state.editedRecap = value
  })
  const savedPathRef = reviewUseRef('savedPathRef', { savedPath: 'a.md' })!
  const recapEditIdentityRef = reviewUseRef('recapEditIdentityRef', { savedPath: 'a.md' })
  const navigationChoice = deferred<'save' | 'discard' | 'cancel'>()
  const navigationGuard = { request: vi.fn(() => navigationChoice.promise) }
  const onDone = vi.fn()
  const onResume = vi.fn()
  const onOpenPastMeeting = vi.fn()
  const onRecapSaved = vi.fn()
  // A written summary makes the screen read the file again, so an earlier read cannot put old owners back.
  const savedLinesChanged = { notify: vi.fn() }
  const recapBaseRef = { current: '' }

  const render = (options: { savedPath?: string; recapText?: string } = {}) => {
    const savedPath = options.savedPath ?? 'a.md'
    const recapText = options.recapText ?? state.editedRecap?.text ?? 'Saved recap.'
    const renderValues = {
      savedPath,
      savedPathRef,
      recapEditIdentityRef,
      editingRecap: state.editingRecap,
      recapDraft: state.recapDraft,
      recapSaving: state.recapSaving,
      recapEditError: state.recapEditError,
      recapText,
      recap: { text: 'Saved recap.' },
      onUpdateRecap: updateRecap,
      onRecapSaved,
      savedLinesChanged,
      keepGainedOwners,
      draftWithFileOwners,
      recapBaseRef,
      setEditingRecap,
      setRecapDraft,
      setRecapSaving,
      setRecapEditError,
      setEditedRecap,
      navigationGuard,
      onDone,
      onResume,
      onOpenPastMeeting,
      item: { file: 'b.md' },
      window: {
        toto: {
          recallUpdateRecap: vi.fn(() => {
            throw new Error('The Review test bypassed onUpdateRecap')
          })
        }
      }
    }
    return reviewEditCallbacks(renderValues)
  }

  return {
    state,
    writes,
    updateRecap,
    setEditingRecap,
    setRecapDraft,
    setRecapSaving,
    setRecapEditError,
    setEditedRecap,
    savedPathRef,
    recapEditIdentityRef,
    navigationChoice,
    navigationGuard,
    onDone,
    onResume,
    onOpenPastMeeting,
    onRecapSaved,
    savedLinesChanged,
    render,
    async cleanup() {
      navigationChoice.resolve('cancel')
      await Promise.resolve()
      for (const write of writes) write.result.resolve({ ok: false, error: 'test cleanup' })
      await Promise.allSettled(writes.map((write) => write.result.promise))
      await new Promise<void>((resolve) => setImmediate(resolve))
      vi.restoreAllMocks()
    }
  }
}

/** A save reads the file's owners first, so its write follows a tick later. */
const writeAsked = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function enterReviewDraft(host: ReturnType<typeof reviewRecapHost>, text: string) {
  host.render().startEditRecap()
  const editor = host.render()
  editor.draftOnChange({ target: { value: text } })
  return host.render()
}

describe('actual Review recap edit callbacks', () => {
  it('preserves B when A resolves, reports false, and saves B only after an explicit retry', async () => {
    const host = reviewRecapHost()
    let saveA: Promise<boolean> | undefined
    let saveB: Promise<boolean> | undefined
    try {
      const editorA = enterReviewDraft(host, 'Submitted A')
      saveA = editorA.saveRecap()
      await writeAsked()
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', 'Submitted A')
      const writeA = host.writes[0]!

      editorA.draftOnChange({ target: { value: 'Newer B' } })
      const editorB = host.render()
      expect(editorB.recapDirty).toBe(true)
      writeA.result.resolve({ ok: true })

      await expect(saveA).resolves.toBe(false)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Submitted A' })
      expect(host.state.recapDraft).toBe('Newer B')
      expect(host.state.editingRecap).toBe(true)
      expect(host.render().recapDirty).toBe(true)
      expect(host.writes).toHaveLength(1)

      saveB = host.render().saveRecap()
      await writeAsked()
      expect(host.updateRecap).toHaveBeenNthCalledWith(2, 'a.md', 'Newer B')
      host.writes[1]!.result.resolve({ ok: true })
      await expect(saveB).resolves.toBe(true)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Newer B' })
      expect(host.state.editingRecap).toBe(false)
      expect(host.onRecapSaved.mock.calls).toEqual([['Submitted A'], ['Newer B']])
    } finally {
      await host.cleanup()
      await Promise.allSettled([saveA, saveB].filter((save): save is Promise<boolean> => save !== undefined))
    }
  })

  it('returns false from the actual navigation guard when save A leaves B unsaved', async () => {
    const host = reviewRecapHost()
    let guardedNavigation: Promise<boolean> | undefined
    try {
      const editorA = enterReviewDraft(host, 'Submitted A')
      host.navigationChoice.resolve('save')
      guardedNavigation = editorA.guardRecapEditNavigation()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', 'Submitted A')

      editorA.draftOnChange({ target: { value: 'Newer B' } })
      host.writes[0]!.result.resolve({ ok: true })
      await expect(guardedNavigation).resolves.toBe(false)
      expect(host.state.editingRecap).toBe(true)
      expect(host.render().recapDirty).toBe(true)
    } finally {
      await host.cleanup()
      await Promise.allSettled(
        [guardedNavigation].filter((pending): pending is Promise<boolean> => pending !== undefined)
      )
    }
  })

  it.each([
    { label: 'different text', nextText: 'Reopened B' },
    { label: 'identical text', nextText: 'Submitted A' }
  ])('does not let a pending save close a canceled and reopened $label edit session', async ({ nextText }) => {
    const host = reviewRecapHost()
    let saveA: Promise<boolean> | undefined
    try {
      const editorA = enterReviewDraft(host, 'Submitted A')
      saveA = editorA.saveRecap()
      await writeAsked()
      const writeA = host.writes[0]!
      // The Cancel button is a deliberate discard. Esc on a dirty draft asks first now (Q07, D4-22), tested below.
      editorA.cancelEditRecap()
      expect(host.state.editingRecap).toBe(false)

      host.render().startEditRecap()
      const reopened = host.render()
      reopened.draftOnChange({ target: { value: nextText } })
      const current = host.render()
      writeA.result.resolve({ ok: true })

      await expect(saveA).resolves.toBe(false)
      expect(current.recapDraft).toBe(nextText)
      expect(host.state.recapDraft).toBe(nextText)
      expect(host.state.editingRecap).toBe(true)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Submitted A' })
      expect(host.onRecapSaved).toHaveBeenCalledExactlyOnceWith('Submitted A')
    } finally {
      await host.cleanup()
      await Promise.allSettled([saveA].filter((save): save is Promise<boolean> => save !== undefined))
    }
  })

  it.each([
    { label: 'resolved refusal', reject: false },
    { label: 'thrown rejection', reject: true }
  ])('keeps the draft and retry path after a $label', async ({ reject }) => {
    const host = reviewRecapHost()
    let firstSave: Promise<boolean> | undefined
    let retry: Promise<boolean> | undefined
    try {
      const editor = enterReviewDraft(host, 'Retry me')
      firstSave = editor.saveRecap()
      await writeAsked()
      if (reject) host.writes[0]!.result.reject(new Error('offline'))
      else host.writes[0]!.result.resolve({ ok: false, error: 'refused' })
      await expect(firstSave).resolves.toBe(false)
      expect(host.state.editingRecap).toBe(true)
      expect(host.state.recapDraft).toBe('Retry me')
      expect(host.state.recapEditError).toContain(reject ? 'offline' : 'refused')
      expect(host.onRecapSaved).not.toHaveBeenCalled()
      expect(host.savedLinesChanged.notify).not.toHaveBeenCalled()

      retry = host.render().saveRecap()
      await writeAsked()
      expect(host.updateRecap).toHaveBeenNthCalledWith(2, 'a.md', 'Retry me')
      host.writes[1]!.result.resolve({ ok: true })
      await expect(retry).resolves.toBe(true)
      expect(host.state.editingRecap).toBe(false)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Retry me' })
    } finally {
      await host.cleanup()
      await Promise.allSettled([firstSave, retry].filter((save): save is Promise<boolean> => save !== undefined))
    }
  })

  it('keeps the owners gained while the editor was open, and asks nothing when nothing was typed', async () => {
    const host = reviewRecapHost()
    const opened = '## Next steps\n- Send the contract'
    const owned = `${opened} | Owner: Marie`
    let save: Promise<boolean> | undefined
    try {
      host.render({ recapText: opened }).startEditRecap()
      expect(host.render({ recapText: owned }).recapDirty).toBe(false)
      host.render({ recapText: owned }).draftOnChange({ target: { value: `${opened}\n- Book the room` } })
      save = host.render({ recapText: owned }).saveRecap()
      await writeAsked()
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', `${owned}\n- Book the room`)
      host.writes[0]!.result.resolve({ ok: true })
      await expect(save).resolves.toBe(true)
    } finally {
      await host.cleanup()
      await Promise.allSettled([save].filter((pending): pending is Promise<boolean> => pending !== undefined))
    }
  })

  it('reads the file at Save, so a name given since the last read is not put back to the older owner', async () => {
    const host = reviewRecapHost()
    const opened = '## Next steps\n- Send the contract | Owner: Speaker 1'
    const named = '## Next steps\n- Send the contract | Owner: Marie'
    vi.stubGlobal('window', { toto: { recallRead: vi.fn(async () => ({ ok: true, recap: named })) } })
    let save: Promise<boolean> | undefined
    try {
      host.render({ recapText: opened }).startEditRecap()
      host.render({ recapText: opened }).draftOnChange({ target: { value: `${opened}\n- Book the room` } })
      save = host.render({ recapText: opened }).saveRecap()
      await writeAsked()
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', `${named}\n- Book the room`)
      host.writes[0]!.result.resolve({ ok: true })
      await expect(save).resolves.toBe(true)
    } finally {
      vi.unstubAllGlobals()
      await host.cleanup()
      await Promise.allSettled([save].filter((pending): pending is Promise<boolean> => pending !== undefined))
    }
  })

  it('closes an unchanged edit and returns true after the actual save callback succeeds', async () => {
    const host = reviewRecapHost()
    let save: Promise<boolean> | undefined
    try {
      const editor = enterReviewDraft(host, 'Unchanged')
      save = editor.saveRecap()
      await writeAsked()
      host.writes[0]!.result.resolve({ ok: true })
      await expect(save).resolves.toBe(true)
      expect(host.state.editingRecap).toBe(false)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Unchanged' })
      expect(host.state.recapEditError).toBeNull()
      expect(host.savedLinesChanged.notify).toHaveBeenCalledTimes(1)
    } finally {
      await host.cleanup()
      await Promise.allSettled([save].filter((pending): pending is Promise<boolean> => pending !== undefined))
    }
  })

  it.each([
    { label: 'Done', handler: 'doneOnClick', callback: 'onDone' },
    { label: 'Resume', handler: 'resumeOnClick', callback: 'onResume' },
    { label: 'Recent meeting', handler: 'recentOnClick', callback: 'onOpenPastMeeting' }
  ] as const)('does not navigate from the actual $label callback when save A leaves B dirty', async ({
    handler,
    callback
  }) => {
    const host = reviewRecapHost()
    try {
      const editorA = enterReviewDraft(host, 'Submitted A')
      host.navigationChoice.resolve('save')
      editorA[handler]()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', 'Submitted A')

      editorA.draftOnChange({ target: { value: 'Newer B' } })
      expect(host.render().recapDirty).toBe(true)
      host.writes[0]!.result.resolve({ ok: true })
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(host.state.editingRecap).toBe(true)
      expect(host.state.recapDraft).toBe('Newer B')
      expect(host[callback]).not.toHaveBeenCalled()
    } finally {
      await host.cleanup()
    }
  })

  it.each([
    { label: 'Done / newer draft', handler: 'doneOnClick', reopen: false },
    { label: 'Resume / newer draft', handler: 'resumeOnClick', reopen: false },
    { label: 'Recent meeting / newer draft', handler: 'recentOnClick', reopen: false },
    { label: 'Done / same-text reopen', handler: 'doneOnClick', reopen: true },
    { label: 'Resume / same-text reopen', handler: 'resumeOnClick', reopen: true },
    { label: 'Recent meeting / same-text reopen', handler: 'recentOnClick', reopen: true }
  ] as const)('refuses a stale Save choice after a deferred $label dialog', async ({ handler, reopen }) => {
    const host = reviewRecapHost()
    try {
      const editorA = enterReviewDraft(host, 'Submitted A')
      editorA[handler]()
      expect(host.navigationGuard.request).toHaveBeenCalledTimes(1)
      expect(host.updateRecap).not.toHaveBeenCalled()

      const nextText = reopen ? 'Submitted A' : 'Newer B'
      if (reopen) {
        editorA.cancelEditRecap()
        expect(host.state.editingRecap).toBe(false)
        host.render().startEditRecap()
        host.render().draftOnChange({ target: { value: nextText } })
      } else {
        editorA.draftOnChange({ target: { value: nextText } })
      }
      const current = host.render()
      expect(current.recapDraft).toBe(nextText)
      expect(current.recapDirty).toBe(true)

      host.navigationChoice.resolve('save')
      await new Promise<void>((resolve) => setImmediate(resolve))
      // Settle even an incorrect stale submission so RED tests the actual data-loss outcome.
      for (const write of host.writes) write.result.resolve({ ok: true })
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(host.state.editingRecap).toBe(true)
      expect(host.state.recapDraft).toBe(nextText)
      expect(host.render().recapDirty).toBe(true)
      expect(host.onDone).not.toHaveBeenCalled()
      expect(host.onResume).not.toHaveBeenCalled()
      expect(host.onOpenPastMeeting).not.toHaveBeenCalled()
      expect(host.updateRecap).not.toHaveBeenCalled()
      expect(host.onRecapSaved).not.toHaveBeenCalled()
      expect(host.state.editedRecap).toBe(null)
    } finally {
      await host.cleanup()
    }
  })

  it.each([
    { label: 'Done', handler: 'doneOnClick', callback: 'onDone' },
    { label: 'Resume', handler: 'resumeOnClick', callback: 'onResume' },
    { label: 'Recent meeting', handler: 'recentOnClick', callback: 'onOpenPastMeeting' }
  ] as const)('saves and navigates after an unchanged deferred $label dialog', async ({ handler, callback }) => {
    const host = reviewRecapHost()
    try {
      const editor = enterReviewDraft(host, 'Submitted A')
      editor[handler]()
      expect(host.navigationGuard.request).toHaveBeenCalledTimes(1)
      expect(host.updateRecap).not.toHaveBeenCalled()
      host.render()
      host.navigationChoice.resolve('save')
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.updateRecap).toHaveBeenCalledExactlyOnceWith('a.md', 'Submitted A')
      host.writes[0]!.result.resolve({ ok: true })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.state.editingRecap).toBe(false)
      expect(host.state.editedRecap).toEqual({ base: 'Saved recap.', text: 'Submitted A' })
      expect(host[callback]).toHaveBeenCalledTimes(1)
    } finally {
      await host.cleanup()
    }
  })

  // Q07 (D4-22): Esc used to throw a long draft away with no question. Esc on a dirty draft now opens the same
  // "Save recap changes?" sheet as leaving the screen; an unchanged draft still closes at once.
  it('Escape on a dirty recap draft opens the save prompt, and only Discard closes the editor', async () => {
    const host = reviewRecapHost()
    try {
      const editor = enterReviewDraft(host, 'Unsaved words')
      const escape = { key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() }
      editor.draftOnKeyDown(escape)
      expect(escape.stopPropagation).toHaveBeenCalledExactlyOnceWith()
      expect(host.navigationGuard.request).toHaveBeenCalledTimes(1)
      expect(host.state.editingRecap).toBe(true)
      expect(host.state.recapDraft).toBe('Unsaved words')

      host.navigationChoice.resolve('discard')
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.state.editingRecap).toBe(false)
      expect(host.updateRecap).not.toHaveBeenCalled()
    } finally {
      await host.cleanup()
    }
  })

  it('Cancel in the Escape prompt keeps the draft open', async () => {
    const host = reviewRecapHost()
    try {
      const editor = enterReviewDraft(host, 'Unsaved words')
      editor.draftOnKeyDown({ key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() })
      host.navigationChoice.resolve('cancel')
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.state.editingRecap).toBe(true)
      expect(host.state.recapDraft).toBe('Unsaved words')
      expect(host.updateRecap).not.toHaveBeenCalled()
    } finally {
      await host.cleanup()
    }
  })

  it('Escape on an unchanged recap draft closes it without asking', async () => {
    const host = reviewRecapHost()
    try {
      host.render().startEditRecap()
      const editor = host.render()
      expect(editor.recapDirty).toBe(false)
      editor.draftOnKeyDown({ key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.navigationGuard.request).not.toHaveBeenCalled()
      expect(host.state.editingRecap).toBe(false)
    } finally {
      await host.cleanup()
    }
  })

  it('does not paint a pending completion onto a different meeting', async () => {
    const host = reviewRecapHost()
    let save: Promise<boolean> | undefined
    try {
      const editorA = enterReviewDraft(host, 'Meeting A edit')
      save = editorA.saveRecap()
      await writeAsked()
      const writeA = host.writes[0]!
      const meetingB = host.render({ savedPath: 'b.md', recapText: 'Meeting B recap.' })
      meetingB.savedPathRefEffect()
      meetingB.savedPathResetEffect()
      const publishedStateCalls = host.setEditedRecap.mock.calls.length

      writeA.result.resolve({ ok: true })
      await expect(save).resolves.toBe(false)
      expect(host.setEditedRecap).toHaveBeenCalledTimes(publishedStateCalls)
      expect(host.onRecapSaved).not.toHaveBeenCalled()
      expect(host.state.editingRecap).toBe(false)
      expect(host.state.editedRecap).toBe(null)
    } finally {
      await host.cleanup()
      await Promise.allSettled([save].filter((pending): pending is Promise<boolean> => pending !== undefined))
    }
  })
})

describe('actual App generated-write to Review manual-edit wiring', () => {
  it.each([
    { lane: 'past', generatedPath: 'a.md' },
    { lane: 'live POSIX', generatedPath: '/synthetic/meetings/a.md' },
    { lane: 'live Windows', generatedPath: 'C:\\synthetic\\meetings\\a.md' }
  ])('orders $lane generation before the reopened Review edit of the same file', async ({ lane, generatedPath }) => {
    const generation = deferred<{ ok: boolean }>()
    const calls: unknown[][] = []
    let storedText = '',
      target: unknown = { file: 'a.md', ownerId: 'a.md', runId: 'generated-a', priorText: '' }
    let pastMeeting = { file: 'a.md', recap: '' }
    const context = vm.createContext({
      Error,
      Promise,
      recapPersistAction,
      recapFileIdentity,
      recapWriteCoordinatorRef: ref(new RecapWriteCoordinator()),
      manualRecapWriteSeqRef: ref(0),
      recapGenTarget: target,
      recapGenId: 'generated-a',
      recapGenRunIdRef: ref('generated-a'),
      recapGenStreaming: false,
      recapGenText: 'Generated notes.',
      recapGenError: null,
      recapGenCompletion: 'complete',
      recapPersistingRef: ref(''),
      setRecapGenTarget: vi.fn((value: unknown) => {
        target = typeof value === 'function' ? value(target) : value
      }),
      setPastMeeting: vi.fn((update: (value: typeof pastMeeting) => typeof pastMeeting) => {
        pastMeeting = update(pastMeeting)
      }),
      withWrittenRecap,
      setRecapSaveError: vi.fn(),
      // A live generated write starts with the absolute path returned by saveTranscript. Later History
      // reopens the same file under its basename; the actual Review callback must join that write too.
      view: 'review',
      savedPath: generatedPath,
      listen: { lines },
      meetingStartRef: ref(100),
      discardPendingOwnerRef: ref<string | null>(null),
      discardedMeetingRef: ref<string | null>(null),
      deletedTranscriptForDiscardRef: ref<{ ownerId: string; paths: string[] } | null>(null),
      saveRetryTimerRef: ref<ReturnType<typeof setTimeout> | null>(null),
      liveRecapWritesRef: ref(new Set<string>()),
      liveRecapTargetRef: ref({ ownerId: '100', runId: 'generated-a', file: null, priorText: '' }),
      answerId: 'generated-a',
      answerStreaming: false,
      answerText: 'Generated notes.',
      answerError: null,
      answerCompletion: 'complete',
      window: {
        toto: {
          recallUpdateRecap: async (...args: unknown[]) => {
            calls.push(args)
            if (args.length === 3) {
              const result = await generation.promise
              storedText = String(args[1])
              return result
            }
            storedText = String(args[1])
            return { ok: true }
          },
          preserveDraftTranscript: async (_startedAt: number) => ({ ok: true }),
          discardSavedTranscript: async (_startedAt: number, _title: string, path?: string) => ({
            ok: true,
            deletedPaths: path ? [path] : []
          }),
          discardDraftTranscript: async (_startedAt: number) => ({ ok: true })
        }
      }
    })
    context.recapWriteKey = callback('recapWriteKey', context)
    const generated = evaluate<() => void>(
      appEffectExpression(
        lane === 'past'
          ? 'const owningId = recapGenId'
          : 'const actionKey = recapWriteKey(action.ownerId, action.runId)'
      ),
      context
    )
    context.updateRecapManually = callback('updateRecapManually', context)
    const onUpdateRecap = reviewProp<(file: string, text: string) => Promise<{ ok: boolean }>>('onUpdateRecap', context)
    const editor = vm.createContext({
      Error,
      savedPath: 'a.md',
      savedPathRef: ref('a.md'),
      recapEditIdentityRef: reviewUseRef('recapEditIdentityRef', { savedPath: 'a.md' }),
      recapSaving: false,
      recapDraft: 'Human annotation.',
      recap: { text: '' },
      onUpdateRecap,
      setRecapSaving: vi.fn(),
      setRecapEditError: vi.fn(),
      setEditedRecap: vi.fn(),
      setEditingRecap: vi.fn(),
      onRecapSaved: vi.fn(),
      savedLinesChanged: { notify: vi.fn() },
      keepGainedOwners,
      draftWithFileOwners,
      recapBaseRef: { current: '' },
      recapText: '',
      window: {
        toto: {
          recallUpdateRecap: vi.fn(() => {
            throw new Error('Bypassed the App ordering boundary')
          })
        }
      }
    })
    editor.recapEditSnapshot = evaluate(namedExpression(review, 'recapEditSnapshot'), editor)
    generated()
    await Promise.resolve()
    const manual = callback<() => Promise<void>>('saveRecap', editor, review)()
    // Let an incorrectly independent manual queue start before unlocking the old generated write.
    await new Promise<void>((resolve) => setImmediate(resolve))
    const beforeGenerationFinishes = calls.map((args) => [...args])
    generation.resolve({ ok: true })
    await manual
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(beforeGenerationFinishes).toEqual([[generatedPath, 'Generated notes.', 'complete']])
    expect(calls).toEqual([
      [generatedPath, 'Generated notes.', 'complete'],
      ['a.md', 'Human annotation.']
    ])
    expect(storedText).toBe('Human annotation.')
    expect(editor.onRecapSaved).toHaveBeenCalledExactlyOnceWith('Human annotation.')
    expect(editor.savedLinesChanged.notify).toHaveBeenCalledTimes(1)
    expect(context.setPastMeeting).not.toHaveBeenCalled()
    expect(editor.window.toto.recallUpdateRecap).not.toHaveBeenCalled()
    expect(target).toBeNull()
  })
})

const draftAutosaveEffectCache = new WeakMap<ts.SourceFile, ts.CallExpression>()

function draftAutosaveEffect(source = app): ts.CallExpression {
  const cached = draftAutosaveEffectCache.get(source)
  if (cached) return cached
  const imported = source.statements.filter(
    (node): node is ts.ImportDeclaration =>
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === './lib/draft-autosave'
  )
  const binding = imported[0]?.importClause
  if (
    imported.length !== 1 ||
    !binding ||
    binding.isTypeOnly ||
    !binding.namedBindings ||
    !ts.isNamedImports(binding.namedBindings) ||
    !binding.namedBindings.elements.some(
      (item) => item.name.text === 'startDraftAutosave' && !item.propertyName && !item.isTypeOnly
    )
  )
    throw new Error('Expected real autosave lifecycle import')
  const effect = uniqueNode(
    source,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'useEffect' &&
      node.arguments[0] !== undefined &&
      ts.isArrowFunction(node.arguments[0]) &&
      ts.isBlock(node.arguments[0].body) &&
      node.arguments[0].body.statements.some(
        (statement) =>
          ts.isReturnStatement(statement) &&
          statement.expression !== undefined &&
          ts.isCallExpression(statement.expression) &&
          statement.expression.expression.getText(source) === 'startDraftAutosave'
      )
  ) as ts.CallExpression
  if (effect.arguments[1]?.getText(source).replace(/\s/g, '') !== '[listen.listening,mode]')
    throw new Error('Autosave lifecycle must keep the listening and mode dependencies')
  draftAutosaveEffectCache.set(source, effect)
  return effect
}

describe('actual App periodic draft autosave ownership', () => {
  function autosaveHost(listening = true, currentLines = lines) {
    const writes: ReturnType<typeof deferred<SaveDraftTranscriptResult>>[] = []
    const ticks: Array<() => void> = []
    const cleanups: Array<() => void> = []
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation((tick) => {
      ticks.push(tick as () => void)
      return ticks.length as unknown as ReturnType<typeof setInterval>
    })
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {})
    const saveDraftTranscript = vi.fn((_payload: SaveMeeting) => {
      const write = deferred<SaveDraftTranscriptResult>()
      writes.push(write)
      return write.promise
    })
    const context = vm.createContext({
      TITLE_BUDGET: 50,
      mode: 'meeting',
      meetingRunMode: () => context.mode,
      listen: { listening },
      startDraftAutosave,
      meetingStartRef: ref(100),
      autosaveLinesRef: ref(currentLines),
      autosaveFailsRef: ref(0),
      setAutosaveWarn: vi.fn(),
      window: { toto: { saveDraftTranscript } },
      setInterval: setIntervalSpy,
      clearInterval: clearIntervalSpy
    })
    context.defaultMeetingTitle = callback('defaultMeetingTitle', context)
    const node = draftAutosaveEffect()
    const effect = evaluate<() => (() => void) | undefined>(node.arguments[0]!.getText(app), context)
    return {
      context,
      saveDraftTranscript,
      writes,
      ticks,
      start() {
        const cleanup = effect()
        if (cleanup) cleanups.push(cleanup)
        return cleanup
      },
      async settle(index: number, outcome: 'success' | 'failure' | 'failed' | 'disabled' | 'missing') {
        if (outcome === 'success') writes[index]!.resolve({ status: 'saved' })
        else if (outcome === 'failed' || outcome === 'disabled') writes[index]!.resolve({ status: outcome })
        else if (outcome === 'missing') writes[index]!.resolve(undefined as unknown as SaveDraftTranscriptResult)
        else writes[index]!.reject(new Error('Synthetic draft IPC failure'))
        await new Promise<void>((resolve) => setImmediate(resolve))
      },
      async dispose() {
        cleanups.forEach((cleanup) => cleanup())
        writes.forEach((write) => write.resolve({ status: 'disabled' }))
        await new Promise<void>((resolve) => setImmediate(resolve))
        setIntervalSpy.mockRestore()
        clearIntervalSpy.mockRestore()
      }
    }
  }

  it.each([
    { retirement: 'changed meeting without cleanup', outcome: 'success' },
    { retirement: 'changed meeting without cleanup', outcome: 'failure' },
    { retirement: 'changed meeting without cleanup', outcome: 'failed' },
    { retirement: 'changed meeting without cleanup', outcome: 'disabled' },
    { retirement: 'same meeting after cleanup', outcome: 'success' },
    { retirement: 'same meeting after cleanup', outcome: 'failure' },
    { retirement: 'same meeting after cleanup', outcome: 'failed' },
    { retirement: 'same meeting after cleanup', outcome: 'disabled' }
  ] as const)('a late $outcome cannot change the active warning after $retirement', async ({ retirement, outcome }) => {
    const h = autosaveHost()
    try {
      const cleanup = h.start()!
      h.ticks[0]!() // A remains held while the active owner accumulates its own failures.
      let activeTick = h.ticks[0]!
      if (retirement === 'changed meeting without cleanup') h.context.meetingStartRef.current = 200
      else {
        cleanup()
        expect(h.context.clearInterval).toHaveBeenCalledExactlyOnceWith(1)
        h.start() // Same startedAt deliberately proves the lifetime fence independently of identity.
        activeTick = h.ticks[1]!
      }
      activeTick()
      await h.settle(1, 'failure')
      activeTick()
      await h.settle(2, 'failure')
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).toHaveBeenLastCalledWith(true)
      h.context.setAutosaveWarn.mockClear()
      await h.settle(0, outcome)
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).not.toHaveBeenCalled()
    } finally {
      await h.dispose()
    }
  })

  it('preserves the actual interval, payload, two-failure threshold and current-success reset', async () => {
    const h = autosaveHost()
    try {
      h.start()
      expect(h.context.setInterval).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 60_000)
      expect(h.context.autosaveFailsRef.current).toBe(0)
      expect(h.context.setAutosaveWarn).toHaveBeenCalledExactlyOnceWith(false)
      h.context.setAutosaveWarn.mockClear()
      h.ticks[0]!()
      expect(h.saveDraftTranscript).toHaveBeenCalledExactlyOnceWith({
        title: 'Synthetic meeting A speech.',
        mode: 'meeting',
        startedAt: 100,
        lines,
        recap: ''
      })
      await h.settle(0, 'failure')
      expect(h.context.autosaveFailsRef.current).toBe(1)
      expect(h.context.setAutosaveWarn).not.toHaveBeenCalled()
      h.ticks[0]!()
      await h.settle(1, 'failure')
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).toHaveBeenCalledExactlyOnceWith(true)
      h.ticks[0]!()
      await h.settle(2, 'success')
      expect(h.context.autosaveFailsRef.current).toBe(0)
      expect(h.context.setAutosaveWarn).toHaveBeenLastCalledWith(false)
    } finally {
      await h.dispose()
    }
  })

  it('counts failed receipts and treats retention-disabled as neither saved nor failed', async () => {
    const h = autosaveHost()
    try {
      h.start()
      h.ticks[0]!()
      await h.settle(0, 'failed')
      h.ticks[0]!()
      await h.settle(1, 'disabled')
      expect(h.context.autosaveFailsRef.current).toBe(1)
      h.ticks[0]!()
      await h.settle(2, 'failed')
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).toHaveBeenLastCalledWith(true)
      h.context.setAutosaveWarn.mockClear()
      h.ticks[0]!()
      await h.settle(3, 'disabled')
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).not.toHaveBeenCalled()
    } finally {
      await h.dispose()
    }
  })

  it('reads updated transcript and meeting refs without restarting the original timer', async () => {
    const h = autosaveHost()
    try {
      h.start()
      const updated: TranscriptLine[] = [{ speaker: 'them', text: 'Latest synthetic speech.', t: 2 }]
      h.context.autosaveLinesRef.current = updated
      h.context.meetingStartRef.current = 200
      h.ticks[0]!()
      expect(h.context.setInterval).toHaveBeenCalledTimes(1)
      expect(h.saveDraftTranscript).toHaveBeenCalledExactlyOnceWith({
        title: 'Latest synthetic speech.',
        mode: 'meeting',
        startedAt: 200,
        lines: updated,
        recap: ''
      })
      expect(h.saveDraftTranscript.mock.calls[0]![0].lines).toBe(updated)
      await h.settle(0, 'success')
    } finally {
      await h.dispose()
    }
  })

  it('counts a missing receipt as failure instead of acknowledging a save', async () => {
    const h = autosaveHost()
    try {
      h.start()
      h.context.setAutosaveWarn.mockClear()
      h.ticks[0]!()
      await h.settle(0, 'missing')
      expect(h.context.autosaveFailsRef.current).toBe(1)
      expect(h.context.setAutosaveWarn).not.toHaveBeenCalled()
      h.ticks[0]!()
      await h.settle(1, 'missing')
      expect(h.context.autosaveFailsRef.current).toBe(2)
      expect(h.context.setAutosaveWarn).toHaveBeenCalledExactlyOnceWith(true)
    } finally {
      await h.dispose()
    }
  })

  it('requires the real lifecycle import, returned cleanup and stable effect dependencies', () => {
    const source = app.getFullText()
    const mutations = [
      ['import { startDraftAutosave }', 'import type { startDraftAutosave }'],
      ["from './lib/draft-autosave'", "from './lib/unused-draft-autosave'"],
      ['return startDraftAutosave(', 'startDraftAutosave('],
      ['[listen.listening, mode]', '[listen.listening, mode, listen.lines]']
    ] as const
    for (const [before, after] of mutations) {
      expect(source).toContain(before)
      const changed = source.replace(before, after)
      expect(changed).not.toBe(source)
      expect(() =>
        draftAutosaveEffect(ts.createSourceFile('App', changed, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
      ).toThrow()
    }
  })

  it('does not schedule autosave while not listening', async () => {
    const h = autosaveHost(false)
    try {
      expect(h.start()).toBeUndefined()
      expect(h.context.setInterval).not.toHaveBeenCalled()
      expect(h.context.setAutosaveWarn).not.toHaveBeenCalled()
      expect(h.saveDraftTranscript).not.toHaveBeenCalled()
    } finally {
      await h.dispose()
    }
  })

  it('skips an empty transcript tick and clears the actual interval on cleanup', async () => {
    const h = autosaveHost(true, [])
    try {
      const cleanup = h.start()!
      h.ticks[0]!()
      expect(h.saveDraftTranscript).not.toHaveBeenCalled()
      cleanup()
      expect(h.context.clearInterval).toHaveBeenCalledExactlyOnceWith(1)
    } finally {
      await h.dispose()
    }
  })
})

// Q02 (D2-1): reset / New meeting while Stop's drain is still running. The real `reset` and `newMeeting`
// callbacks run against the real persist chain; only React state and IPC are supplied by the host.
describe('meeting exit while the stop drain is in flight', () => {
  type Drained = (outcome: 'drained' | 'aborted' | 'revoked') => void

  function drainHost(options: { listening?: boolean; view?: string; live?: boolean } = {}) {
    const h = lifecycleHost(async () => ({ path: '/synthetic/meetings/a.md' }))
    const live: TranscriptLine[] = [...lines]
    const stops: Drained[] = []
    const listen = {
      listening: options.listening ?? true,
      lines: [...lines],
      getLines: () => live,
      stop: vi.fn((onDrained?: Drained) => {
        if (onDrained) stops.push(onDrained)
      }),
      clear: vi.fn(() => {
        h.events.push('clear')
      }),
      starting: vi.fn(() => false),
      stopWaiting: vi.fn(() => false),
      endStopWait: vi.fn()
    }
    // Stop was clicked and armed the recap; the drain is what is still running. `live`: no Stop was pressed.
    const meetingSessionRef = ref(meetingSessionNext(IDLE_SESSION, options.live ? 'start' : 'stop'))
    Object.assign(h.context, {
      listen,
      ...meetingSession,
      meetingSessionRef,
      retiringMeeting,
      drainWithCap,
      QUIT_DRAIN_CAP_MS,
      view: options.view ?? 'review',
      persistLiveMeetingOnExitRef: ref(h.context.persistAndRetireLiveMeeting),
      suggest: { cancel: vi.fn(), clear: vi.fn() },
      followup: { clear: vi.fn() },
      nextMeetingStart: (previous: number) => previous + 1,
      retireSpeculativeMeeting: vi.fn(),
      freshMeetingPauseClock: () => ({}),
      meetingPauseRef: ref({}),
      historyRef: ref([]),
      memory: { newThread: () => undefined },
      copilotHistoryRef: ref([]),
      pendingUserRef: ref(null),
      newMeetingWaitRef: ref(false),
      startWatchdog: { disarm: vi.fn() },
      setRecapSkipped: vi.fn(),
      setInput: vi.fn(),
      setCaptureError: vi.fn(),
      setPastMeeting: vi.fn(),
      setView: vi.fn(),
      setCollapsed: vi.fn(),
      setDemoDismissed: vi.fn()
    })
    h.context.window.toto.resetAskContext = vi.fn(async () => undefined)
    return {
      h,
      live,
      listen,
      stops,
      meetingSessionRef,
      reset: callback<() => void>('reset', h.context),
      newMeeting: callback<() => void>('newMeeting', h.context),
      flushLiveMeeting: callback<() => Promise<void>>('flushLiveMeeting', h.context)
    }
  }

  it('reset of a running meeting persists after the drain with the drained tail lines', async () => {
    const { h, live, listen, stops, reset } = drainHost({ live: true })
    reset()
    // The save waits for the drain: nothing is persisted or cleared yet, and reset joined the drain.
    expect(h.saveTranscript).not.toHaveBeenCalled()
    expect(listen.clear).not.toHaveBeenCalled()
    expect(listen.stop).toHaveBeenCalledTimes(1)
    expect(stops).toHaveLength(1)
    // The drain commits one more window after reset was clicked.
    const tail: TranscriptLine = { speaker: 'them', text: 'Synthetic late tail committed by the drain.', t: 9 }
    live.push(tail)
    stops[0]!('drained')
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    const payload = h.saveTranscript.mock.calls[0]![0] as SaveMeeting
    expect(payload.startedAt).toBe(100)
    expect(payload.lines).toEqual([...lines, tail])
    // Cleared only after the save started. The meeting keeps its id: nothing is drafted under another one.
    expect(h.events.indexOf('clear')).toBeGreaterThan(h.events.indexOf('persist:100'))
    expect(h.context.meetingStartRef.current).toBe(100)
  })

  it('Disregard during the drain ends it: nothing waits for words that are thrown away', () => {
    const { h, listen, reset } = drainHost()
    h.context.discardedMeetingRef.current = '100'
    reset()
    expect(listen.stop).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'discard')
  })

  it('reset during the drain never wipes a meeting that started before the drain finished', async () => {
    const { h, listen, stops, reset } = drainHost({ live: true })
    reset()
    h.context.meetingStartRef.current = 205 // a new meeting began while the old drain was settling
    stops[0]!('aborted')
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((h.saveTranscript.mock.calls[0]![0] as SaveMeeting).startedAt).toBe(100)
    expect(listen.clear).not.toHaveBeenCalled()
  })

  it('reset keeps the click-time lines when the drain callback finds the live read already cleared', async () => {
    const { h, live, stops, reset } = drainHost({ live: true })
    reset()
    live.length = 0
    stops[0]!('aborted')
    await Promise.all(h.exitPromises)
    expect((h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual(lines)
  })

  it('reset after the drain already settled still persists synchronously and clears at once', async () => {
    const { h, listen, reset } = drainHost({ listening: false })
    reset()
    expect(listen.stop).not.toHaveBeenCalled()
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    expect(listen.clear).toHaveBeenCalledTimes(1)
  })

  it('quit flush waits for the stop drain and saves the drained tail lines', async () => {
    const { h, live, listen, stops, flushLiveMeeting } = drainHost()
    const flushed = flushLiveMeeting()
    await Promise.resolve()
    // Capture is stopped through the same drain path; nothing is saved before it settles.
    expect(listen.stop).toHaveBeenCalledTimes(1)
    expect(h.saveTranscript).not.toHaveBeenCalled()
    const tail: TranscriptLine = { speaker: 'them', text: 'Synthetic tail committed during the quit drain.', t: 9 }
    live.push(tail)
    stops[0]!('drained')
    await flushed
    await Promise.all(h.exitPromises)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
    const payload = h.saveTranscript.mock.calls[0]![0] as SaveMeeting
    expect(payload.startedAt).toBe(100)
    expect(payload.lines).toEqual([...lines, tail])
  })

  it('quit flush stops waiting at the drain cap and saves what it has', async () => {
    vi.useFakeTimers()
    try {
      const { h, flushLiveMeeting } = drainHost()
      const flushed = flushLiveMeeting() // the drain never settles
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_CAP_MS - 1)
      expect(h.saveTranscript).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await flushed
      await Promise.all(h.exitPromises)
      expect(h.saveTranscript).toHaveBeenCalledTimes(1)
      expect((h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual(lines)
    } finally {
      vi.useRealTimers()
    }
  })

  it('quit flush with no drain running saves at once without stopping capture again', async () => {
    const { h, listen, flushLiveMeeting } = drainHost({ listening: false })
    await flushLiveMeeting()
    await Promise.all(h.exitPromises)
    expect(listen.stop).not.toHaveBeenCalled()
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
  })

  it('New meeting with no drain running keeps the immediate save and start', async () => {
    const { h, newMeeting } = drainHost({ listening: false })
    newMeeting()
    await Promise.all(h.exitPromises)
    expect(h.startListen).toHaveBeenCalledTimes(1)
    expect(h.saveTranscript).toHaveBeenCalledTimes(1)
  })
})

// Stop -> leave Review during the drain, the cancel latch, and screen asks that outlive a Stop. These run App's
// real callbacks (reset, endReview, maybeFireRecap, the Escape handler, hotkey router, submit, askScreen, assist);
// only React state, IPC and the drain's own timing are supplied by the host.
const assignedExpressionCache = new WeakMap<ts.SourceFile, Map<string, string>>()

function assignedExpression(source: ts.SourceFile, target: string): string {
  let byTarget = assignedExpressionCache.get(source)
  if (!byTarget) {
    byTarget = new Map()
    assignedExpressionCache.set(source, byTarget)
  }
  const cached = byTarget.get(target)
  if (cached !== undefined) return cached
  const node = uniqueNode(
    source,
    (n) =>
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      n.left.getText(source) === target
  ) as ts.BinaryExpression
  const expr = node.right.getText(source)
  byTarget.set(target, expr)
  return expr
}

const appCallArgsCache = new Map<string, string[]>()

/** The argument expressions App passes to its one call of `name`. */
function appCallArgs(name: string): string[] {
  const cached = appCallArgsCache.get(name)
  if (cached) return cached
  const hits: Array<{ source: ts.SourceFile; call: ts.CallExpression }> = []
  for (const source of rendererSources) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === name) hits.push({ source, call: node })
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  if (hits.length !== 1) throw new Error(`Expected one ${name}() call, found ${hits.length}`)
  const hit = hits[0]!
  const args = hit.call.arguments.map((argument) => argument.getText(hit.source))
  appCallArgsCache.set(name, args)
  return args
}

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function stopHost(settings: Record<string, unknown> = { providerReady: true, onboardingDone: true }) {
  const h = lifecycleHost(async () => ({ path: '/synthetic/meetings/a.md' }))
  const live: TranscriptLine[] = [...lines]
  const stops: Array<(outcome: 'drained' | 'aborted' | 'revoked') => void> = []
  const askRun = vi.fn((_request: { mode: string }) => 'run-ask')
  const recapRun = vi.fn((_request: { mode: string }) => 'run-recap')
  const suggestRun = vi.fn((_request: { mode: string }) => 'run-suggest')
  const text = () => live.map((line) => `${line.speaker.toUpperCase()}: ${line.text}`).join('\n')
  const listen = {
    listening: true,
    lines: [...lines],
    getLines: () => live,
    text,
    start: vi.fn(async (..._args: unknown[]) => undefined),
    stop: vi.fn((onDrained?: (outcome: 'drained' | 'aborted' | 'revoked') => void) => {
      if (onDrained) stops.push(onDrained)
    }),
    clear: vi.fn(),
    starting: vi.fn(() => false),
    stopWaiting: vi.fn(() => false),
    endStopWait: vi.fn()
  }
  const ctx = h.context as Record<string, any>
  ctx.liveRecapTargetRef.current = null
  Object.assign(ctx, {
    listen,
    ask: { answer: null, cancel: vi.fn(() => null), clear: vi.fn(), run: askRun, fail: vi.fn() },
    recap: { answer: null, cancel: vi.fn(() => null), clear: vi.fn(), run: recapRun },
    lastQuestion: { pin: vi.fn() },
    manualSuggestTextRef: ref(''),
    suggest: { answer: null, cancel: vi.fn(), clear: vi.fn(), run: suggestRun },
    followup: { clear: vi.fn() },
    settings,
    view: 'review',
    collapsed: false,
    minimized: false,
    rightEdgeReaderShown: false,
    rightEdgePresentation: false,
    pastMeeting: null,
    document: { activeElement: null },
    ...meetingSession,
    meetingSessionRef: ref(IDLE_SESSION),
    retiringMeeting,
    drainWithCap,
    QUIT_DRAIN_CAP_MS,
    persistLiveMeetingOnExitRef: ref(ctx.persistAndRetireLiveMeeting),
    saveLiveMeetingNowRef: ref(ctx.saveLiveMeetingNow),
    writeupSpansRef: ref({ stop: vi.fn(), mark: vi.fn(), reset: vi.fn() }),
    nextMeetingStart: (previous: number) => previous + 1,
    retireSpeculativeMeeting: vi.fn(),
    freshMeetingPauseClock: () => ({}),
    meetingPauseRef: ref({}),
    historyRef: ref([]),
    copilotHistoryRef: ref([]),
    pendingUserRef: ref(null),
    memory: { newThread: () => undefined },
    newMeetingWaitRef: ref(false),
    startWatchdog: { arm: vi.fn(), disarm: vi.fn() },
    isDustReady: () => false,
    generateColdCallCoaching: vi.fn(),
    // Closed over by maybeFireRecap. Default off so existing stops do not coach.
    cloudCoachOn: settings.cloudCoachOn === true,
    meetingRunMode: () => String(settings.meetingMode ?? 'meeting'),
    coldCallSummarySelected,
    classifiedLiveMode,
    liveTitle: () => ctx.defaultMeetingTitle(ctx.listen.lines, ctx.meetingRunMode()),
    savedRecapMode,
    setRecapSkipped: vi.fn(),
    setRecapSaveError: vi.fn(),
    setInput: vi.fn(),
    setCaptureError: vi.fn(),
    setPastMeeting: vi.fn(),
    setCollapsed: vi.fn(),
    setFocusSignal: vi.fn(),
    setScreenCapturedAt: vi.fn(),
    setCapturing: vi.fn(),
    setDemoDismissed: vi.fn(),
    setShowSpec: vi.fn(),
    setPinned: vi.fn(),
    manualSuggestIdRef: ref(null),
    cancelSpeakToWriteRef: ref(null),
    // What the view state commits, once the exit animation and the transition let it.
    setViewNow: vi.fn((next: string | ((v: string) => string)) => {
      ctx.view = typeof next === 'function' ? next(ctx.view) : next
    }),
    onStop: vi.fn(),
    hideRightEdgeReader: vi.fn(),
    unminimize: vi.fn(),
    closeRightEdgeDock: vi.fn(),
    confirmReviewNavigation: async () => true,
    guardReviewNav: (proceed: () => void) => proceed(),
    startTransition: (fn: () => void) => fn(),
    requireProvider: () => true,
    capturingRef: ref(false),
    viewRef: ref('review'),
    pastOpenGate: createLatestGate(),
    openedMeetingStillWanted,
    pastMeetingMarkers: () => ({}),
    setOpenMeetingError: vi.fn(),
    setOperatorGateNotice: vi.fn(),
    STOP_STILL_FINISHING_MSG,
    listenOperatorGateNotice: () => null,
    listenGate: () => null,
    captureGate: () => null,
    noticeIfBlocked: (s: string | null, n: (x: string) => void) => (s === null ? false : (n(s), true)),
    cloudConsentFlow: { authorizeSettingsStart: () => true },
    playListenChime: vi.fn(),
    resolveListenEngine: () => 'on-device',
    refreshEntityNames: vi.fn(),
    coaching: { clear: vi.fn() },
    booking: { clear: vi.fn() },
    setTranscriptShown: vi.fn(),
    hasDisplayMismatch: () => false,
    screenRunContext: () => '',
    promptContext: () => '',
    withContext: (q: string) => q,
    assistPrompt: () => 'assist',
    assistAsk: () => ({ prompt: 'assist', redactPrompt: true, routeOn: '' }),
    typedCallAsk: (q: string) => ({ prompt: q, routeOn: q, context: '' }),
    fixedAction: <T extends object>(opts: T) => ({ ...opts, routeOn: '' }),
    isScreenCapturePermissionError: () => false,
    withCaptureTimeout: <T>(capture: Promise<T>) => capture,
    applyCaveman: (typed: string) => ({ changed: false, visiblePrompt: typed, next: false }),
    patch: vi.fn(),
    input: 'What did they just say?',
    DEMO: null,
    DEFAULT_ASK_CAVEMAN: false,
    auth: { status: { signedIn: true, configured: false, enforced: false } },
    ownerKey: 'signed-in',
    ASK_MEMORY_IDLE_MS: 60_000,
    lastTurnAtRef: ref(0),
    reduceRightEdgeDismissalLock: (current: unknown) => current,
    rightEdgeDismissalLockRef: ref(null),
    objectionStopFiredRef: ref(false),
    setConsentObjectionStopped: vi.fn(),
    settingsRef: ref({ screenAsk: true }),
    window: {
      ...ctx.window,
      toto: {
        ...ctx.window.toto,
        localPrewarm: vi.fn(async () => undefined),
        hide: vi.fn(),
        resetAskContext: vi.fn(async () => undefined),
        capture: vi.fn(),
        screenContext: vi.fn(async () => null)
      }
    }
  })
  ctx.startListen = callback('startListen', ctx) // the real one: it is the meeting boundary under test
  // setView as App builds it: the surface exit holds a Review close back (150 ms in the app), and App's own
  // request listener, taken from its actual call, is what records the leave. `commitView` is the timer firing.
  const switches: Array<() => void> = []
  const exit = createSurfaceExit({
    reducedMotion: () => false,
    surfaceShown: () => true,
    schedule: (run) => {
      switches.push(run)
      return () => void switches.splice(switches.indexOf(run), 1)
    }
  })
  const [, , , requestListener] = appCallArgs('useSurfaceExitView')
  ctx.setView = vi.fn(
    createViewSetter(
      () => ctx.view,
      ctx.setViewNow,
      exit,
      requestListener ? evaluate<ViewRequestListener>(requestListener, ctx) : undefined
    )
  )
  ctx.maybeFireRecap = callback('maybeFireRecap', ctx)
  const endReview = callback<() => void>('endReview', ctx)
  const hotkeys = owningSource('handlersRef')
  const escape = evaluate<() => Promise<void>>(assignedExpression(hotkeys, 'escapeRef.current'), ctx)
  const handlers = evaluate<(action: string) => void>(assignedExpression(hotkeys, 'handlersRef.current'), ctx)
  const submit = callback<() => void>('submit', ctx)
  return {
    h,
    ctx,
    live,
    listen,
    stops,
    askRun,
    recapRun,
    suggestRun,
    endReview,
    escape,
    handlers,
    submit,
    askScreen: callback<(prompt: string, opts?: object) => Promise<string | null>>('askScreen', ctx),
    assist: callback<() => Promise<void>>('assist', ctx),
    reset: callback<() => void>('reset', ctx),
    newMeeting: callback<() => void>('newMeeting', ctx),
    resumePastMeeting: callback<() => void>('resumePastMeeting', ctx),
    openPastMeeting: callback<(file: string) => Promise<void>>('openPastMeeting', ctx),
    maybeFireRecap: ctx.maybeFireRecap as () => void,
    /** React commits a view change: run the effect that watches it. */
    commitView: () => {
      for (const run of switches.splice(0)) run()
    },
    /** The drain commits one more window, then listening turns false and the recap effect runs. */
    finishDrain(tail?: TranscriptLine) {
      if (tail) live.push(tail)
      listen.lines = [...live]
      listen.listening = false
      for (const onDrained of stops.splice(0)) onDrained('drained')
      ctx.maybeFireRecap()
    }
  }
}

const drainTail: TranscriptLine = { speaker: 'them', text: 'Synthetic tail committed during the drain.', t: 9 }
const recapRuns = (run: { mock: { calls: Array<[{ mode: string }]> } }) =>
  run.mock.calls.map(([request]) => request.mode).filter((mode) => mode === 'recap' || mode === 'summary')

// New meeting pressed while the last words are being written waits for them. Quit and Log out end that wait.
describe('a Quit or Log out while the next meeting waits for the last words', () => {
  it.each<[string, (s: ReturnType<typeof stopHost>) => void]>([
    ['after Stop', (s) => s.endReview()],
    ['after a new chat', (s) => s.reset()]
  ])('starts no further meeting, %s', async (_name, end) => {
    const s = stopHost()
    s.ctx.meetingSessionRef.current = meetingSessionNext(IDLE_SESSION, 'start')
    end(s)
    s.ctx.startListen() // New meeting, pressed during the drain
    const flushed = callback<() => Promise<void>>('flushLiveMeeting', s.ctx)() // Quit and Log out both run this
    await settle()
    s.finishDrain(drainTail)
    await flushed
    await settle()
    await Promise.all(s.h.exitPromises)
    expect(s.listen.start).not.toHaveBeenCalled()
  })
})

describe('leaving Review while Stop drains', () => {
  it('Escape during the drain: the saved meeting holds the drained tail and its summary is still requested', async () => {
    const s = stopHost()
    s.endReview()
    await s.escape()
    await settle()
    s.finishDrain(drainTail) // the drain ends while the Review exit is still playing
    await settle()
    s.commitView()
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
  })

  // The view change away from Review commits only after the surface exit (150 ms) and a transition, so the
  // drain can end in between: the leave is the request, not the commit.
  it('the Ask hotkey during the drain: drain ends before the view switch commits, summary requested, tail saved', async () => {
    const s = stopHost()
    s.endReview()
    s.handlers('ask')
    expect(s.ctx.view).toBe('review') // requested, not yet committed
    s.finishDrain(drainTail)
    await settle()
    s.commitView()
    expect(s.ctx.view).toBe('copilot')
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  it('submitting a question during the drain: drain ends before the switch commits, summary requested, tail saved', async () => {
    const s = stopHost()
    s.endReview()
    s.submit() // listening is still true, so it routes to the copilot suggestion
    expect(s.ctx.view).toBe('review')
    s.finishDrain(drainTail)
    await settle()
    s.commitView()
    expect(s.ctx.view).toBe('copilot')
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  // Close summary and Done run reset; while Stop still drains that only leaves the page, as Escape does.
  it('Close summary during the drain: same meeting, length to the Stop, drained tail saved, summary requested', async () => {
    const s = stopHost()
    const at = (now: number) =>
      (s.ctx.Date = class extends Date {
        static now = (): number => now
      })
    s.ctx.freshMeetingPauseClock = freshMeetingPauseClock
    s.ctx.meetingPauseRef = ref(freshMeetingPauseClock())
    at(10_000)
    s.endReview()
    at(40_000) // the drain is slow
    s.reset()
    s.commitView()
    expect(s.ctx.view).toBe('answer')
    expect(s.listen.stop).toHaveBeenCalledTimes(1) // the Stop only
    expect(s.ctx.meetingStartRef.current).toBe(100) // the draft autosave keeps writing under this meeting
    s.finishDrain(drainTail)
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    const payload = s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting
    expect(payload.startedAt).toBe(100)
    expect(payload.durationMs).toBe(9_900)
    expect(payload.lines).toEqual([...lines, drainTail])
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
  })

  // The shortcut for a new chat on a running meeting, then New meeting before its drain is over.
  it('reset of a running meeting: one save under its own id, its length ends at the reset, one new start', async () => {
    const s = stopHost()
    const at = (now: number) =>
      (s.ctx.Date = class extends Date {
        static now = (): number => now
      })
    s.ctx.freshMeetingPauseClock = freshMeetingPauseClock
    s.ctx.meetingPauseRef = ref(freshMeetingPauseClock())
    s.ctx.meetingSessionRef.current = meetingSessionNext(IDLE_SESSION, 'start')
    at(10_000)
    s.reset()
    expect(s.ctx.meetingStartRef.current).toBe(100) // what the draft autosave writes under while the drain runs
    at(40_000)
    s.newMeeting()
    s.finishDrain(drainTail)
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    const payload = s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting
    expect(payload.startedAt).toBe(100)
    expect(payload.durationMs).toBe(9_900)
    expect(payload.lines).toEqual([...lines, drainTail])
  })

  it('a screen ask from the draining Review does not replace the summary of that meeting', async () => {
    const s = stopHost()
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    s.endReview()
    const asked = s.askScreen('Help me with what is on my screen.', {}) // asks for the Answer view, not yet committed
    s.finishDrain(drainTail)
    await settle()
    s.commitView()
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await asked
    await settle()
    await Promise.all(s.h.exitPromises)
    expect(s.askRun.mock.calls.map(([request]) => request.mode)).toEqual(['vision'])
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  it('staying in Review through the drain still saves the transcript and fires the recap once', async () => {
    const s = stopHost()
    s.endReview()
    s.finishDrain(drainTail)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  it('fires cold-call coaching only when that meeting ran in cold-call mode and a cloud coach is on', async () => {
    const meeting = stopHost({ providerReady: true, cloudCoachOn: true, meetingMode: 'meeting' })
    meeting.endReview()
    meeting.finishDrain(drainTail)
    await settle()
    expect(meeting.ctx.generateColdCallCoaching).not.toHaveBeenCalled()
    expect(meeting.recapRun.mock.calls.at(-1)?.[0]).toMatchObject({ mode: 'recap', recapMode: 'meeting' })

    const off = stopHost({ providerReady: true, cloudCoachOn: false, meetingMode: 'cold-call' })
    off.endReview()
    off.finishDrain(drainTail)
    await settle()
    expect(off.ctx.generateColdCallCoaching).not.toHaveBeenCalled()

    const on = stopHost({ providerReady: true, cloudCoachOn: true, meetingMode: 'cold-call' })
    on.endReview()
    on.finishDrain(drainTail)
    await settle()
    expect(on.ctx.generateColdCallCoaching).toHaveBeenCalledTimes(1)
    expect(on.recapRun.mock.calls.at(-1)?.[0]).toMatchObject({ mode: 'recap', recapMode: 'cold-call' })
  })

  it('writes no coaching when Review was left during the drain: only that page shows it', async () => {
    const settings = { providerReady: true, onboardingDone: true, cloudCoachOn: true, meetingMode: 'cold-call' }
    const s = stopHost(settings)
    s.endReview()
    s.handlers('ask')
    s.finishDrain(drainTail)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.ctx.generateColdCallCoaching).not.toHaveBeenCalled()
  })
})

describe('screen asks that outlive a Stop', () => {
  it('askScreen: a capture resolving after the recap started does not replace the recap', async () => {
    const s = stopHost()
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    const asked = s.askScreen('Help me with what is on my screen.', {})
    s.endReview()
    s.finishDrain()
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await asked
    expect(s.askRun).not.toHaveBeenCalled()
  })

  it('assist: a capture resolving after Stop does not start a screen suggestion', async () => {
    const s = stopHost({ providerReady: true, screenAsk: true, visionAvailable: true })
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    const assisted = s.assist()
    s.endReview()
    s.finishDrain()
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await assisted
    expect(s.suggestRun).not.toHaveBeenCalled()
  })

  // Every meeting boundary, not only Stop: New meeting while listening ends the meeting the ask was made in.
  for (const outcome of ['resolves', 'fails'] as const) {
    const finishCapture = (capture: ReturnType<typeof deferred<{ image: string; capturedAt: number }>>) =>
      outcome === 'resolves'
        ? capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
        : capture.reject(new Error('capture failed'))

    it(`askScreen: a capture that ${outcome} after New meeting started is dropped`, async () => {
      const s = stopHost()
      const capture = deferred<{ image: string; capturedAt: number }>()
      s.ctx.window.toto.capture = vi.fn(() => capture.promise)
      const asked = s.askScreen('Help me with what is on my screen.', {})
      s.newMeeting()
      finishCapture(capture)
      await asked
      expect(s.askRun).not.toHaveBeenCalled()
    })

    it(`assist: a capture that ${outcome} after New meeting started is dropped`, async () => {
      const s = stopHost({ providerReady: true, screenAsk: true, visionAvailable: true })
      const capture = deferred<{ image: string; capturedAt: number }>()
      s.ctx.window.toto.capture = vi.fn(() => capture.promise)
      const assisted = s.assist()
      s.newMeeting()
      finishCapture(capture)
      await assisted
      expect(s.suggestRun).not.toHaveBeenCalled()
    })

    // Positive control: the same asks with no boundary in between do run, so the drops above are the guard.
    it(`controls: with no boundary a capture that ${outcome} is acted on once`, async () => {
      const s = stopHost({ providerReady: true, screenAsk: true, visionAvailable: true })
      const screen = deferred<{ image: string; capturedAt: number }>()
      s.ctx.window.toto.capture = vi.fn(() => screen.promise)
      const asked = s.askScreen('Help me with what is on my screen.', {})
      finishCapture(screen)
      await asked
      expect(s.askRun.mock.calls.map(([request]) => request.mode)).toEqual([
        outcome === 'resolves' ? 'vision' : 'answer'
      ])
      const shot = deferred<{ image: string; capturedAt: number }>()
      s.ctx.window.toto.capture = vi.fn(() => shot.promise)
      const assisted = s.assist()
      finishCapture(shot)
      await assisted
      expect(s.suggestRun.mock.calls.map(([request]) => request.mode)).toEqual([
        outcome === 'resolves' ? 'vision' : 'answer'
      ])
    })
  }
})

describe('Review during the drain is not abandoned by another meeting', () => {
  it('Resume session on the draining Review waits for the drain, saves the drained tail once, then starts once with the recap seed', async () => {
    const s = stopHost()
    s.listen.start.mockImplementation(async () => {
      s.h.events.push('listen.start')
    })
    s.endReview()
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.listen.stop).toHaveBeenCalledTimes(1) // the Stop only: the page still owns the drain
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled() // the Review stays until a meeting really starts
    expect(s.listen.clear).not.toHaveBeenCalled()
    expect(s.h.saveTranscript).not.toHaveBeenCalled()
    expect(s.ctx.meetingSessionRef.current).toMatchObject({ phase: 'stopping', recap: 'armed' })
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.ctx.setPastMeeting).toHaveBeenCalledWith(null)
    expect(s.listen.stop).toHaveBeenCalledTimes(1) // the deferred start did not wait again
    expect(s.ctx.meetingSessionRef.current.phase).toBe('live')
    expect(s.ctx.copilotHistoryRef.current[0].content).toContain('Earlier synthetic recap.')
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
    expect(s.h.events.indexOf('listen.start')).toBeGreaterThan(s.h.events.indexOf('persist:100'))
  })

  it('opening a past meeting on the draining Review: tail saved, the summary stays with the meeting that ended', async () => {
    const s = stopHost()
    s.endReview()
    const read = deferred<{ ok: true; title: string; recap: string; lines: TranscriptLine[] }>()
    s.ctx.window.toto.recallRead = vi.fn(() => read.promise)
    const opened = s.openPastMeeting('past.md')
    // The read is slow (a cloud-only download): the drain settles while it is still in flight.
    s.finishDrain(drainTail)
    await settle()
    read.resolve({ ok: true, title: 'Past', recap: 'Old recap', lines: [] })
    await opened
    expect(s.ctx.view).toBe('review') // still the Review view, now showing another meeting
    await settle()
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  it('a consent-accepted start during the drain is deferred by startListen itself and keeps its consent', async () => {
    const s = stopHost()
    s.endReview()
    const consent = { engine: 'nova', requestedTracks: ['microphone'], disclosureVersion: 1 }
    ;(s.ctx.startListen as (rescue: boolean, consent: unknown) => void)(false, consent)
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.listen.stop).toHaveBeenCalledTimes(1)
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.listen.start.mock.calls[0]![5]).toBe(consent)
    expect(s.listen.stop).toHaveBeenCalledTimes(1)
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
  })

  it('New meeting during the stop drain saves the drained tail, asks for its summary, then starts the new meeting', async () => {
    const s = stopHost()
    s.recapRun.mockImplementation(() => {
      s.h.events.push('recap.run')
      return 'run-recap'
    })
    s.listen.start.mockImplementation(async () => {
      s.h.events.push('listen.start')
    })
    s.endReview()
    s.newMeeting()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.h.saveTranscript).not.toHaveBeenCalled()
    expect(s.h.ui.setNewMeetingToast).not.toHaveBeenCalled() // nothing is recording yet
    const tail: TranscriptLine = { speaker: 'you', text: 'Synthetic late tail from the drain.', t: 9 }
    s.finishDrain(tail)
    await settle()
    await Promise.all(s.h.exitPromises)
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.h.events.indexOf('listen.start')).toBeGreaterThan(s.h.events.indexOf('recap.run'))
    expect(s.ctx.recap.cancel).toHaveBeenCalledWith('keep') // the summary runs on into the file of its meeting
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, tail])
    expect(s.h.events.indexOf('listen.start')).toBeGreaterThan(s.h.events.indexOf('persist:100'))
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.h.ui.setNewMeetingToast).toHaveBeenCalledWith(true)
  })

  it('a yes given after the drain finished saves the drained meeting before the new one starts', async () => {
    let answer!: (choice: 'save') => void
    vi.stubGlobal('window', { __metisWaitingSpeechSeconds: 14 })
    try {
      const s = stopHost()
      s.ctx.navigationGuard = { request: () => new Promise((resolve) => void (answer = resolve)) }
      s.listen.stopWaiting.mockReturnValue(true)
      s.listen.start.mockImplementation(async () => {
        s.h.events.push('listen.start')
      })
      s.endReview()
      s.newMeeting()
      expect(s.listen.stop).toHaveBeenCalledTimes(1) // only the Stop: nothing is given up before the answer
      s.finishDrain(drainTail)
      answer('save')
      await settle()
      await Promise.all(s.h.exitPromises)
      expect(s.listen.start).toHaveBeenCalledTimes(1)
      expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
      expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
      expect(s.h.events.indexOf('listen.start')).toBeGreaterThan(s.h.events.indexOf('persist:100'))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a second New meeting click during the same drain does not start two meetings', async () => {
    const s = stopHost()
    s.endReview()
    s.newMeeting()
    s.newMeeting()
    s.finishDrain()
    await settle()
    await Promise.all(s.h.exitPromises)
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.listen.stop).toHaveBeenCalledTimes(1)
  })

  it('New meeting after a reset in the same drain: the meeting is saved once with its summary, one start', async () => {
    const s = stopHost()
    s.endReview()
    s.reset()
    expect(s.listen.stop).toHaveBeenCalledTimes(1) // the Stop: reset during its drain only leaves the page
    expect(s.h.saveTranscript).not.toHaveBeenCalled()
    s.newMeeting()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.listen.stop).toHaveBeenCalledTimes(1)
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    await Promise.all(s.h.exitPromises)
    await settle()
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1) // the reset meeting, never again under the next owner
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).startedAt).toBe(100)
    expect((s.h.saveTranscript.mock.calls[0]![0] as SaveMeeting).lines).toEqual([...lines, drainTail])
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
  })

  it('Resume on a saved typed chat starts no recording', async () => {
    const s = stopHost()
    s.endReview()
    s.ctx.pastMeeting = { recap: 'user: a question', chat: [{ role: 'user', text: 'a question' }] }
    s.resumePastMeeting()
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled()
  })

  it('Resume while a start already waits for the drain keeps the past meeting open and starts nothing of its own', async () => {
    const s = stopHost()
    s.endReview()
    s.newMeeting() // the first start of this drain is queued on it
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting()
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled()
    expect(s.listen.stop).toHaveBeenCalledTimes(1)
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.ctx.copilotHistoryRef.current).toEqual([]) // the queued New meeting start carries no seed
  })

  it('the queued start that lands after a dropped Resume clears the past meeting it left behind', async () => {
    const s = stopHost()
    s.endReview()
    s.newMeeting() // the first start of this drain is queued on it
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting() // dropped: the queued start wins and the Review stays for now
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled()
    s.finishDrain(drainTail)
    await settle()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.ctx.setPastMeeting).toHaveBeenCalledExactlyOnceWith(null) // the landed start owns the view, so the old Review too
  })

  it('New meeting from a past-meeting Review with no drain running clears the past meeting before it starts', () => {
    const s = stopHost()
    s.listen.listening = false // nothing draining
    s.listen.lines = []
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.newMeeting()
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.ctx.setPastMeeting).toHaveBeenCalledExactlyOnceWith(null)
    expect(s.ctx.copilotHistoryRef.current).toEqual([]) // New meeting never seeds from the past recap
  })

  it('Resume whose start opens the cloud consent prompt keeps its recap seed for the accepted start', () => {
    const s = stopHost()
    s.listen.listening = false // nothing draining: the only wait is the consent prompt
    s.listen.lines = []
    const prompts: unknown[][] = []
    s.ctx.cloudConsentFlow = {
      authorizeSettingsStart: vi.fn((...args: unknown[]) => {
        if (args[2]) return true // a consent came back from the prompt
        prompts.push(args)
        return false
      })
    }
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(1)
    // The prompt accepts: it starts with the consent and whatever continuation the request carried.
    const [rescue, , , afterStart] = prompts[0]! as [boolean, unknown, unknown, (() => void) | undefined]
    const consent = { requestedTracks: ['microphone'], disclosureVersion: 1 }
    ;(s.ctx.startListen as (...args: unknown[]) => void)(rescue, consent, afterStart)
    expect(s.listen.start).toHaveBeenCalledTimes(1)
    expect(s.ctx.copilotHistoryRef.current).toHaveLength(2)
    expect(s.ctx.copilotHistoryRef.current[0].content).toContain('Earlier synthetic recap.')
  })
})

describe('a screen ask deferred across a reset', () => {
  // From a finished Review the ask's own view change retires the session; reset must still move the epoch.
  const reviewed = (settings?: Record<string, unknown>) => {
    const s = stopHost(settings)
    s.endReview()
    s.finishDrain(drainTail)
    return s
  }

  it('askScreen from Review, then New chat: the capture that resolves later is dropped', async () => {
    const s = reviewed()
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    const asked = s.askScreen('Help me with what is on my screen.', {})
    s.reset()
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await asked
    expect(s.askRun).not.toHaveBeenCalled()
  })

  it('assist from Review, then New chat: the capture that resolves later is dropped', async () => {
    const s = reviewed({ providerReady: true, onboardingDone: true, screenAsk: true, visionAvailable: true })
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    const assisted = s.assist()
    s.reset()
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await assisted
    expect(s.suggestRun).not.toHaveBeenCalled()
  })

  it('control: the same ask with no reset runs', async () => {
    const s = reviewed()
    const capture = deferred<{ image: string; capturedAt: number }>()
    s.ctx.window.toto.capture = vi.fn(() => capture.promise)
    const asked = s.askScreen('Help me with what is on my screen.', {})
    capture.resolve({ image: 'synthetic-image', capturedAt: 5 })
    await asked
    expect(s.askRun.mock.calls.map(([request]) => request.mode)).toEqual(['vision'])
  })
})

describe('the cancel latch after reset', () => {
  it('the next ask after a reset with nothing streaming is remembered and chimes', async () => {
    vi.resetModules()
    type Effect = { fn: () => void }
    const store: {
      refs: Array<{ current: unknown }>
      deps: Array<unknown[] | undefined>
      pending: Effect[]
      cursor: number
    } = {
      refs: [],
      deps: [],
      pending: [],
      cursor: 0
    }
    const useEffect = (fn: () => void, deps?: unknown[]) => {
      const slot = store.cursor++
      const prev = store.deps[slot]
      const same = deps && prev && deps.length === prev.length && deps.every((d, i) => Object.is(d, prev[i]))
      store.deps[slot] = deps
      if (!same) store.pending.push({ fn })
    }
    const useRef = (initial: unknown) => {
      const slot = store.cursor++
      return (store.refs[slot] ??= { current: initial })
    }
    const playCue = vi.fn()
    vi.doMock('react', () => ({ useEffect, useLayoutEffect: useEffect, useRef }))
    vi.doMock('./lib/sound', () => ({ playCue, playClick: vi.fn(), setSoundsEnabled: vi.fn() }))
    vi.doMock('./lib/conversation-persistence', () => ({
      assistantIdForMode: (mode: string) => `assistant-${mode}`,
      useConversationPersistence: () => ({ record: vi.fn(), activeConversationId: null, newThread: vi.fn() })
    }))
    vi.doMock('./lib/active-mode', () => ({ setActiveMode: vi.fn() }))
    const g = globalThis as Record<string, unknown>
    const priorWindow = g.window
    try {
      const { useAppSoundCues } = await import('./lib/app-sound-cues')
      const { useConversationMemory } = await import('./lib/conversation-memory')
      g.window = {
        toto: { onSessionOutputsStale: () => () => undefined },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
      const s = stopHost()
      const ctx = s.ctx
      const memoryArgs = appCallArgs('useConversationMemory').join(', ')
      expect(memoryArgs).toContain('ownerKey')
      const soundArgs = appCallArgs('useAppSoundCues').join(', ')
      const history = ctx.historyRef as { current: Array<{ role: string; content: string }> }
      const render = (answer: AnswerState | null) => {
        ctx.ask.answer = answer
        store.cursor = 0
        store.pending = []
        // App's own order: follow-up memory first, then the sound cues.
        useConversationMemory(...evaluate<[never, never, never, never]>(`[${memoryArgs}]`, ctx))
        useAppSoundCues(...evaluate<[never, never, never]>(`[${soundArgs}]`, ctx))
        for (const effect of store.pending) effect.fn()
      }
      const answer = (streaming: boolean): AnswerState => ({
        id: 'ask-1',
        prompt: 'q',
        text: streaming ? 'par' : 'A full synthetic answer.',
        streaming,
        error: null,
        completion: streaming ? 'pending' : 'complete'
      })
      render(null)
      // The real reset callback, with no answer on screen: ask.clear changes nothing for the hooks.
      ctx.listen.listening = false
      ctx.view = 'answer'
      s.reset()
      render(null)
      ctx.pendingUserRef.current = { id: 'ask-1', q: 'What changed?' }
      render(answer(true))
      render(answer(false))
      expect(history.current.map((turn) => turn.content)).toEqual(['What changed?', 'A full synthetic answer.'])
      expect(playCue).toHaveBeenCalledWith('ready')
    } finally {
      g.window = priorWindow
      vi.doUnmock('react')
      vi.doUnmock('./lib/sound')
      vi.doUnmock('./lib/conversation-persistence')
      vi.doUnmock('./lib/active-mode')
      vi.resetModules()
    }
  })

  it('a follow-up after the idle window leaves the older turns behind', async () => {
    vi.resetModules()
    type Effect = { fn: () => void }
    const store: {
      refs: Array<{ current: unknown }>
      deps: Array<unknown[] | undefined>
      pending: Effect[]
      cursor: number
    } = {
      refs: [],
      deps: [],
      pending: [],
      cursor: 0
    }
    const useEffect = (fn: () => void, deps?: unknown[]) => {
      const slot = store.cursor++
      const prev = store.deps[slot]
      const same = deps && prev && deps.length === prev.length && deps.every((d, i) => Object.is(d, prev[i]))
      store.deps[slot] = deps
      if (!same) store.pending.push({ fn })
    }
    const useRef = (initial: unknown) => {
      const slot = store.cursor++
      return (store.refs[slot] ??= { current: initial })
    }
    const playCue = vi.fn()
    vi.doMock('react', () => ({ useEffect, useLayoutEffect: useEffect, useRef }))
    vi.doMock('./lib/sound', () => ({ playCue, playClick: vi.fn(), setSoundsEnabled: vi.fn() }))
    vi.doMock('./lib/conversation-persistence', () => ({
      assistantIdForMode: (mode: string) => `assistant-${mode}`,
      useConversationPersistence: () => ({ record: vi.fn(), activeConversationId: null, newThread: vi.fn() })
    }))
    vi.doMock('./lib/active-mode', () => ({ setActiveMode: vi.fn() }))
    const g = globalThis as Record<string, unknown>
    const priorWindow = g.window
    try {
      const { useAppSoundCues } = await import('./lib/app-sound-cues')
      const { useConversationMemory } = await import('./lib/conversation-memory')
      g.window = {
        toto: { onSessionOutputsStale: () => () => undefined },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
      const s = stopHost()
      const ctx = s.ctx
      ctx.listen.listening = false
      const memoryArgs = appCallArgs('useConversationMemory').join(', ')
      expect(memoryArgs).toContain('ownerKey')
      const soundArgs = appCallArgs('useAppSoundCues').join(', ')
      const history = ctx.historyRef as { current: Array<{ role: string; content: string }> }
      const render = (answer: AnswerState | null) => {
        ctx.ask.answer = answer
        store.cursor = 0
        store.pending = []
        // App's own order: follow-up memory first, then the sound cues.
        useConversationMemory(...evaluate<[never, never, never, never]>(`[${memoryArgs}]`, ctx))
        useAppSoundCues(...evaluate<[never, never, never]>(`[${soundArgs}]`, ctx))
        for (const effect of store.pending) effect.fn()
      }
      const answer = (streaming: boolean): AnswerState => ({
        id: 'ask-1',
        prompt: 'q',
        text: streaming ? 'par' : 'A full synthetic answer.',
        streaming,
        error: null,
        completion: streaming ? 'pending' : 'complete'
      })
      render(null)
      // Turns restored from the saved chat, the last one older than the idle window.
      history.current = [
        { role: 'user', content: 'Old question' },
        { role: 'assistant', content: 'Old answer' }
      ]
      ;(ctx.lastTurnAtRef as { current: number }).current = Date.now() - 11 * 60_000
      ctx.pendingUserRef.current = { id: 'ask-1', q: 'What changed?' }
      render(answer(false))
      expect(history.current.map((turn) => turn.content)).toEqual(['What changed?', 'A full synthetic answer.'])

      // Asked inside the window and answered after it, then asked during a meeting: neither loses a turn.
      const clock = vi.spyOn(Date, 'now')
      const start = 1_000_000_000_000
      const ask = (id: string, askedAt: number, answeredAt: number) => {
        ctx.pendingUserRef.current = { id, q: id }
        clock.mockReturnValue(askedAt)
        render({ ...answer(true), id })
        clock.mockReturnValue(answeredAt)
        render({ ...answer(false), id })
      }
      ;(ctx.lastTurnAtRef as { current: number }).current = start
      ask('ask-2', start + 9.5 * 60_000, start + 10.5 * 60_000)
      expect(history.current).toHaveLength(4)
      ctx.listen.listening = true
      ask('ask-3', start + 30 * 60_000, start + 30 * 60_000)
      expect(history.current).toHaveLength(6)
      clock.mockRestore()
    } finally {
      g.window = priorWindow
      vi.doUnmock('react')
      vi.doUnmock('./lib/sound')
      vi.doUnmock('./lib/conversation-persistence')
      vi.doUnmock('./lib/active-mode')
      vi.resetModules()
    }
  })
})

describe('New meeting and Resume go through the Listen rights preflight', () => {
  /** A preflight that refuses: the rights message is posted and the start is never run. */
  const refuse = (ctx: { startUnlessRightsOff?: unknown }): void => {
    ctx.startUnlessRightsOff = (_source: unknown, notify: (m: string) => void) => notify(LISTEN_RIGHTS_MSG)
  }
  const allow = (ctx: { startUnlessRightsOff?: unknown }): void => {
    ctx.startUnlessRightsOff = (_source: unknown, _notify: unknown, start: () => void) => start()
  }

  it('a refused New meeting saves nothing, starts nothing and says why once', () => {
    const s = stopHost({ providerReady: true, audioSource: 'both' })
    refuse(s.ctx)
    s.newMeeting()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.listen.clear).not.toHaveBeenCalled()
    expect(s.h.saveTranscript).not.toHaveBeenCalled()
    expect(s.ctx.setOperatorGateNotice).toHaveBeenCalledExactlyOnceWith(LISTEN_RIGHTS_MSG)
  })

  it('a refused Resume keeps the Review on screen and starts nothing', () => {
    const s = stopHost({ providerReady: true, audioSource: 'both' })
    refuse(s.ctx)
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting()
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled()
    expect(s.listen.start).not.toHaveBeenCalled()
    expect(s.ctx.setOperatorGateNotice).toHaveBeenCalledExactlyOnceWith(LISTEN_RIGHTS_MSG)
  })

  it('a refused Resume, then Ready, runs Resume (not a new meeting) and only then clears the Review', () => {
    const s = stopHost({ providerReady: true, audioSource: 'both' })
    refuse(s.ctx)
    s.ctx.pastMeeting = { recap: 'Earlier synthetic recap.' }
    s.resumePastMeeting()
    expect(s.ctx.setPastMeeting).not.toHaveBeenCalled()
    allow(s.ctx) // the grant landed: the preflight now passes
    const toggle = vi.fn()
    const rightsStart = s.ctx.rightsStart as { runPending: (h: Record<RightsEntry, () => void>, l: boolean) => void }
    rightsStart.runPending({ listen: toggle, 'new-meeting': s.newMeeting, resume: s.resumePastMeeting }, false)
    expect(toggle).not.toHaveBeenCalled()
    expect(s.ctx.setPastMeeting).toHaveBeenCalledWith(null)
  })
})

function previousAsk(): AnswerState {
  return {
    id: 'ask-2-plus-2',
    text: '4',
    streaming: false,
    error: null,
    prompt: 'What is 2 + 2?',
    completion: 'complete'
  }
}

/** The recap prop Review receives, from App's real resolver call and real prop expression. */
function shownReviewRecap(ctx: Record<string, any>): AnswerState | null {
  ctx.pm = ctx.pastMeeting ?? null
  ctx.recapGen ??= { answer: null }
  ctx.recapGenTarget ??= null
  ctx.recapGenRunIdRef ??= { current: '' }
  ctx.recapGenPrevTextRef ??= { current: '' }
  ctx.resolveReviewRecap = resolveReviewRecap
  const resolved = evaluate<ReturnType<typeof resolveReviewRecap> & { liveRecap?: AnswerState | null }>(
    `resolveReviewRecap(${appCallArgs('resolveReviewRecap')[0]})`,
    ctx
  )
  ctx.generatingThisPm = resolved.generatingThisPm
  ctx.recapGenDisplay = resolved.recapGenDisplay
  ctx.liveRecap = resolved.liveRecap
  ctx.ownRecap = resolved.ownRecap
  return reviewProp<AnswerState | null>('recap', ctx)
}

function silence(s: ReturnType<typeof stopHost>): void {
  s.live.splice(0, s.live.length)
  s.listen.lines = []
  s.listen.listening = true
  s.ctx.liveRecapTargetRef.current = null
  s.ctx.meetingSessionRef.current = { phase: 'live', epoch: 1 }
}

describe('a silent listen does not reuse an earlier answer as the meeting summary', () => {
  it('ask, then a silent listen: Review shows no summary and the ask panel keeps the answer', () => {
    const s = stopHost()
    const answer = previousAsk()
    s.ctx.recap.answer = answer
    silence(s)
    s.endReview()
    expect(shownReviewRecap(s.ctx)).toBeNull()
    expect(s.ctx.recap.answer).toBe(answer)
    s.finishDrain()
    expect(s.ctx.recap.clear).not.toHaveBeenCalled()
    expect(s.ctx.recap.answer).toBe(answer)
    expect(s.h.saveTranscript).not.toHaveBeenCalled()
    expect(shownReviewRecap(s.ctx)).toBeNull()
  })

  it('the none branch leaves the ask in place and Review still has no summary', () => {
    const s = stopHost()
    const answer = previousAsk()
    s.ctx.recap.answer = answer
    s.live.splice(0, s.live.length)
    s.listen.lines = []
    s.listen.listening = false
    s.ctx.liveRecapTargetRef.current = null
    s.ctx.meetingSessionRef.current = { phase: 'idle', epoch: 1 }
    s.maybeFireRecap()
    expect(s.ctx.recap.clear).not.toHaveBeenCalled()
    expect(s.ctx.recap.answer).toBe(answer)
    expect(shownReviewRecap(s.ctx)).toBeNull()
  })

  it('a Stop with no speech does not show an earlier answer as the summary', () => {
    const s = stopHost()
    const answer = previousAsk()
    s.ctx.recap.answer = answer
    s.live.splice(0, s.live.length)
    s.listen.lines = []
    s.listen.listening = false
    s.ctx.liveRecapTargetRef.current = null
    s.ctx.meetingSessionRef.current = { phase: 'stopping', recap: 'armed', epoch: 2 }
    s.maybeFireRecap()
    expect(s.ctx.recap.clear).not.toHaveBeenCalled()
    expect(s.ctx.recap.answer).toBe(answer)
    expect(shownReviewRecap(s.ctx)).toBeNull()
  })

  it('speech that belongs to another answer stays off the summary', () => {
    const s = stopHost()
    const answer = previousAsk()
    s.ctx.recap.answer = answer
    s.listen.listening = false
    s.ctx.liveRecapTargetRef.current = null
    s.ctx.meetingSessionRef.current = { phase: 'review', epoch: 2 }
    expect(s.ctx.recap.answer).toBe(answer)
    expect(shownReviewRecap(s.ctx)).toBeNull()
  })

  it('a matching recap id and speech still show that streaming recap', () => {
    const s = stopHost()
    const recap: AnswerState = {
      id: 'run-recap',
      text: 'Synthetic summary of the spoken meeting.',
      streaming: true,
      error: null,
      prompt: 'Summarize this meeting.'
    }
    s.ctx.recap.answer = recap
    s.ctx.liveRecapTargetRef.current = { ownerId: '100', runId: 'run-recap', file: null, priorText: '' }
    s.listen.listening = false
    s.ctx.meetingSessionRef.current = { phase: 'review', epoch: 2 }
    expect(shownReviewRecap(s.ctx)).toBe(recap)
  })

  it('a spoken stop keeps the ask text, then shows the recap once its first token arrives', () => {
    const s = stopHost()
    const previous = previousAsk()
    s.ctx.recap.answer = previous
    s.listen.listening = false
    s.ctx.meetingSessionRef.current = { phase: 'stopping', recap: 'armed', epoch: 2 }
    s.ctx.recap.run = (req: { prompt?: string }) => {
      s.ctx.recap.answer = {
        ...previous,
        id: 'run-spoken',
        streaming: true,
        awaitingFirst: true,
        error: null,
        prompt: req.prompt ?? '',
        completion: 'pending'
      }
      return 'run-spoken'
    }
    s.maybeFireRecap()
    expect(s.ctx.liveRecapTargetRef.current).toMatchObject({ runId: 'run-spoken' })
    expect(s.ctx.recap.clear).not.toHaveBeenCalled()
    expect(s.ctx.recap.answer?.text).toBe('4')
    expect(shownReviewRecap(s.ctx)).toBeNull()
    const streaming = {
      ...s.ctx.recap.answer,
      text: 'Synthetic summary of the spoken meeting.',
      awaitingFirst: false
    }
    s.ctx.recap.answer = streaming
    expect(shownReviewRecap(s.ctx)).toBe(streaming)
  })

  it('does not show the previous ask text while the recap awaits its first token', () => {
    const s = stopHost()
    const carried: AnswerState = { ...previousAsk(), id: 'run-recap', streaming: true, awaitingFirst: true }
    s.ctx.recap.answer = carried
    s.ctx.liveRecapTargetRef.current = { ownerId: '100', runId: 'run-recap', file: null, priorText: '' }
    s.listen.listening = false
    expect(shownReviewRecap(s.ctx)).toBeNull()
    expect(s.ctx.recap.answer).toBe(carried)
  })

  it('a whitespace transcript does not show a matching ask as the summary', () => {
    const s = stopHost()
    const answer = previousAsk()
    s.ctx.recap.answer = answer
    s.ctx.liveRecapTargetRef.current = { ownerId: '100', runId: answer.id, file: null, priorText: '' }
    s.listen.text = () => '  \n\t'
    s.listen.listening = false
    expect(shownReviewRecap(s.ctx)).toBeNull()
    expect(s.ctx.recap.answer).toBe(answer)
  })

  it('a past meeting still shows its saved recap, not the live ask', () => {
    const s = stopHost()
    s.ctx.recap.answer = previousAsk()
    s.ctx.pastMeeting = {
      file: 'notes/synthetic.md',
      recap: 'Saved synthetic recap.',
      lines: [],
      startedAt: 1
    }
    s.ctx.recapGenTarget = null
    s.listen.listening = false
    expect(shownReviewRecap(s.ctx)).toEqual({
      id: 'past',
      text: 'Saved synthetic recap.',
      streaming: false,
      error: null,
      prompt: ''
    })
    expect(s.ctx.recap.answer?.text).toBe('4')
  })
})

describe('New chat lets a summary run on only when the meeting is saved', () => {
  it('cancels it when the meeting was thrown away or nothing will write it', () => {
    expect(owningSource('reset').text).toContain("cancelForExit(persistsOnExit ? 'keep' : undefined)")
  })
})

describe('a summary belongs to its meeting, not to the screen', () => {
  it('a summary that ends while another view is open is still written into its meeting', async () => {
    const h = lifecycleHost(async () => ({ path: 'unused.md' }))
    Object.assign(h.context, {
      view: 'history',
      savedPath: '/synthetic/meetings/a.md',
      answerId: 'run-a',
      answerText: 'Synthetic summary.',
      answerStreaming: false,
      answerError: null,
      answerCompletion: 'complete'
    })
    h.context.savedRef.current = '100'
    h.autosave()
    await settle()
    expect(h.recallUpdateRecap).toHaveBeenCalledExactlyOnceWith(
      '/synthetic/meetings/a.md',
      'Synthetic summary.',
      'complete'
    )
    // The same meeting may have been opened from History meanwhile; another open meeting keeps its own notes.
    const update = h.context.setPastMeeting.mock.calls.at(-1)![0] as (open: unknown) => unknown
    const same = { file: 'a.md', recap: '', lines: [] }
    expect(update(same)).toMatchObject({ recap: 'Synthetic summary.', recapStatus: 'complete' })
    const other = { file: 'b.md', recap: 'Notes of b.' }
    expect(update(other)).toBe(other)
  })

  it('Escape on the review page lets the summary run on and leaves it in no other slot', async () => {
    const s = stopHost()
    s.endReview()
    s.finishDrain()
    await settle()
    await s.escape()
    await settle()
    expect(s.ctx.recap.cancel).toHaveBeenCalledExactlyOnceWith('keep')
    expect(s.ctx.recap.clear).toHaveBeenCalled()
  })

  it('a question typed on the review page does not touch the summary', async () => {
    const s = stopHost()
    s.endReview()
    s.finishDrain()
    await settle()
    s.listen.listening = false
    s.submit()
    expect(s.askRun).toHaveBeenCalledTimes(1)
    expect(recapRuns(s.recapRun)).toEqual(['recap'])
    expect(s.ctx.recap.cancel).not.toHaveBeenCalled()
  })

  it('Stop keeps the question that is still being answered, and New chat stops it', () => {
    const s = stopHost()
    s.endReview()
    expect(s.ctx.lastQuestion.pin).toHaveBeenCalledTimes(1)
    s.reset()
    expect(s.ctx.ask.cancel).toHaveBeenCalledTimes(1)
  })
})

describe('"Keep, it was not about the recording"', () => {
  it.each([
    ['with an AI', { providerReady: true, onboardingDone: true }, ['recap'], false],
    ['without one', { onboardingDone: true }, [], true]
  ])('saves and summarises like Stop, %s', async (_name, settings, asked, skipped) => {
    const s = stopHost(settings)
    Object.assign(s.ctx, { useCallback: (fn: unknown) => fn, consentObjectionStopped: true })
    // The heard objection stopped the recording and its drain has ended.
    for (const event of ['start', 'hand-off', 'drained'] as const) {
      s.ctx.meetingSessionRef.current = meetingSessionNext(s.ctx.meetingSessionRef.current, event)
    }
    s.listen.listening = false
    s.ctx.maybeFireRecap = callback('maybeFireRecap', s.ctx)
    evaluate<{ onKeep: () => void }>(appCallArgs('useConsentObjection')[0]!, s.ctx).onKeep()
    await settle()
    await Promise.all(s.h.exitPromises)
    expect(s.h.saveTranscript).toHaveBeenCalledTimes(1)
    expect(recapRuns(s.recapRun)).toEqual(asked)
    expect(s.ctx.setRecapSkipped).toHaveBeenLastCalledWith(skipped)
  })
})

// Start arms a check that reports a Start which produced nothing. A Stop, or a new chat, ends what it was checking.
describe('a Stop ends the check of a Start that is still under way', () => {
  const ways: Array<[string, (s: ReturnType<typeof stopHost>) => void]> = [
    ['the Stop button', (s) => s.endReview()],
    ['the shortcut for a new chat', (s) => s.reset()],
    [
      'a recording objection',
      (s) => {
        s.ctx.latestSettingsRef = ref(null)
        s.ctx.stoppingForObjection = callback('stoppingForObjection', s.ctx)
        const options = appCallArgs('useConsentObjection')[0]!
        const onStopping = /\bonStopping: ([\s\S]+?),\s+onStopped:/.exec(options)![1]!
        evaluate<() => void>(onStopping, s.ctx)()
      }
    ]
  ]
  it.each(ways)('%s: no failure is reported afterwards', async (_way, stop) => {
    vi.useFakeTimers()
    try {
      const s = stopHost()
      const notify = vi.fn()
      s.ctx.startWatchdog = createStartWatchdog({ read: () => ({ listening: false, hasVisibleReason: false }), notify })
      s.listen.listening = false // still starting
      ;(s.ctx.startWatchdog as StartWatchdog).arm()
      stop(s)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(notify).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
