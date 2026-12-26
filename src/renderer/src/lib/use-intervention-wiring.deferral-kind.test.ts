import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import { classifyTurn } from '@shared/turn-triggers'
import type { TranscriptLine } from '@shared/ipc'
import { InterventionGate } from './intervention-gate'
import { ProactiveControls } from './proactive-controls'
import { quietReleaseAsk, resetDeferredAnswerState } from './quiet-release'

/**
 * The kind note is the only record of a trigger that does not enter the answer-card path.
 * Deleting it leaves the default, so a deferred objection is released as a question.
 */

vi.mock('react', () => ({
  useRef: <T>(initial: T) => ({ current: initial }),
  useEffect: () => {},
  useCallback: <T>(fn: T) => fn
}))

const { useQuestionIntervention } = await import('./use-intervention-wiring')

const line = (text: string, t: number): TranscriptLine => ({ speaker: 'them', text, t })
const batch: QuietDeferredBatch = {
  channels: ['proactiveSuggestion', 'autoAnswerCard'],
  startedAtMs: 1,
  releasedAtMs: 2
}
const settings = { autoSuggest: true, providerReady: true } as PublicSettings

function fire(text: string): void {
  const trigger = classifyTurn(text)
  const handler = useQuestionIntervention({
    gate: new InterventionGate({ meetingStartMs: 1_000 }),
    lines: [],
    listening: true,
    settings: { autoSuggest: true, providerReady: true, suggestEverySec: 8, interruptionMode: 'questions' },
    suggest: { answer: null, run: () => 'suggest-run', cancel: () => undefined },
    focusCopilot: () => undefined,
    readySpeculative: () => null,
    showSpeculative: () => undefined
  })
  ;(handler as (row: TranscriptLine, trigger?: ReturnType<typeof classifyTurn>) => void)(line(text, 1), trigger)
}

describe('deferred trigger kind is recorded before the answer-card gate', () => {
  afterEach(() => {
    resetDeferredAnswerState()
    vi.restoreAllMocks()
  })

  it('records an objection that never enters the answer-card path', async () => {
    vi.spyOn(ProactiveControls.prototype, 'reserve')
    fire('This is too expensive for us')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(quietReleaseAsk(batch, { listening: false, settings, suggestAnswer: null })).toBeNull()
  })

  it('a later question replaces that objection and can be released', async () => {
    vi.spyOn(ProactiveControls.prototype, 'reserve')
    fire('This is too expensive for us')
    fire('What is the price for this')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(quietReleaseAsk(batch, { listening: false, settings, suggestAnswer: null })).toMatchObject({
      outputIntent: 'ambient'
    })
  })

  it('a later objection does not replace a question already held for release', async () => {
    vi.spyOn(ProactiveControls.prototype, 'reserve')
    fire('What is the price for this')
    fire('This is too expensive for us')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(quietReleaseAsk(batch, { listening: false, settings, suggestAnswer: null })).toMatchObject({
      outputIntent: 'ambient'
    })
  })
})
