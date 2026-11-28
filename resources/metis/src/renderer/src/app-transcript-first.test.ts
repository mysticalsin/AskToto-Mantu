import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine, WriteupSpanPayload } from '@shared/ipc'
import { WriteupSpans } from './lib/writeup-spans'
import * as meetingSession from './lib/meeting-session'
import { coldCallSummarySelected, reviewModeFor } from './lib/mode-summary-gate'
import { classifiedLiveMode, savedRecapMode } from './lib/modes-used'
import { ModeRecapView, type ModeRecapSectionView } from './components/ModeRecap'

// M2-0430: executes App's actual maybeFireRecap (the callback that runs once the post-Stop drain completes)
// without booting App, the same way app-recap-lifecycle.test.ts runs its boundary callbacks. The host only
// supplies refs, settings and the two IPC-facing effects: the live transcript save and the recap request.
const appPath = join(__dirname, 'App.tsx')
const app = ts.createSourceFile(appPath, readFileSync(appPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

function valueSource(name: string): string {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(app) === name) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(app)
  if (found.length !== 1) throw new Error(`Expected one ${name}, found ${found.length}`)
  const init = (found[0] as ts.VariableDeclaration).initializer
  if (!init) throw new Error(`${name} has no initializer`)
  return init.getText(app)
}

function callbackSource(name: string): string {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(app) === name) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(app)
  if (found.length !== 1) throw new Error(`Expected one ${name}, found ${found.length}`)
  const init = (found[0] as ts.VariableDeclaration).initializer!
  if (!ts.isCallExpression(init) || init.expression.getText(app) !== 'useCallback')
    throw new Error(`${name} is not a useCallback`)
  return init.arguments[0]!.getText(app)
}

function reviewModeExpression(): string {
  const found: ts.JsxAttribute[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText(app) === 'mode' &&
      ts.isJsxAttributes(node.parent) &&
      (ts.isJsxSelfClosingElement(node.parent.parent) || ts.isJsxOpeningElement(node.parent.parent)) &&
      node.parent.parent.tagName.getText(app) === 'Review'
    ) {
      found.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(app)
  if (found.length !== 1) throw new Error(`Expected one Review mode, found ${found.length}`)
  const init = found[0]!.initializer
  if (!init || !ts.isJsxExpression(init) || !init.expression) throw new Error('Review mode is not an expression')
  return init.expression.getText(app)
}

function summaryHeading(mode: string): string {
  const sections: ModeRecapSectionView[] = [{ heading: 'Notes', body: 'Synthetic note.' }]
  const html = renderToStaticMarkup(createElement(ModeRecapView, { mode, sections }))
  const heading = html.match(/tracking-wide[^>]*>([^<]+)</)
  if (!heading) throw new Error('summary heading missing')
  return heading[1]!
}

function evaluate<T>(expression: string, context: vm.Context): T {
  const code = ts.transpileModule(`globalThis.result = (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  }).outputText
  vm.runInContext(code, context, { timeout: 1_000 })
  return context.result as T
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}

const ref = <T>(current: T) => ({ current })
const lines: TranscriptLine[] = [{ speaker: 'them', text: 'Synthetic closing remark.', t: 1 }]

function host(settings: Record<string, unknown>, transcript: TranscriptLine[] = lines) {
  const events: string[] = []
  const save = deferred<string | null>()
  const spans: WriteupSpanPayload[] = []
  let clock = 1_000
  const writeupSpans = new WriteupSpans(
    (p) => spans.push(p),
    () => clock
  )
  writeupSpans.stop() // endReview's Stop click
  const context = vm.createContext({
    Promise,
    String,
    TITLE_BUDGET: 50,
    ...meetingSession,
    meetingSessionRef: ref(meetingSession.meetingSessionNext(meetingSession.IDLE_SESSION, 'stop')), // Stop armed the recap
    listen: { listening: false, text: () => 'THEM: Synthetic closing remark.', lines: transcript },
    meetingStartRef: ref(100),
    liveRecapTargetRef: ref(null),
    writeupSpansRef: ref(writeupSpans),
    saveLiveMeetingNowRef: ref(
      vi.fn((saved: TranscriptLine[], started: number, recap: string) => {
        events.push(`save:${started}:${saved.length}:${JSON.stringify(recap)}`)
        return save.promise
      })
    ),
    ask: {
      run: vi.fn((req: { mode: string }) => {
        events.push(`recap:${req.mode}`)
        return 'run-1'
      }),
      clear: vi.fn(() => events.push('clear'))
    },
    settings,
    mode: 'meeting',
    meetingRunMode: () => String(settings.meetingMode ?? 'meeting'),
    coldCallSummarySelected,
    classifiedLiveMode,
    reviewModeFor,
    savedRecapMode,
    isDustReady: () => false,
    setRecapSkipped: vi.fn(),
    setRecapSaveError: vi.fn(),
    generateColdCallCoaching: vi.fn(),
    // The callback closes over this boolean; the harness has to supply it.
    cloudCoachOn: settings.cloudCoachOn === true
  })
  context.defaultMeetingTitle = evaluate<(lines: TranscriptLine[], mode: string) => string>(
    valueSource('defaultMeetingTitle'),
    context
  )
  context.liveTitle = () => context.defaultMeetingTitle(context.listen.lines, context.meetingRunMode())
  const maybeFireRecap = evaluate<() => void>(callbackSource('maybeFireRecap'), context)
  return {
    context,
    events,
    save,
    spans,
    maybeFireRecap,
    tick: (ms: number) => {
      clock += ms
    }
  }
}

describe('M2-0430: the transcript is saved when the drain completes, never gated on the recap', () => {
  it('saves the transcript (empty recap) BEFORE requesting the recap, and does not wait for that save', async () => {
    const h = host({ localSummaryReady: true, providerReady: false })
    h.maybeFireRecap()
    // Ordering: transcript save first, then the recap request, in the same drain-complete turn.
    expect(h.events).toEqual(['save:100:1:""', 'recap:summary'])
    // The recap stream owns this meeting and will update the saved file when it ends.
    expect(h.context.liveRecapTargetRef.current).toMatchObject({ ownerId: '100', runId: 'run-1', file: null })
    // The save is still in flight: the recap was not gated on it either.
    expect(h.spans).toEqual([])
    h.tick(1_200)
    h.save.resolve('meetings/synthetic.md')
    await h.save.promise
    await Promise.resolve()
    expect(h.spans).toEqual([{ span: 'stop_to_transcript_saved', ms: 1_200 }])
  })

  it('the keyless path still saves once, with no recap request', async () => {
    const h = host({ localSummaryReady: false, providerReady: false, localFallbackReady: false })
    h.maybeFireRecap()
    expect(h.events).toEqual(['clear', 'save:100:1:""'])
  })

  it('does nothing until the drain has completed', () => {
    const h = host({ localSummaryReady: true })
    h.context.listen.listening = true
    h.maybeFireRecap()
    expect(h.events).toEqual([])
  })

  it('starts cold-call coaching only for a cold-call meeting, and tags the summary with that meeting mode', () => {
    const ready = { localSummaryReady: true, providerReady: false }
    const meeting = host({ ...ready, cloudCoachOn: true, meetingMode: 'meeting' })
    meeting.maybeFireRecap()
    expect(meeting.context.generateColdCallCoaching).not.toHaveBeenCalled()
    expect(meeting.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ mode: 'summary', recapMode: 'meeting' })

    const guessed = host({ ...ready, cloudCoachOn: true, meetingMode: 'cold call' })
    guessed.maybeFireRecap()
    expect(guessed.context.generateColdCallCoaching).not.toHaveBeenCalled()
    expect(guessed.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'general' })

    const off = host({ ...ready, cloudCoachOn: false, meetingMode: 'cold-call' })
    off.maybeFireRecap()
    expect(off.context.generateColdCallCoaching).not.toHaveBeenCalled()
    expect(off.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'cold-call' })

    const on = host({ ...ready, cloudCoachOn: true, meetingMode: 'cold-call' })
    on.maybeFireRecap()
    expect(on.context.generateColdCallCoaching).toHaveBeenCalledTimes(1)
    expect(on.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'cold-call' })
  })

  it('uses the title mode for a generic meeting and keeps an explicit sales mode', () => {
    const ready = { localSummaryReady: true, providerReady: false }
    const said: TranscriptLine[] = [{ speaker: 'them', text: 'Candidate interview', t: 1 }]
    const generic = host({ ...ready, meetingMode: 'general' }, said)
    generic.maybeFireRecap()
    expect(generic.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'interview' })
    generic.context.pm = null
    const interview = evaluate<string>(reviewModeExpression(), generic.context)
    expect(interview).toBe('interview')
    expect(summaryHeading(interview)).toBe('Interview summary')
    generic.context.pm = { mode: 'general' }
    expect(evaluate<string>(reviewModeExpression(), generic.context)).toBe('general')
    const sales = host({ ...ready, meetingMode: 'sales' }, said)
    sales.maybeFireRecap()
    expect(sales.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'sales' })
    expect(sales.context.generateColdCallCoaching).not.toHaveBeenCalled()
    sales.context.pm = null
    const salesMode = evaluate<string>(reviewModeExpression(), sales.context)
    expect(salesMode).toBe('sales')
    expect(summaryHeading(salesMode)).toBe('Sales summary')
  })

  it('coaches a general meeting whose title is a cold call', () => {
    const ready = { localSummaryReady: true, providerReady: false, cloudCoachOn: true }
    const said: TranscriptLine[] = [{ speaker: 'them', text: 'Cold call with Ada', t: 1 }]
    const generic = host(ready, said)
    generic.maybeFireRecap()
    expect(generic.context.generateColdCallCoaching).toHaveBeenCalledTimes(1)
    expect(generic.context.ask.run.mock.calls[0]?.[0]).toMatchObject({ recapMode: 'cold-call' })
    generic.context.pm = null
    const mode = evaluate<string>(reviewModeExpression(), generic.context)
    expect(mode).toBe('cold-call')
    expect(summaryHeading(mode)).toBe('Cold call summary')
  })

  it('the coaching callback itself never asks the model for another mode, an empty transcript, or a path', () => {
    const coaching = { run: vi.fn() }
    const touched: string[] = []
    const context = vm.createContext({
      listen: {
        text: () => {
          touched.push('text')
          return 'THEM: Synthetic closing remark.'
        }
      },
      meetingRunMode: () => 'sales',
      liveTitle: () => '',
      classifiedLiveMode,
      coldCallSummarySelected,
      isDustReady: () => {
        touched.push('dust')
        return false
      },
      settings: null,
      coaching,
      coldCallCoachingAsk: () => {
        touched.push('prompt')
        return { mode: 'answer', prompt: 'synthetic' }
      }
    })
    const run = evaluate<() => unknown>(callbackSource('generateColdCallCoaching'), context)
    expect(run()).toBeUndefined()
    expect(coaching.run).not.toHaveBeenCalled()
    expect(touched).toEqual([])

    for (const mode of ['interview', 'cold call', 'C:\\meetings\\cold-call', 'sales/discovery']) {
      context.meetingRunMode = () => mode
      expect(run(), mode).toBeUndefined()
    }
    expect(coaching.run).not.toHaveBeenCalled()
    expect(touched).toEqual([])

    context.meetingRunMode = () => 'cold-call'
    context.listen = { text: () => '  \n  ' }
    expect(run()).toBeUndefined()
    expect(coaching.run).not.toHaveBeenCalled()
    expect(touched).toEqual([])

    context.listen = {
      text: () => {
        touched.push('text')
        return 'THEM: Synthetic closing remark.'
      }
    }
    run()
    expect(touched).toEqual(['text', 'dust', 'prompt'])
    expect(coaching.run).toHaveBeenCalledTimes(1)
  })

  it('coaches from a cold-call title inside the callback and skips the transcript for any other title', () => {
    const coaching = { run: vi.fn() }
    const touched: string[] = []
    const context = vm.createContext({
      listen: {
        text: () => {
          touched.push('text')
          return 'THEM: Cold call with Ada'
        }
      },
      meetingRunMode: () => 'general',
      liveTitle: () => 'Candidate interview',
      classifiedLiveMode,
      coldCallSummarySelected,
      isDustReady: () => {
        touched.push('dust')
        return false
      },
      settings: null,
      coaching,
      coldCallCoachingAsk: () => {
        touched.push('prompt')
        return { mode: 'answer', prompt: 'synthetic' }
      }
    })
    const run = evaluate<() => unknown>(callbackSource('generateColdCallCoaching'), context)
    expect(run()).toBeUndefined()
    expect(coaching.run).not.toHaveBeenCalled()
    expect(touched).toEqual([])

    context.liveTitle = () => 'Cold call with Ada'
    run()
    expect(coaching.run).toHaveBeenCalledTimes(1)
    expect(touched).toEqual(['text', 'dust', 'prompt'])
  })
})

describe('M2-0430: write-up spans are content-free and reported once per Stop', () => {
  it('reports nothing before a Stop, each span once after it, and nothing after reset', () => {
    const reports: WriteupSpanPayload[] = []
    let now = 0
    const spans = new WriteupSpans(
      (p) => reports.push(p),
      () => now
    )
    spans.mark('stop_to_first_recap_token')
    expect(reports).toEqual([])
    now = 10
    spans.stop()
    now = 2_010
    spans.mark('stop_to_first_recap_token')
    spans.mark('stop_to_first_recap_token')
    now = 9_010
    spans.mark('stop_to_recap_done')
    expect(reports).toEqual([
      { span: 'stop_to_first_recap_token', ms: 2_000 },
      { span: 'stop_to_recap_done', ms: 9_000 }
    ])
    expect(reports.every((r) => Object.keys(r).sort().join() === 'ms,span')).toBe(true)
    spans.reset()
    spans.mark('stop_to_transcript_saved')
    expect(reports).toHaveLength(2)
  })
})
