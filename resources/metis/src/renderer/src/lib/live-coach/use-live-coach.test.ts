import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COACH_DIGEST_MAX_CHARS } from '@shared/live-coach/analysis'
import { type BriefFact, type CoachBrief, composeBrief } from '@shared/live-coach/brief'
import { nextQuestion } from '@shared/live-coach/next-question'
import { CUE_TTL_MS } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { coachEnabled, useLiveCoach, type LiveCoachApi, type LiveCoachInput } from './use-live-coach'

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
  vi.stubGlobal('window', {
    toto: { getQuietPolicy, quietOutputOffer, liveCoach: { consentGet, consentSet } },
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
    const m = await start({ lines: [you('I will send the deck tomorrow', 3 * SECOND), ...monologue()] })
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
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true } as const
  const them = (text: string, ago: number): TranscriptLine => ({ speaker: 'them', text, t: Date.now() - ago })
  const SAID = 'the weekly reporting eats two days of my team'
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
    vi.stubGlobal('window', {
      toto: { getQuietPolicy, quietOutputOffer, liveCoach: { analyze, consentGet, consentSet } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })
  })

  /** One new line a second for `seconds`, the way a live transcript grows. */
  async function talk(m: Mounted<LiveCoachInput>, lines: TranscriptLine[], seconds: number): Promise<void> {
    for (let i = 0; i < seconds; i++) {
      lines.push(them(`and another thing number ${lines.length}`, 0))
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

  it.each([
    ['standard', 5, 6],
    ['hard', 10, 12],
    ['calm', 3, 4]
  ] as const)('asks at the %s pace in 60 seconds however fast the lines come, and does ask', async (level, min, max) => {
    analyze.mockResolvedValue(OK_EMPTY)
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: { ...READY, liveCoachIntensity: level }, lines })
    await talk(m, lines, 60)
    expect(analyze.mock.calls.length).toBeGreaterThanOrEqual(min)
    expect(analyze.mock.calls.length).toBeLessThanOrEqual(max)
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

  it('stops asking for 2 minutes after two failures in a row and says the model is off', async () => {
    analyze.mockResolvedValue({ kind: 'failed' })
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    await talk(m, lines, 100)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(latest.state.modelAttempted).toBe(true)
    expect(latest.state.modelAvailable).toBe(false)
    expect(latest.state.checklist.tools).toBe('unknown')
    await talk(m, lines, 50)
    expect(analyze.mock.calls.length).toBeGreaterThan(2)
  })

  it('stops asking for 5 minutes when the model is unavailable, and the model rows go back to a dash', async () => {
    analyze.mockResolvedValue({ kind: 'unavailable' })
    const lines = [them(SAID, 2 * SECOND)]
    const m = await start({ settings: READY, lines })
    await talk(m, lines, 240)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(latest.state.checklist.tools).toBe('unknown')
    expect(latest.state.modelAttempted).toBe(true)
    await talk(m, lines, 70)
    expect(analyze).toHaveBeenCalledTimes(2)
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
    const settings = { ...READY, providerReady: false, localSuggestReady: false, localFallbackReady: false }
    const m = await start({ settings })
    m.update({ lines: monologue() })
    await run(2 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
    expect(latest.state.arbiter.visible?.type).toBe('pace')
    expect(latest.state.modelAttempted).toBe(true)
    expect(latest.state.modelAvailable).toBe(false)
  })

  it('asks when only an on-device model is ready', async () => {
    const settings = { ...READY, providerReady: false, localSuggestReady: true }
    await start({ settings, lines: [them(SAID, 5 * SECOND)] })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
  })

  it('never asks when the coach is off', async () => {
    await start({ settings: { ...READY, liveCoach: false }, lines: [them(SAID, 5 * SECOND)] })
    await run(40 * SECOND)
    expect(analyze).not.toHaveBeenCalled()
  })
})

describe('useLiveCoach consent', () => {
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true } as const
  const SAID = 'the weekly reporting eats two days of my team'
  let analyze: ReturnType<typeof vi.fn>

  beforeEach(() => {
    analyze = vi.fn(async () => ({ kind: 'ok', output: { checklist: [], captures: [] } }))
    vi.stubGlobal('window', {
      toto: { getQuietPolicy, quietOutputOffer, liveCoach: { analyze, consentGet, consentSet } },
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
})

describe('useLiveCoach pre-call context', () => {
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true } as const
  const SAID = 'the weekly reporting eats two days of my team'
  const fact = (text: string): BriefFact => ({ text, source: 'Acme kickoff', date: '2026-11-10' })
  const briefAt = (nowMs: number): CoachBrief =>
    composeBrief(
      {
        meetingKey: '1700000600000',
        company: 'Acme Corp',
        lastMeeting: fact('Acme kickoff'),
        commitments: [
          { by: 'you', fact: fact('Send the pricing proposal') },
          { by: 'them', fact: fact('Send the security questionnaire') }
        ],
        people: [],
        objections: []
      },
      nowMs
    )
  const ready = (nowMs = Date.now()) => ({ kind: 'ready' as const, brief: briefAt(nowMs) })
  const contextKeys = (): string[] => latest.state.arbiter.seenKeys.filter((k) => k.startsWith('context:'))
  const themSaid = (): TranscriptLine[] => [{ speaker: 'them', text: SAID, t: Date.now() - 5 * SECOND }]
  let briefGet: ReturnType<typeof vi.fn>
  let analyze: ReturnType<typeof vi.fn>
  let onBriefDue: ReturnType<typeof vi.fn>
  let briefInProgress: ReturnType<typeof vi.fn>
  let due: (() => void) | null

  beforeEach(() => {
    briefGet = vi.fn(async () => ready())
    // Main says the held brief is for the meeting under way unless a test says otherwise.
    briefInProgress = vi.fn(async () => true)
    analyze = vi.fn(async () => ({ kind: 'ok', output: { checklist: [], captures: [] } }))
    due = null
    onBriefDue = vi.fn((cb: () => void) => {
      due = cb
      return () => {}
    })
    vi.stubGlobal('window', {
      toto: {
        getQuietPolicy,
        quietOutputOffer,
        liveCoach: { analyze, consentGet, consentSet, briefGet, briefInProgress, onBriefDue }
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })
  })

  it('offers one context line from an open commitment, and the next question comes from the brief', async () => {
    await start()
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible?.key).toBe('context:0')
    expect(latest.state.arbiter.visible?.chip).toBe('From your notes')
    expect(latest.state.arbiter.visible?.why).toBe('Still open from last time: Send the pricing proposal')
    expect(nextQuestion(latest.state)).toBe(latest.state.brief?.questions[1])
  })

  it('offers at most one context line in five minutes', async () => {
    // A meeting that has just begun, so no discovery cue falls due inside these five minutes.
    const m = await start({ meetingStartMs: Date.now() })
    await run(2 * SECOND)
    latest.done()
    await m.settle()
    await run(4 * 60 * SECOND)
    expect(contextKeys()).toEqual(['context:0'])
    expect(latest.state.arbiter.visible).toBeNull()
    await run(61 * SECOND)
    expect(contextKeys()).toEqual(['context:0', 'context:1'])
    expect(latest.state.arbiter.visible?.key).toBe('context:1')
  })

  it('clears a context cue by itself after the cue time', async () => {
    await start()
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible?.key).toBe('context:0')
    await run(CUE_TTL_MS)
    expect(latest.state.arbiter.visible).toBeNull()
    expect(latest.state.arbiter.feedback.timedOut).toBe(1)
  })

  it('does not offer a commitment that was already said on the call', async () => {
    const said = [you('I will send the pricing proposal on Friday', 3 * SECOND)]
    await start({ lines: said })
    await run(40 * SECOND)
    expect(contextKeys()).toEqual(['context:1'])
  })

  it('holds a brief read before the call, even though main refuses one during the call', async () => {
    briefGet.mockResolvedValueOnce(ready()).mockResolvedValue({ kind: 'unavailable' })
    const m = await start({ listening: false })
    expect(briefGet).toHaveBeenCalledTimes(1)
    m.update({ listening: true })
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible?.key).toBe('context:0')
  })

  it('reads the brief again when main says one is due', async () => {
    await start({ listening: false })
    expect(briefGet).toHaveBeenCalledTimes(1)
    due?.()
    await mounted?.settle()
    expect(briefGet).toHaveBeenCalledTimes(2)
  })

  it('shows and sends nothing from the brief without a recorded yes', async () => {
    consentGet.mockResolvedValue('unset')
    await start({ settings: READY, lines: themSaid() })
    await run(10 * SECOND)
    expect(latest.consentNeeded).toBe(true)
    expect(latest.state.brief).toBeNull()
    expect(latest.state.arbiter.visible).toBeNull()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('shows nothing from the brief after a refusal', async () => {
    consentGet.mockResolvedValue('refused')
    await start()
    await run(10 * SECOND)
    expect(latest.state.brief).toBeNull()
    expect(latest.state.arbiter.visible).toBeNull()
  })

  it('adds nothing when the brief is unavailable, empty, or older than an hour', async () => {
    briefGet.mockResolvedValue({ kind: 'unavailable' })
    await start()
    await run(5 * SECOND)
    expect(latest.state.brief).toBeNull()
    expect(latest.state.arbiter.visible).toBeNull()
    mounted?.unmount()
    briefGet.mockResolvedValue({ kind: 'empty' })
    await start()
    await run(5 * SECOND)
    expect(latest.state.brief).toBeNull()
    mounted?.unmount()
    briefGet.mockResolvedValue(ready(Date.now() - 61 * 60 * SECOND))
    await start()
    await run(5 * SECOND)
    expect(latest.state.brief).toBeNull()
    expect(latest.state.arbiter.visible).toBeNull()
  })

  it('never reads the brief while the coach is off', async () => {
    await start({ settings: { ...READY, liveCoach: false } })
    await run(5 * SECOND)
    expect(briefGet).not.toHaveBeenCalled()
  })

  it('drops the brief when the call ends and reads one again for the next call', async () => {
    const m = await start()
    await run(2 * SECOND)
    expect(latest.state.brief).not.toBeNull()
    m.update({ listening: false })
    await m.settle()
    expect(latest.state.brief).toBeNull()
    m.update({ listening: true })
    await run(2 * SECOND)
    expect(latest.state.brief).not.toBeNull()
    expect(briefGet.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('sends the notes with the model check, capped, and nothing when there is no brief', async () => {
    await start({ settings: READY, lines: themSaid() })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    const notes = analyze.mock.calls[0][0].brief as string
    expect(notes).toBe(
      'Company: Acme Corp\nYou promised: Send the pricing proposal\nThey promised: Send the security questionnaire'
    )
    expect(notes.length).toBeLessThanOrEqual(COACH_DIGEST_MAX_CHARS)
    mounted?.unmount()
    analyze.mockClear()
    briefGet.mockResolvedValue({ kind: 'unavailable' })
    await start({ settings: READY, lines: themSaid() })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect('brief' in analyze.mock.calls[0][0]).toBe(false)
  })

  describe('whose brief it is', () => {
    const KEY = '1700000600000'

    it('asks main about the held brief once the call starts, and uses it only on a yes', async () => {
      const m = await start({ listening: false })
      expect(briefInProgress).not.toHaveBeenCalled()
      m.update({ listening: true })
      await run(2 * SECOND)
      expect(briefInProgress).toHaveBeenCalledWith(KEY)
      expect(latest.state.brief?.meetingKey).toBe(KEY)
      expect(latest.state.arbiter.visible?.key).toBe('context:0')
    })

    it('back to back: the earlier meeting brief is not used in the next call', async () => {
      const m = await start()
      await run(2 * SECOND)
      expect(latest.state.brief).not.toBeNull()
      m.update({ listening: false })
      await m.settle()
      // Main has not yet built the next brief, so it still answers with the earlier one.
      briefInProgress.mockResolvedValue(false)
      m.update({ listening: true, meetingStartMs: Date.now() })
      await run(5 * SECOND)
      expect(briefInProgress).toHaveBeenLastCalledWith(KEY)
      expect(latest.state.brief).toBeNull()
      expect(latest.state.arbiter.visible).toBeNull()
      expect(contextKeys()).toEqual([])
    })

    it('an unplanned call does not pick up the next meeting brief', async () => {
      briefInProgress.mockResolvedValue(false)
      await start({ settings: READY, lines: themSaid() })
      await run(10 * SECOND)
      expect(briefInProgress).toHaveBeenCalledWith(KEY)
      expect(latest.state.brief).toBeNull()
      expect(latest.state.arbiter.visible).toBeNull()
      expect(analyze).toHaveBeenCalled()
      expect('brief' in analyze.mock.calls[0][0]).toBe(false)
    })

    it('clears the held brief when a call ends, so the next call starts with none until main is asked again', async () => {
      const m = await start()
      await run(2 * SECOND)
      expect(latest.state.brief).not.toBeNull()
      // Main is slow to answer once the call has ended.
      briefGet.mockReturnValue(new Promise(() => {}))
      m.update({ listening: false })
      await m.settle()
      m.update({ listening: true, meetingStartMs: Date.now() })
      await run(5 * SECOND)
      expect(latest.state.brief).toBeNull()
    })

    it('uses no brief when main cannot be asked', async () => {
      briefInProgress.mockRejectedValue(new Error('boom'))
      await start()
      await run(5 * SECOND)
      expect(latest.state.brief).toBeNull()
      mounted?.unmount()
      vi.stubGlobal('window', {
        toto: {
          getQuietPolicy,
          quietOutputOffer,
          liveCoach: { analyze, consentGet, consentSet, briefGet, onBriefDue }
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      })
      await start()
      await run(5 * SECOND)
      expect(latest.state.brief).toBeNull()
    })
  })

  describe('a context cue the arbiter does not take', () => {
    const THREE = ['Send the pricing proposal', 'Book the pilot kickoff', 'Share the rollout plan']
    const threeCommitments = (): CoachBrief =>
      composeBrief(
        {
          meetingKey: '1700000600000',
          company: 'Acme Corp',
          lastMeeting: fact('Acme kickoff'),
          commitments: THREE.map((text) => ({ by: 'you' as const, fact: fact(text) })),
          people: [],
          objections: []
        },
        Date.now()
      )
    const asksAboutBrief = (): boolean => THREE.some((text) => (nextQuestion(latest.state) ?? '').includes(text))

    it('Gentle mode never shows the context line, so its question is not left standing', async () => {
      briefGet.mockImplementation(async () => ({ kind: 'ready', brief: threeCommitments() }))
      await start({ settings: { liveCoach: true, liveCoachIntensity: 'calm' }, meetingStartMs: Date.now() })
      await run(2 * SECOND)
      expect(latest.state.brief).not.toBeNull()
      expect(latest.state.arbiter.visible).toBeNull()
      expect(asksAboutBrief()).toBe(false)
      await run(6 * 60 * SECOND)
      expect(latest.state.arbiter.visible?.key ?? '').not.toMatch(/^context:/)
      expect(asksAboutBrief()).toBe(false)
    })

    it('two Skips mute the line, and the question of the commitment left over goes with it', async () => {
      briefGet.mockImplementation(async () => ({ kind: 'ready', brief: threeCommitments() }))
      await start({ meetingStartMs: Date.now() })
      await run(2 * SECOND)
      expect(latest.state.arbiter.visible?.key).toBe('context:0')
      latest.notUseful()
      await mounted?.settle()
      await run(5 * 60 * SECOND + 2 * SECOND)
      expect(latest.state.arbiter.visible?.key).toBe('context:1')
      latest.notUseful()
      await mounted?.settle()
      await run(2 * SECOND)
      expect(asksAboutBrief()).toBe(false)
      await run(6 * 60 * SECOND)
      expect(latest.state.arbiter.visible).toBeNull()
      expect(asksAboutBrief()).toBe(false)
    })

    it('a line that went stale in the queue during Quiet mode is not offered again', async () => {
      await start({ meetingStartMs: Date.now() })
      await run(2 * SECOND)
      expect(latest.state.arbiter.visible?.key).toBe('context:0')
      coachCue = 'defer'
      await run(2 * SECOND)
      expect(latest.state.status).toBe('paused-quiet')
      await run(60 * SECOND)
      // The held line is stale by the time Quiet mode ends, so the arbiter lets it go.
      coachCue = 'allow'
      await run(3 * SECOND)
      expect(latest.state.arbiter.queue).toEqual([])
      expect(latest.state.arbiter.visible).toBeNull()
      await run(6 * 60 * SECOND)
      expect(contextKeys()).toEqual(['context:0', 'context:1'])
    })
  })
})
