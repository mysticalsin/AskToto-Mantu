import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyTurn, type TurnTrigger } from '@shared/turn-triggers'
import type { TranscriptLine } from '@shared/ipc'
import type { FlowSettings } from './intervention-flow'
import { InterventionGate } from './intervention-gate'
import { ProactiveControls } from './proactive-controls'

/**
 * The questions-only setting (Automatic cards: "When someone asks a question") may spend a budget
 * slot and a model call only for a question trigger. An objection is a different kind and must not
 * take that path. Synthetic phrases only.
 */

vi.mock('react', () => ({
  useRef: <T>(initial: T) => ({ current: initial }),
  useEffect: () => {},
  useCallback: <T>(fn: T) => fn
}))

const { useQuestionIntervention } = await import('./use-intervention-wiring')

const READY: FlowSettings = { autoSuggest: true, providerReady: true, suggestEverySec: 8 }
const FIXTURE_DIR = join(__dirname, '../../../shared/__fixtures__/turn-triggers')
const FIXTURES = ['en', 'fr', 'pt-BR', 'es', 'code-switch'] as const

type ModeCase = 'questions' | 'manual' | 'default'

interface FixtureFile {
  synthetic: boolean
  cases: { id: string; text: string }[]
}

const line = (text: string, t: number): TranscriptLine => ({ speaker: 'them', text, t })

async function drain(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function settingsFor(mode: ModeCase, suggestEverySec = 8): FlowSettings {
  const base: FlowSettings = { autoSuggest: true, providerReady: true, suggestEverySec }
  if (mode === 'default') return base
  return { ...base, interruptionMode: mode }
}

function renderHandler(settings: FlowSettings | null) {
  const run = vi.fn(() => 'suggest-run')
  const handler = useQuestionIntervention({
    gate: new InterventionGate({ meetingStartMs: 1_000 }),
    lines: [],
    listening: true,
    settings,
    suggest: { answer: null, run, cancel: () => undefined },
    focusCopilot: () => undefined,
    readySpeculative: () => null,
    showSpeculative: () => undefined
  })
  const fire = handler as (row: TranscriptLine, trigger?: TurnTrigger | null) => void
  return { run, fire }
}

describe('questions-only answer cards read trigger.kind', () => {
  let reserve: { mock: { calls: unknown[][] } }

  beforeEach(() => {
    reserve = vi.spyOn(ProactiveControls.prototype, 'reserve')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('property: every mode admits only a question, and an objection spends nothing', async () => {
    const modes: ModeCase[] = ['questions', 'manual', 'default']
    const samples = [
      { kind: 'question' as const, text: 'What is the price for this' },
      { kind: 'objection' as const, text: 'This is too expensive for us' }
    ]
    for (const mode of modes) {
      for (const sample of samples) {
        const { run, fire } = renderHandler(settingsFor(mode))
        const before = reserve.mock.calls.length
        const trigger = classifyTurn(sample.text)
        expect(trigger?.kind, sample.text).toBe(sample.kind)
        fire(line(sample.text, 10), trigger)
        await drain()
        const admits = sample.kind === 'question' && mode !== 'manual'
        expect(reserve.mock.calls.length - before, `${mode}:${sample.kind}:budget`).toBe(admits ? 1 : 0)
        expect(run, `${mode}:${sample.kind}:model`).toHaveBeenCalledTimes(admits ? 1 : 0)
      }
    }
  })

  it('property: every synthetic fixture takes the card path only when it is a question', async () => {
    for (const name of FIXTURES) {
      const file = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), 'utf8')) as FixtureFile
      expect(file.synthetic, name).toBe(true)
      for (const c of file.cases) {
        const trigger = classifyTurn(c.text)
        const { run, fire } = renderHandler(settingsFor('questions'))
        const before = reserve.mock.calls.length
        fire(line(c.text, 1), trigger)
        await drain()
        const admits = trigger?.kind === 'question'
        expect(run, c.id).toHaveBeenCalledTimes(admits ? 1 : 0)
        expect(reserve.mock.calls.length - before, c.id).toBe(admits ? 1 : 0)
      }
    }
  })

  it('boundary: a missing trigger is not treated as a question', async () => {
    const { run, fire } = renderHandler(settingsFor('questions'))
    const text = 'What is the price for this'
    fire(line(text, 1), null)
    await drain()
    fire(line(text, 2))
    await drain()
    expect(run).not.toHaveBeenCalled()
    expect(reserve).not.toHaveBeenCalled()
  })

  it('boundary: under three words, a terminal question, and question-beats-objection', async () => {
    const cases: Array<{ text: string; admits: boolean }> = [
      { text: '', admits: false },
      { text: 'what is', admits: false },
      { text: 'Ready?', admits: true },
      { text: 'Isn’t that too expensive?', admits: true },
      { text: 'Why is it too expensive for Acme', admits: true },
      { text: 'It is too expensive. We will think about it.', admits: false },
      { text: 'It is too expensive. What can you do about it', admits: true }
    ]
    for (const c of cases) {
      const { run, fire } = renderHandler(settingsFor('questions'))
      const trigger = classifyTurn(c.text)
      fire(line(c.text, 3), trigger)
      await drain()
      expect(run, c.text).toHaveBeenCalledTimes(c.admits ? 1 : 0)
    }
  })

  it('boundary: each English objection cue is skipped, including when the clock has no cooldown', async () => {
    const cues = [
      'This is too expensive for us',
      'That is not in our budget',
      'We already use Globex',
      'We don’t need another tool',
      'I’m not sure about this',
      'It is not a priority',
      'The problem is the rollout'
    ]
    for (const text of cues) {
      expect(classifyTurn(text)?.kind, text).toBe('objection')
      const { run, fire } = renderHandler(settingsFor('questions', 0))
      const before = reserve.mock.calls.length
      fire(line(text, 4), classifyTurn(text))
      await drain()
      expect(run, text).not.toHaveBeenCalled()
      expect(reserve.mock.calls.length - before, text).toBe(0)
    }
  })

  it('boundary: an objection does not consume one of the six question slots', async () => {
    const { run, fire } = renderHandler(settingsFor('questions', 0))
    // Distinct wording so the novelty ring does not hold a real question before the objection.
    const questions = [
      'What is the price for Acme',
      'How do retries work overnight',
      'Where should Riley store the roadmap',
      'Can you explain the architecture',
      'Who owns the rollout decision'
    ]
    for (let i = 0; i < questions.length; i++) {
      const text = questions[i]
      expect(classifyTurn(text)?.kind, text).toBe('question')
      fire(line(text, 100 + i), classifyTurn(text))
      await drain()
    }
    expect(run).toHaveBeenCalledTimes(5)
    const objection = 'This is too expensive for us'
    fire(line(objection, 200), classifyTurn(objection))
    await drain()
    expect(run).toHaveBeenCalledTimes(5)
    const sixth = 'Why did the invoice change last month'
    expect(classifyTurn(sixth)?.kind).toBe('question')
    fire(line(sixth, 300), classifyTurn(sixth))
    await drain()
    expect(run).toHaveBeenCalledTimes(6)
  })

  it('boundary: settings that have not loaded do not start a card for either kind', async () => {
    for (const text of ['What is the price for this', 'This is too expensive for us']) {
      const { run, fire } = renderHandler(null)
      fire(line(text, 5), classifyTurn(text))
      await drain()
      expect(run, text).not.toHaveBeenCalled()
      expect(reserve, text).not.toHaveBeenCalled()
    }
  })

  it('boundary: an ambient question never overwrites an active manually typed answer', async () => {
    const run = vi.fn(() => 'suggest-run')
    const handler = useQuestionIntervention({
      gate: new InterventionGate({ meetingStartMs: 1_000 }),
      lines: [],
      listening: true,
      settings: settingsFor('questions', 0),
      suggest: { answer: { streaming: false }, run, cancel: () => undefined },
      focusCopilot: () => undefined,
      readySpeculative: () => null,
      showSpeculative: () => undefined,
      hasManualAnswer: () => true
    })
    const text = 'What is the price for this'
    handler(line(text, 10), classifyTurn(text))
    await drain()
    expect(run).not.toHaveBeenCalled()
    expect(reserve).not.toHaveBeenCalled()
  })
})
