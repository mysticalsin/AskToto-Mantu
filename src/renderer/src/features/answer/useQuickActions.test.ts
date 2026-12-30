import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GUARD_LINE, TRANSCRIPT_SLOT } from '../../lib/ask-context'
import { spotlightRefUnavailableMessage } from '@shared/quick-actions'
import { useQuickActions } from './useQuickActions'

type Ask = {
  answer: { streaming?: boolean; prompt?: string } | null
  run: ReturnType<typeof vi.fn>
  fail: ReturnType<typeof vi.fn>
  clear: ReturnType<typeof vi.fn>
}

function ask(): Ask {
  return { answer: null, run: vi.fn(() => 'run-1'), fail: vi.fn(() => 'fail-1'), clear: vi.fn() }
}

function harness(over: Record<string, unknown> = {}) {
  const askHandle = (over.ask as Ask | undefined) ?? ask()
  const suggest = (over.suggest as Ask | undefined) ?? ask()
  const historyRef = { current: [] as unknown[] }
  const copilotHistoryRef = { current: [] as unknown[] }
  const pendingUserRef = { current: null as { id: string; q: string } | null }
  const props = {
    ask: askHandle,
    suggest,
    listen: { lines: [] as { speaker: string; text: string }[], text: () => '', listening: false },
    settings: {
      providerReady: true,
      visionAvailable: true,
      screenAsk: true
    } as Record<string, unknown>,
    input: '',
    setInput: vi.fn(),
    setView: vi.fn(),
    setCollapsed: vi.fn(),
    setCaptureError: vi.fn(),
    requireProvider: vi.fn(() => true),
    askScreen: vi.fn(async () => 'screen-1'),
    tryAdoptSpeculative: vi.fn(() => false),
    historyRef,
    copilotHistoryRef,
    pendingUserRef,
    ...over
  }
  let api: ReturnType<typeof useQuickActions> | undefined
  function Host() {
    api = useQuickActions(props as unknown as Parameters<typeof useQuickActions>[0])
    return null
  }
  renderToStaticMarkup(createElement(Host))
  return { api: api!, ...props, ask: askHandle, suggest }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { toto: { localPrewarm: vi.fn() } }
  })
})

describe('factCheck, whatNext, and answerNow', () => {
  it('fact-checks typed text, the screen, or reports that there is nothing to check', () => {
    const typed = harness({ input: 'The launch is Friday' })
    typed.api.factCheck()
    expect(typed.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer', kind: 'factcheck' }))
    expect(typed.askScreen).not.toHaveBeenCalled()
    const screen = harness({ settings: { providerReady: true, visionAvailable: true, screenAsk: true } })
    screen.api.factCheck()
    expect(screen.askScreen).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'factcheck', label: 'Claims on your screen' })
    )
    const empty = harness({ settings: { providerReady: true, visionAvailable: false, screenAsk: false } })
    empty.api.factCheck()
    expect(empty.setCaptureError).toHaveBeenLastCalledWith(expect.stringContaining('Screen access is off'))
    expect(empty.ask.fail).not.toHaveBeenCalled()
    expect(empty.ask.run).not.toHaveBeenCalled()
    expect(empty.askScreen).not.toHaveBeenCalled()
  })

  it('routes what-next through the transcript, the screen, or a local error', () => {
    const transcript = harness({ listen: { lines: [], text: () => 'THEM: ship Friday', listening: true } })
    transcript.api.whatNext()
    expect(transcript.setView).toHaveBeenCalledWith('copilot')
    expect(transcript.suggest.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'suggest' }))
    const screen = harness()
    screen.api.whatNext()
    expect(screen.askScreen).toHaveBeenCalled()
    expect(screen.suggest.run).not.toHaveBeenCalled()
    const empty = harness({ settings: { providerReady: true, visionAvailable: false, screenAsk: false } })
    empty.api.whatNext()
    expect(empty.setCaptureError).toHaveBeenLastCalledWith(expect.stringContaining('Screen access is off'))
    expect(empty.ask.fail).not.toHaveBeenCalled()
    expect(empty.askScreen).not.toHaveBeenCalled()
  })

  it('paints a ready speculative card and otherwise runs a suggest', () => {
    const adopted = harness()
    adopted.tryAdoptSpeculative.mockReturnValue(true)
    adopted.api.answerNow()
    expect(adopted.suggest.run).not.toHaveBeenCalled()
    const fresh = harness()
    fresh.api.answerNow()
    expect(fresh.setView).toHaveBeenCalledWith('copilot')
    expect(fresh.suggest.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'suggest' }))
  })

  it('does not start a quick action when its provider gate is closed', () => {
    const closed = harness({ requireProvider: vi.fn(() => false) })
    closed.api.factCheck()
    closed.api.whatNext()
    closed.api.answerNow()
    expect(closed.ask.run).not.toHaveBeenCalled()
    expect(closed.askScreen).not.toHaveBeenCalled()
    expect(closed.suggest.run).not.toHaveBeenCalled()
  })
})

describe('onQuickAction', () => {
  it('names and sends the last finished line of the other side, not the one still being written', () => {
    const lines = [
      { speaker: 'them', text: 'we need 22 shares', t: 1_000, utteranceId: '1:system:1:1' },
      { speaker: 'them', text: '…', t: 2_000, provisional: true }
    ]
    const h = harness({ listen: { lines, text: () => 'THEM: we need 22 shares', listening: true } })
    h.api.factCheck()
    const sent = h.ask.run.mock.calls[0][0]
    expect(sent.label).toBe('Fact-check: "we need 22 shares"')
    expect(sent.context.claim).toEqual({ t: 1_000, utteranceId: '1:system:1:1' })
  })

  it('says screen access is off when Explain or Summarize would have had only the screen', () => {
    for (const kind of ['explain', 'summarize'] as const) {
      const off = harness({ settings: { providerReady: true, visionAvailable: true, screenAsk: false } })
      off.api.onQuickAction(kind)
      expect(off.setCaptureError).toHaveBeenLastCalledWith(expect.stringContaining('Screen access is off'))
      expect(off.askScreen).not.toHaveBeenCalled()
      expect(off.ask.run).not.toHaveBeenCalled()
      expect(off.ask.fail).not.toHaveBeenCalled()
    }
  })

  it('routes every kind', () => {
    const fact = harness({ input: 'A claim' })
    fact.api.onQuickAction('factcheck')
    expect(fact.ask.run).toHaveBeenCalled()
    const next = harness({ listen: { lines: [], text: () => 'THEM: hello', listening: true } })
    next.api.onQuickAction('whatnext')
    expect(next.suggest.run).toHaveBeenCalled()
    const explain = harness({ input: 'this chart' })
    explain.api.onQuickAction('explain')
    expect(explain.ask.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer' }))
    const summarize = harness({
      listen: { lines: [], text: () => 'THEM: budget', listening: false },
      settings: { providerReady: false, localSummaryReady: true, screenAsk: false }
    })
    summarize.api.onQuickAction('summarize')
    expect(summarize.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'summary', prompt: 'Summarize the conversation so far.' })
    )
  })

  it('keeps a local screen summary off the transcript prompt and a cloud one on the transcript wrapper', () => {
    const local = harness({
      settings: { providerReady: false, localVisionReady: true, localSummaryReady: true, screenAsk: true },
      listen: { lines: [], text: () => 'SECRET TRANSCRIPT', listening: true }
    })
    local.api.onQuickAction('summarize')
    const prompt = local.askScreen.mock.calls[0]?.[0] as string
    expect(prompt).not.toContain('SECRET TRANSCRIPT')
    const cloud = harness({
      settings: { providerReady: true, visionAvailable: true, screenAsk: true },
      listen: { lines: [], text: () => 'SECRET TRANSCRIPT', listening: true }
    })
    cloud.api.onQuickAction('summarize')
    expect(cloud.askScreen.mock.calls[0]?.[0]).not.toBe(prompt)
    expect(cloud.ask.run).not.toHaveBeenCalled()
  })

  it('runs fact-check and what-next together without dropping either request', () => {
    const both = harness({
      input: 'The date is Friday',
      listen: { lines: [], text: () => 'THEM: confirm the date', listening: true }
    })
    both.api.factCheck()
    both.api.whatNext()
    expect(both.ask.run).toHaveBeenCalled()
    expect(both.suggest.run).toHaveBeenCalled()
  })
})

describe('spotlightRef', () => {
  it('fails closed when Dust or the pinned agent is not ready', () => {
    const missing = harness()
    missing.api.spotlightRef()
    expect(missing.ask.fail).toHaveBeenCalledWith(spotlightRefUnavailableMessage(), 'Find similar past deals')
    expect(missing.ask.run).not.toHaveBeenCalled()
  })

  it('pins the Dust agent and does not copy a transcript into the prompt', async () => {
    const transcript = 'SECRET TRANSCRIPT WORDS'
    const ready = harness({
      settings: {
        providerReady: true,
        hasKeys: { dust: true },
        dustWorkspaceId: 'workspace',
        providerModelsSpotlightRef: { dust: 'agent-locked' }
      },
      listen: { lines: [], text: () => transcript, listening: true }
    })
    ready.api.spotlightRef()
    await Promise.resolve()
    expect(ready.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'answer',
        agentOverride: 'agent-locked',
        providerOverride: 'dust'
      })
    )
    const prompt = ready.ask.run.mock.calls[0][0].prompt as string
    expect(prompt).toContain(TRANSCRIPT_SLOT)
    expect(prompt).toContain(GUARD_LINE)
    expect(prompt).not.toContain(transcript)
    const typed = harness({
      input: 'Acme renewal',
      settings: {
        hasKeys: { dust: true },
        dustWorkspaceId: 'workspace',
        providerModelsSpotlightRef: { dust: 'agent-locked' }
      },
      listen: { lines: [], text: () => transcript, listening: true }
    })
    typed.api.spotlightRef()
    await Promise.resolve()
    const typedPrompt = typed.ask.run.mock.calls[0][0].prompt as string
    expect(typedPrompt).toContain('Acme renewal')
    expect(typedPrompt).not.toContain(transcript)
    expect(typedPrompt).not.toContain(TRANSCRIPT_SLOT)
    expect(typed.ask.run.mock.calls[0][0].context).toBeUndefined()
  })

  it('adopts a ready speculative card from what-next and does not also start a suggest', () => {
    const adopted = harness({ listen: { lines: [], text: () => 'THEM: ship Friday', listening: true } })
    adopted.tryAdoptSpeculative.mockReturnValue(true)
    adopted.api.whatNext()
    expect(adopted.tryAdoptSpeculative).toHaveBeenCalled()
    expect(adopted.suggest.run).not.toHaveBeenCalled()
    expect(adopted.ask.run).not.toHaveBeenCalled()
    expect(adopted.askScreen).not.toHaveBeenCalled()
  })

  it('runs explain and summarize together without dropping either request', () => {
    const both = harness({
      input: 'this chart',
      listen: { lines: [], text: () => 'THEM: budget', listening: true },
      settings: { providerReady: true, visionAvailable: false, screenAsk: false, localSummaryReady: true }
    })
    both.api.onQuickAction('explain')
    both.api.onQuickAction('summarize')
    expect(both.suggest.run).toHaveBeenCalledWith(expect.objectContaining({ mode: 'answer' }))
    expect(both.ask.run).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'summary', prompt: 'Summarize the conversation so far.' })
    )
  })

  it('sends no transcript slot when the transcript is empty', async () => {
    const empty = harness({
      settings: {
        hasKeys: { dust: true },
        dustWorkspaceId: 'workspace',
        providerModelsSpotlightRef: { dust: 'agent-locked' }
      }
    })
    empty.api.spotlightRef()
    await Promise.resolve()
    const prompt = empty.ask.run.mock.calls[0][0].prompt as string
    expect(prompt).not.toContain(TRANSCRIPT_SLOT)
    expect(empty.ask.run.mock.calls[0][0].context).toBeUndefined()
  })

  it('does not fold a typed question and the transcript slot into the same spotlight prompt', async () => {
    const transcript = 'SECRET TRANSCRIPT WORDS'
    const ready = harness({
      input: 'Acme renewal',
      settings: {
        hasKeys: { dust: true },
        dustWorkspaceId: 'workspace',
        providerModelsSpotlightRef: { dust: 'agent-locked' }
      },
      listen: { lines: [], text: () => transcript, listening: true }
    })
    ready.api.spotlightRef()
    ready.api.spotlightRef()
    await Promise.resolve()
    expect(ready.ask.run).toHaveBeenCalledTimes(2)
    for (const call of ready.ask.run.mock.calls) {
      const sent = call[0].prompt as string
      expect(sent).toContain('Acme renewal')
      expect(sent).not.toContain(TRANSCRIPT_SLOT)
      expect(sent).not.toContain(transcript)
    }
  })
})
