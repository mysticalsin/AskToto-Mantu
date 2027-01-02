import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { nextQuestion } from '@shared/live-coach/next-question'
import { BEHIND_MSG } from '../listen-admitted-queue'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import {
  URGENT_GAP_FLOOR_MS,
  coachEnabled,
  hasUrgentSignal,
  useLiveCoach,
  type LiveCoachApi,
  type LiveCoachInput
} from './use-live-coach'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SETTINGS = { liveCoach: true, liveCoachIntensity: 'standard' } as const
const SECOND = 1000

let latest: LiveCoachApi
const Harness = (input: LiveCoachInput): null => {
  latest = useLiveCoach(input)
  return null
}

let coachCue: 'allow' | 'defer'
let getQuietPolicy: ReturnType<typeof vi.fn>
let quietOutputOffer: ReturnType<typeof vi.fn>
let mounted: Mounted<LiveCoachInput> | null
let consentGet: ReturnType<typeof vi.fn>
let consentSet: ReturnType<typeof vi.fn>
/** Main's answer on whether any AI could run the model check. No unless a test says otherwise. */
let modelReady: ReturnType<typeof vi.fn>

const you = (text: string, ago: number): TranscriptLine => ({ speaker: 'you', text, t: Date.now() - ago })
/** About 100 seconds of one person talking, the newest line 2 seconds old. */
const monologue = (): TranscriptLine[] => [
  you('So here is the first part', 100 * SECOND),
  you('and then the second part', 70 * SECOND),
  you('and then the third part', 40 * SECOND),
  you('and finally the fourth part', 2 * SECOND)
]

function input(over: Partial<LiveCoachInput> = {}): LiveCoachInput {
  return {
    lines: [],
    listening: true,
    capturing: true,
    paused: false,
    error: null,
    meetingStartMs: Date.now() - 10 * 60 * SECOND,
    plannedEndMs: null,
    settings: SETTINGS,
    orgCoachingOff: false,
    ...over
  }
}
async function start(over: Partial<LiveCoachInput> = {}): Promise<Mounted<LiveCoachInput>> {
  mounted = mountComponent(Harness, input(over))
  await mounted.settle()
  return mounted
}
/** Lets the clock run for `ms`, one tick at a time, then lets the hook render. */
async function run(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await mounted?.settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-11-18T15:00:00Z'))
  coachCue = 'allow'
  getQuietPolicy = vi.fn(async () => ({ coachCue }))
  quietOutputOffer = vi.fn(async () => ({}))
  mounted = null
  // Every meeting is already accepted unless a test says otherwise.
  consentGet = vi.fn(async () => 'accepted')
  consentSet = vi.fn(async (_key: string, state: string) => state)
  modelReady = vi.fn(async () => false)
  vi.stubGlobal('window', {
    toto: { getQuietPolicy, quietOutputOffer, liveCoach: { consentGet, consentSet, modelReady } },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('coachEnabled', () => {
  it('is off when there are no settings yet', () => {
    expect(coachEnabled(null, false)).toBe(false)
  })

  it('is off when the organisation turned coaching off', () => {
    expect(coachEnabled({ liveCoach: true }, true)).toBe(false)
  })

  it('is off when the person turned it off', () => {
    expect(coachEnabled({ liveCoach: false }, false)).toBe(false)
  })

  it('is on when the setting is on and the organisation allows it', () => {
    expect(coachEnabled({ liveCoach: true }, false)).toBe(true)
  })
})

describe('hasUrgentSignal', () => {
  const line = (speaker: 'you' | 'them', text: string, provisional = false): TranscriptLine => ({
    speaker,
    text,
    t: Date.now(),
    ...(provisional ? { provisional: true } : {})
  })

  it('detects direct questions in English and French from them', () => {
    expect(hasUrgentSignal([line('them', 'Can you walk me through onboarding')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'Est-ce que cela fonctionne sur Mac')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'Does it integrate with Salesforce?')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'Combien de temps pour déployer')], 0)).toBe(true)
  })

  it('detects commercial and risk triggers from them', () => {
    expect(hasUrgentSignal([line('them', 'That feels quite expensive for Q1')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'Our legal team has a security concern')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'Le délai et le tarif nous inquiètent')], 0)).toBe(true)
    expect(hasUrgentSignal([line('them', 'We are also talking to a competitor')], 0)).toBe(true)
  })

  it('ignores you lines, provisional lines, already-sent lines, and neutral statements', () => {
    expect(hasUrgentSignal([line('you', 'What is your budget?')], 0)).toBe(false)
    expect(hasUrgentSignal([line('them', 'What is your pricing?', true)], 0)).toBe(false)
    expect(hasUrgentSignal([line('them', 'What is your pricing?'), line('them', 'Sounds fine')], 1)).toBe(false)
    expect(hasUrgentSignal([line('them', 'We meet every Tuesday morning')], 0)).toBe(false)
  })
})

describe('useLiveCoach pre-call brief switch', () => {
  it('says the brief may show only when the person and the organisation both allow the coach', async () => {
    const on = await start({ listening: false })
    expect(latest.enabled).toBe(true)
    on.unmount()
    await start({ listening: false, orgCoachingOff: true })
    expect(latest.enabled).toBe(false)
    mounted?.unmount()
    await start({ listening: false, settings: { liveCoach: false, liveCoachIntensity: 'standard' } })
    expect(latest.enabled).toBe(false)
    mounted?.unmount()
    await start({ listening: false, settings: null })
    expect(latest.enabled).toBe(false)
  })
})

describe('useLiveCoach', () => {
  it('shows a pace cue after a 100 second monologue', async () => {
    const m = await start()
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('on')
    expect(latest.state.arbiter.visible?.type).toBe('pace')
  })

  it('takes the cue away after 20 seconds', async () => {
    const m = await start()
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible).not.toBeNull()
    await run(20 * SECOND)
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.arbiter.feedback.timedOut).toBe(1)
  })

  it('clears the cue on done() and counts it', async () => {
    const m = await start()
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    latest.done()
    await m.settle()
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.arbiter.feedback.done).toBe(1)
  })

  it('counts notUseful()', async () => {
    const m = await start()
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    latest.notUseful()
    await m.settle()
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.arbiter.feedback.notUseful).toBe(1)
  })

  it('starts clean each time listening starts', async () => {
    const commitment = [you('I will send the deck tomorrow', 3 * SECOND)]
    const m = await start({ lines: commitment })
    await run(2 * SECOND)
    expect(latest.state.captures).toHaveLength(1)
    m.update({ listening: false })
    await m.settle()
    m.update({ listening: true })
    await m.settle()
    expect(latest.state.captures).toHaveLength(0)
  })

  it('resets the coach state as soon as listening stops', async () => {
    const m = await start({ lines: [you('I will send the deck to the team', 3 * SECOND), ...monologue()] })
    await run(2 * SECOND)
    expect(latest.state.captures).toHaveLength(1)
    expect(latest.state.arbiter.visible).not.toBeNull()
    m.update({ listening: false })
    await m.settle()
    expect(latest.state.captures).toHaveLength(0)
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.youShare).toBeNull()
  })

  it('holds cues while quiet, says so, and offers the held cue to Quiet mode once', async () => {
    coachCue = 'defer'
    const m = await start()
    m.update({ lines: monologue() })
    await run(5 * SECOND)
    expect(latest.state.status).toBe('paused-quiet')
    expect(latest.state.arbiter.visible).toBeNull()
    expect(quietOutputOffer).toHaveBeenCalledTimes(1)
    expect(quietOutputOffer).toHaveBeenCalledWith('coachCue')
  })

  it('shows the held cue once quiet ends', async () => {
    coachCue = 'defer'
    const m = await start()
    m.update({ lines: monologue() })
    await run(3 * SECOND)
    expect(latest.state.arbiter.visible).toBeNull()
    coachCue = 'allow'
    await run(2 * SECOND)
    expect(latest.state.status).toBe('on')
    expect(latest.state.arbiter.visible?.type).toBe('pace')
  })

  it('pauses on request: paused-user, no visible cue, and Resume brings it back', async () => {
    const m = await start()
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible).not.toBeNull()
    latest.togglePause()
    await m.settle()
    expect(latest.userPaused).toBe(true)
    expect(latest.state.status).toBe('paused-user')
    expect(latest.state.arbiter.visible).toBeNull()
    latest.togglePause()
    await m.settle()
    expect(latest.userPaused).toBe(false)
    expect(latest.state.status).toBe('on')
  })

  it('stays on, with its cue, while Listen only says it is running behind', async () => {
    const m = await start({ error: BEHIND_MSG })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('on')
    expect(latest.state.arbiter.visible).not.toBeNull()
  })

  it('offers a ready-made question in a sales meeting and none in any other', async () => {
    // With an AI ready nothing else changes on screen at the first tick.
    modelReady.mockResolvedValue(true)
    const asked = async (mode: 'general' | 'sales'): Promise<string | null> => {
      consentGet.mockResolvedValue('unset')
      const m = await start({ settings: { ...SETTINGS, mode } })
      latest.answerConsent(true)
      await m.settle()
      await run(3 * SECOND)
      expect(latest.state.status).toBe('on')
      const question = nextQuestion(latest.state)
      m.unmount()
      return question
    }
    expect(await asked('general')).toBeNull()
    expect(await asked('sales')).not.toBeNull()
  })

  it('follows the language spoken once it changes', async () => {
    const m = await start()
    await run(2 * SECOND)
    m.update({
      lines: [you('nous avons besoin de cela pour notre équipe et nous voulons le faire avec vous', 2 * SECOND)]
    })
    await run(2 * SECOND)
    expect(latest.state.lang).toBe('fr')
  })

  it('reports a paused transcript when capture never starts', async () => {
    await start({ capturing: false })
    await run(12 * SECOND)
    expect(latest.state.status).toBe('paused-transcript')
  })

  it('reports a paused transcript when the recognizer is neither ready nor loading, and recovers', async () => {
    const m = await start({ recognizerLive: false })
    await run(10 * SECOND)
    expect(latest.state.status).toBe('on')
    await run(8 * SECOND)
    expect(latest.state.status).toBe('paused-transcript')
    m.update({ recognizerLive: true })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('on')
  })

  it('stays on while the recognizer is live or its state is unknown', async () => {
    await start({ recognizerLive: true })
    await run(20 * SECOND)
    expect(latest.state.status).toBe('on')
    mounted?.unmount()
    await start()
    await run(20 * SECOND)
    expect(latest.state.status).toBe('on')
  })

  it('is off when the setting is off', async () => {
    await start({ settings: { liveCoach: false, liveCoachIntensity: 'standard' } })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('off')
  })

  it('does not read the quiet policy when not listening', async () => {
    await start({ listening: false })
    await run(5 * SECOND)
    expect(getQuietPolicy).not.toHaveBeenCalled()
  })

  it('stops its clock on unmount', async () => {
    await start()
    await run(2 * SECOND)
    mounted?.unmount()
    getQuietPolicy.mockClear()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(getQuietPolicy).not.toHaveBeenCalled()
  })

  it('reads the quiet policy at most once per second', async () => {
    await start()
    getQuietPolicy.mockClear()
    await run(10 * SECOND)
    expect(getQuietPolicy.mock.calls.length).toBeLessThanOrEqual(10)
  })
})

describe('useLiveCoach model check', () => {
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true, mode: 'sales' } as const
  const them = (text: string, ago: number): TranscriptLine => ({ speaker: 'them', text, t: Date.now() - ago })
  const SAID = 'the weekly reporting eats two days of my team, a real risk'
  const OK_PAIN = {
    kind: 'ok',
    output: {
      checklist: [{ item: 'pain', quote: 'weekly reporting eats two days' }],
      captures: [{ kind: 'pain', text: 'Reporting takes two days', quote: 'weekly reporting eats two days', by: null }]
    }
  }
  const OK_EMPTY = { kind: 'ok', output: { checklist: [], captures: [] } }
  let analyze: ReturnType<typeof vi.fn>

  beforeEach(() => {
    analyze = vi.fn(async () => OK_PAIN)
    modelReady.mockResolvedValue(true)
    vi.stubGlobal('window', {
      toto: { getQuietPolicy, quietOutputOffer, liveCoach: { analyze, consentGet, consentSet, modelReady } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })
  })

  /** One new line a second for `seconds`, the way a live transcript grows. */
  async function talk(
    m: Mounted<LiveCoachInput>,
    lines: TranscriptLine[],
    seconds: number,
    say = 'and another thing number'
  ): Promise<void> {
    for (let i = 0; i < seconds; i++) {
      lines.push(them(`${say} ${lines.length}`, 0))
      m.update({ lines: [...lines] })
      await run(SECOND)
    }
  }

  it('sends the new lines, then ticks a verified item and lists a verified capture', async () => {
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    const request = analyze.mock.calls[0][0]
    expect(request.lines).toEqual([{ speaker: 'them', text: SAID, t: expect.any(Number) }])
    expect(request.open).toContain('pain')
    expect(request.meetingStartedAt).toBeGreaterThan(0)
    expect(latest.state.checklist.pain).toBe('done')
    expect(latest.state.checklist.tools).toBe('open')
    expect(latest.state.captures.filter((c) => c.source === 'model')).toHaveLength(1)
    expect(latest.state.modelAvailable).toBe(true)
  })

  it('drops an item whose quote is in no sent line', async () => {
    analyze.mockResolvedValue({
      kind: 'ok',
      output: { checklist: [{ item: 'pain', quote: 'nothing like this was ever said' }], captures: [] }
    })
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.state.checklist.pain).toBe('open')
    expect(latest.state.modelAvailable).toBe(true)
  })

  it('does not ask without new lines, and asks once for the same lines', async () => {
    await start({ settings: READY })
    await run(40 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
    mounted?.update({ lines: [them(SAID, SECOND)] })
    await run(40 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
  })

  it('never has two checks in flight', async () => {
    analyze.mockReturnValue(new Promise(() => {}))
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    await talk(m, lines, 60)
    expect(analyze).toHaveBeenCalledTimes(1)
  })

  it('uses bounded exponential backoff (15s -> 30s -> 60s cap) on failures and resets on ok', async () => {
    analyze.mockResolvedValue({ kind: 'failed' })
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    const ask = (seconds: number): Promise<void> => talk(m, lines, seconds, 'is there a risk with item')
    // Failures at t=0 and t=4 pause checks for 15 s
    await ask(10)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(latest.state.modelAttempted).toBe(true)
    expect(latest.state.modelAvailable).toBe(false)
    expect(latest.state.checklist.tools).toBe('unknown')
    await ask(8)
    expect(analyze).toHaveBeenCalledTimes(2)
    // Two more (t=19, t=23) pause for 30 s, the next two (t=53, t=57) for the 60 s cap
    await ask(10)
    expect(analyze).toHaveBeenCalledTimes(4)
    await ask(20)
    expect(analyze).toHaveBeenCalledTimes(4)
    await ask(16)
    expect(analyze).toHaveBeenCalledTimes(6)
    await ask(46)
    expect(analyze).toHaveBeenCalledTimes(6)
    // #7 at t=117 succeeds and resets the backoff level
    analyze.mockResolvedValueOnce(OK_EMPTY).mockResolvedValue({ kind: 'failed' })
    await ask(10)
    expect(analyze).toHaveBeenCalledTimes(7)
    expect(latest.state.modelAvailable).toBe(true)
    // Two more failures (t=121, t=125) pause for 15 s, NOT 60 s
    await ask(9)
    expect(analyze).toHaveBeenCalledTimes(9)
    await ask(8)
    expect(analyze).toHaveBeenCalledTimes(9)
    await ask(10)
    expect(analyze.mock.calls.length).toBeGreaterThanOrEqual(10)
  })

  it('stops asking for 60 seconds when the model is unavailable, and the model rows go back to a dash', async () => {
    analyze.mockResolvedValue({ kind: 'unavailable' })
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    await talk(m, lines, 55)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.state.checklist.tools).toBe('unknown')
    expect(latest.state.modelAttempted).toBe(true)
    await talk(m, lines, 10)
    expect(analyze).toHaveBeenCalledTimes(2)
  })

  it('fast-triggers within 5 seconds on standard and calm pace when them asks a question or raises an objection', async () => {
    analyze.mockResolvedValue(OK_EMPTY)
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: { ...READY, liveCoachIntensity: 'calm' }, lines })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    // Neutral line at +4s does NOT trigger at +5s (calm waits 15s)
    lines.push(them('we usually review the notes on Mondays', 0))
    m.update({ lines: [...lines] })
    await run(6 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    // Urgent pricing question from them triggers immediately once 5s floor is met
    lines.push(them('What is your pricing for the enterprise tier?', 0))
    m.update({ lines: [...lines] })
    await run(SECOND)
    expect(analyze).toHaveBeenCalledTimes(2)
  })

  it('exposes immediate reflex and triggers urgent check at URGENT_GAP_FLOOR_MS (4000ms) without waiting for 1s tick', async () => {
    expect(URGENT_GAP_FLOOR_MS).toBe(4_000)
    let resolveSecond: (value: unknown) => void = () => {}
    analyze
      .mockResolvedValueOnce(OK_EMPTY)
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)))
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({
      settings: { ...READY, liveCoachIntensity: 'calm' },
      lines,
      meetingStartMs: Date.now()
    })
    await run(SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.reflex).toBeNull()

    // Past URGENT_GAP_FLOOR_MS, well inside the 60 s backstop
    await run(3_500)
    expect(analyze).toHaveBeenCalledTimes(1)

    const urgentLine = them('Your proposal is 25% above our Q3 budget.', 0)
    lines.push(urgentLine)
    m.update({ lines: [...lines] })
    await m.settle()

    // Reflex surfaces synchronously and urgent analyze fires immediately without waiting for the next 1s tick.
    expect(latest.reflex?.kind).toBe('pricing')
    expect(latest.reflex?.label).toBe('Pricing pushback detected, framing counter')
    expect(analyze).toHaveBeenCalledTimes(2)

    // Reflex clears as soon as the model returns a visible cue.
    resolveSecond({
      kind: 'ok',
      output: {
        checklist: [],
        captures: [],
        insights: [
          {
            kind: 'objection',
            say: 'Which Q3 deliverable carries the highest cost if it slips?',
            why: 'Anchors value before adjusting price.',
            evidenceQuote: 'proposal is 25% above our Q3 budget',
            confidence: 0.92
          }
        ]
      }
    })
    await m.settle()
    expect(latest.state.arbiter.visible?.type).toBe('objection')
    expect(latest.reflex).toBeNull()
  })

  it('clears the heard label when the reply lands or on pause, and respects the 4 s floor', async () => {
    analyze.mockResolvedValue(OK_EMPTY)
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines, meetingStartMs: Date.now() })
    await run(SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)

    // Only 500ms since lastAtMs: reflex shows, but urgent check waits for URGENT_GAP_FLOOR_MS.
    await run(500)
    lines.push(them('We are already comparing a competitor.', 0))
    m.update({ lines: [...lines] })
    await m.settle()
    expect(latest.reflex?.kind).toBe('competitor')
    expect(analyze).toHaveBeenCalledTimes(1)

    // The next check replies with nothing, and the label goes with it.
    await run(6_000)
    expect(latest.reflex).toBeNull()
    expect(analyze).toHaveBeenCalledTimes(2)

    // Pausing clears an active reflex immediately.
    lines.push(them('Our legal team has a GDPR compliance question.', 0))
    m.update({ lines: [...lines] })
    await m.settle()
    expect(latest.reflex?.kind).toBe('security')
    latest.togglePause()
    await m.settle()
    expect(latest.reflex).toBeNull()
  })

  it('nudgeNow() immediately triggers analyze bypassing cooldown and new-lines gate when live and ready', async () => {
    analyze.mockResolvedValue(OK_EMPTY)
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    // Still inside 10s cooldown and 0 new lines: normal tick would not run, nudgeNow() does!
    latest.nudgeNow?.()
    await m.settle()
    expect(analyze).toHaveBeenCalledTimes(2)
    // While in-flight, a second nudgeNow() is ignored
    analyze.mockReturnValue(new Promise(() => {}))
    latest.nudgeNow?.()
    latest.nudgeNow?.()
    await m.settle()
    expect(analyze).toHaveBeenCalledTimes(3)
  })

  it('a Coach now pressed while a check runs is answered by one more check when it returns', async () => {
    let answer: (value: unknown) => void = () => {}
    analyze.mockReturnValueOnce(new Promise((r) => (answer = r)))
    analyze.mockResolvedValue(OK_EMPTY)
    const m = await start({ settings: READY, lines: [them(SAID, 2 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    latest.nudgeNow?.()
    await m.settle()
    expect(analyze).toHaveBeenCalledTimes(1)
    answer(OK_EMPTY)
    await m.settle()
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(latest.nothingNew).toBe(true)
  })

  it('nudgeNow() does nothing without speech lines, when not listening, or when AI is not ready', async () => {
    analyze.mockResolvedValue(OK_EMPTY)
    const m = await start({ settings: READY, lines: [] })
    await run(2 * SECOND)
    latest.nudgeNow?.()
    await m.settle()
    expect(analyze).not.toHaveBeenCalled()
    m.update({ lines: [them(SAID, 2 * SECOND)], listening: false })
    await m.settle()
    latest.nudgeNow?.()
    await m.settle()
    expect(analyze).not.toHaveBeenCalled()
    mounted?.unmount()
    modelReady.mockResolvedValue(false)
    await start({ settings: READY, lines: [them(SAID, 2 * SECOND)] })
    await run(2 * SECOND)
    latest.nudgeNow?.()
    await mounted?.settle()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('changes nothing when a result arrives after listening stopped', async () => {
    let resolve: (value: unknown) => void = () => {}
    analyze.mockReturnValue(new Promise((r) => (resolve = r)))
    const m = await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    m.update({ listening: false })
    await m.settle()
    resolve(OK_PAIN)
    await run(SECOND)
    expect(latest.state.checklist.pain).not.toBe('done')
    expect(latest.state.captures.filter((c) => c.source === 'model')).toHaveLength(0)
    expect(latest.state.modelAvailable).toBe(false)
  })

  it('with no provider ready it never asks, still cues on pace, and says the model is off', async () => {
    modelReady.mockResolvedValue(false)
    const settings = { ...READY, providerReady: false, localSuggestReady: false, localFallbackReady: false }
    const m = await start({ settings })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
    expect(latest.state.arbiter.visible?.type).toBe('pace')
    expect(latest.state.modelAttempted).toBe(true)
    expect(latest.state.modelAvailable).toBe(false)
  })

  it('never asks because an on-device model is ready: only main decides', async () => {
    modelReady.mockResolvedValue(false)
    const settings = { ...READY, providerReady: false, localSuggestReady: true }
    await start({ settings, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
  })

  it('does not ask main whether an AI is ready before the person said yes', async () => {
    consentGet.mockResolvedValue('unset')
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(20 * SECOND)
    expect(modelReady).not.toHaveBeenCalled()
    expect(latest.aiReady ?? null).toBeNull()
  })

  it('asks main once at the start, and says an AI is ready on a yes', async () => {
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(modelReady).toHaveBeenCalledTimes(1)
    expect(latest.aiReady).toBe(true)
    await run(30 * SECOND)
    expect(modelReady).toHaveBeenCalledTimes(1)
  })

  it('makes no model call and says no AI is ready while main says no', async () => {
    modelReady.mockResolvedValue(false)
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(10 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
    expect(latest.aiReady).toBe(false)
  })

  it('asks again every 15 seconds while the answer is no', async () => {
    modelReady.mockResolvedValue(false)
    await start({ settings: READY })
    await run(SECOND)
    expect(modelReady).toHaveBeenCalledTimes(1)
    await run(44 * SECOND)
    expect(modelReady).toHaveBeenCalledTimes(4)
  })

  it('starts the checks within 15 seconds of a flip to yes, with no new listening edge', async () => {
    modelReady.mockResolvedValue(false)
    const lines = [them(SAID, 5 * SECOND)]
    const m = await start({ settings: READY, lines })
    await run(5 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
    modelReady.mockResolvedValue(true)
    lines.push(them('and one more thing that matters', 0))
    m.update({ lines: [...lines] })
    await run(15 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.aiReady).toBe(true)
    expect(latest.state.modelAvailable).toBe(true)
  })

  it('starts the checks after a flip to yes even when an earlier unavailable answer paused them', async () => {
    analyze.mockResolvedValueOnce({ kind: 'unavailable' })
    const lines = [them(SAID, 5 * SECOND)]
    const m = await start({ settings: READY, lines })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.state.modelAttempted).toBe(true)
    // A new settings object makes the hook ask again: the company AI went away, then a tool is connected.
    modelReady.mockResolvedValue(false)
    m.update({ settings: { ...READY } })
    await run(2 * SECOND)
    expect(latest.aiReady).toBe(false)
    modelReady.mockResolvedValue(true)
    lines.push(them('and one more thing that matters', 0))
    m.update({ lines: [...lines] })
    await run(15 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(latest.state.modelAvailable).toBe(true)
  })

  it('asks main again when the settings change', async () => {
    const m = await start({ settings: READY })
    await run(2 * SECOND)
    expect(modelReady).toHaveBeenCalledTimes(1)
    m.update({ settings: { ...READY } })
    await run(SECOND)
    expect(modelReady).toHaveBeenCalledTimes(2)
  })

  it('treats a failed answer from main as no', async () => {
    modelReady.mockRejectedValue(new Error('boom'))
    await start({ settings: READY, lines: [them(SAID, 5 * SECOND)] })
    await run(5 * SECOND)
    expect(latest.aiReady).toBe(false)
    expect(analyze).not.toHaveBeenCalled()
  })

  it('has no talk share and no pace cue when the far side is not heard, and says so on the state', async () => {
    const m = await start({ settings: READY, captureDegraded: { side: 'them' }, meetingStartMs: Date.now() })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.farSideHeard).toBe(false)
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.youShare).toBeNull()
    m.update({ captureDegraded: null })
    await run(2 * SECOND)
    expect(latest.state.farSideHeard).toBe(true)
    expect(latest.state.arbiter.visible?.type).toBe('pace')
  })

  it('has no far side when the audio source is the microphone alone, whatever the capture reports', async () => {
    const m = await start({ settings: { ...READY, audioSource: 'mic' }, meetingStartMs: Date.now() })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.farSideHeard).toBe(false)
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.youShare).toBeNull()
  })

  it.each(['both', 'system'] as const)('hears the far side when the audio source is %s', async (audioSource) => {
    const m = await start({ settings: { ...READY, audioSource } })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.farSideHeard).toBe(true)
  })

  it('still hears the far side when only the microphone side is degraded', async () => {
    const m = await start({ settings: READY, captureDegraded: { side: 'you' } })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.farSideHeard).toBe(true)
    expect(latest.state.arbiter.visible?.type).toBe('pace')
  })

  it('never asks when the coach is off', async () => {
    await start({ settings: { ...READY, liveCoach: false }, lines: [them(SAID, 5 * SECOND)] })
    await run(40 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
  })
})

describe('useLiveCoach consent', () => {
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true } as const
  const SAID = 'the weekly reporting eats two days of my team, a real risk'
  let analyze: ReturnType<typeof vi.fn>

  beforeEach(() => {
    analyze = vi.fn(async () => ({ kind: 'ok', output: { checklist: [], captures: [] } }))
    modelReady.mockResolvedValue(true)
    vi.stubGlobal('window', {
      toto: { getQuietPolicy, quietOutputOffer, liveCoach: { analyze, consentGet, consentSet, modelReady } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })
  })

  const said = (): TranscriptLine[] => [{ speaker: 'them', text: SAID, t: Date.now() - 5 * SECOND }]

  it('asks, shows nothing else and does nothing while the meeting has no answer', async () => {
    consentGet.mockResolvedValue('unset')
    const m = await start({ settings: READY, lines: said() })
    m.update({ lines: [...said(), ...monologue()] })
    await run(40 * SECOND)
    expect(latest.consentNeeded).toBe(true)
    expect(latest.state.status).toBe('off')
    expect(latest.state.arbiter.visible).toBeNull()
    expect(getQuietPolicy).not.toHaveBeenCalled()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('does not flash the question while main has not answered yet', async () => {
    consentGet.mockReturnValue(new Promise(() => {}))
    await start({ settings: READY })
    await run(2 * SECOND)
    expect(latest.consentNeeded).toBe(false)
    expect(getQuietPolicy).not.toHaveBeenCalled()
  })

  it('stays silent and asks nothing after a refusal, with no engine tick and no model check', async () => {
    consentGet.mockResolvedValue('refused')
    const m = await start({ settings: READY, lines: said() })
    m.update({ lines: [...said(), ...monologue()] })
    await run(40 * SECOND)
    expect(latest.consentNeeded).toBe(false)
    expect(latest.state.status).toBe('off')
    expect(latest.state.arbiter.visible).toBeNull()
    expect(getQuietPolicy).not.toHaveBeenCalled()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('an unreadable answer counts as no answer', async () => {
    consentGet.mockRejectedValue(new Error('boom'))
    await start({ settings: READY, lines: said() })
    await run(10 * SECOND)
    expect(latest.consentNeeded).toBe(true)
    expect(analyze).not.toHaveBeenCalled()
  })

  it('does not ask when the coach is off by setting or by the organisation', async () => {
    consentGet.mockResolvedValue('unset')
    await start({ settings: { ...READY, liveCoach: false } })
    expect(latest.consentNeeded).toBe(false)
    mounted?.unmount()
    await start({ settings: READY, orgCoachingOff: true })
    expect(latest.consentNeeded).toBe(false)
    expect(consentGet).not.toHaveBeenCalled()
  })

  it('accepting records the answer for this meeting, then the coach runs', async () => {
    consentGet.mockResolvedValue('unset')
    const m = await start({ settings: READY, lines: said() })
    expect(latest.consentNeeded).toBe(true)
    const key = consentGet.mock.calls[0][0]
    latest.answerConsent(true)
    await m.settle()
    expect(consentSet).toHaveBeenCalledWith(key, 'accepted')
    expect(latest.consentNeeded).toBe(false)
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(analyze.mock.calls[0][0].meetingStartedAt).toBe(Number(key))
  })

  it('refusing records the answer and the coach stays off', async () => {
    consentGet.mockResolvedValue('unset')
    const m = await start({ settings: READY, lines: said() })
    latest.answerConsent(false)
    await m.settle()
    expect(consentSet).toHaveBeenCalledWith(expect.any(String), 'refused')
    expect(latest.consentNeeded).toBe(false)
    await run(40 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
  })

  it('keeps asking when main could not store the answer', async () => {
    consentGet.mockResolvedValue('unset')
    consentSet.mockResolvedValue('unset')
    const m = await start({ settings: READY, lines: said() })
    latest.answerConsent(true)
    await m.settle()
    expect(latest.consentNeeded).toBe(true)
    await run(10 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
  })

  it('asks again for the next meeting', async () => {
    consentGet.mockResolvedValue('unset')
    const m = await start({ settings: READY })
    latest.answerConsent(true)
    await m.settle()
    expect(latest.consentNeeded).toBe(false)
    m.update({ listening: false })
    await m.settle()
    vi.setSystemTime(new Date('2026-11-18T16:00:00Z'))
    m.update({ listening: true, meetingStartMs: 0 })
    await m.settle()
    expect(latest.consentNeeded).toBe(true)
    expect(consentGet.mock.calls[0][0]).not.toBe(consentGet.mock.calls.at(-1)?.[0])
  })

  it('falls back to asking consent if consentGet hangs beyond 5s and exposes consentRefused after decline', async () => {
    consentGet.mockReturnValue(new Promise(() => {}))
    const m = await start({ settings: READY })
    await run(2 * SECOND)
    expect(latest.consentNeeded).toBe(false)
    await run(4 * SECOND)
    expect(latest.consentNeeded).toBe(true)
    latest.answerConsent(false)
    await m.settle()
    expect(latest.consentNeeded).toBe(false)
    expect(latest.consentRefused).toBe(true)
    latest.answerConsent(true)
    await m.settle()
    expect(latest.consentRefused).toBe(false)
    expect(latest.state.status).not.toBe('off')
  })
})
