import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COACH_DIGEST_MAX_CHARS } from '@shared/live-coach/analysis'
import { type BriefFact, type CoachBrief, composeBrief } from '@shared/live-coach/brief'
import { nextQuestion } from '@shared/live-coach/next-question'
import { CUE_TTL_MS } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useLiveCoach, type LiveCoachApi, type LiveCoachInput } from './use-live-coach'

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
    meetingStartMs: Date.now(),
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
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useLiveCoach pre-call context', () => {
  const READY = { liveCoach: true, liveCoachIntensity: 'standard', providerReady: true } as const
  const SAID = 'the weekly reporting eats two days of my team, a real risk'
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
        liveCoach: { analyze, consentGet, consentSet, modelReady, briefGet, briefInProgress, onBriefDue }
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
    modelReady.mockResolvedValue(true)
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
    modelReady.mockResolvedValue(true)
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

  it('wires live meetingContext into analyze brief alongside brief commitments and even without a pre-call brief', async () => {
    modelReady.mockResolvedValue(true)
    const meetingContext = {
      kind: 'ready' as const,
      company: 'Acme Corp',
      accountId: 'acme-corp',
      people: [{ name: 'Dana Reyes', role: 'VP Operations' }],
      deals: [{ name: 'Q4 Rollout', stage: 'Negotiation' }],
      meetings: [{ date: '2026-11-10', recap: 'Kickoff aligned on goals', followUps: ['Send SLA'] }],
      wins: [{ text: 'Saved 30% support time', source: 'Globex' }],
      news: [{ text: 'Acme expands to Lyon', source: 'Reuters', date: '2026-11-12' }],
      newsGap: null
    }
    await start({ settings: READY, lines: themSaid(), meetingContext })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    const combined = analyze.mock.calls[0][0].brief as string
    expect(combined).toContain('Account: Acme Corp')
    expect(combined).toContain('[C1] (Account People) Dana Reyes (VP Operations)')
    expect(combined).toContain('[C2] (Open Deals) Q4 Rollout (Negotiation)')
    expect(combined).toContain('You promised: Send the pricing proposal')
    expect(combined).not.toContain('Company: Acme Corp')

    mounted?.unmount()
    analyze.mockClear()
    briefGet.mockResolvedValue({ kind: 'unavailable' })
    await start({ settings: READY, lines: themSaid(), meetingContext })
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    const contextOnly = analyze.mock.calls[0][0].brief as string
    expect(contextOnly).toContain('Account: Acme Corp')
    expect(contextOnly).toContain('[C1] (Account People) Dana Reyes (VP Operations)')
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

    it('asks main again every 60 seconds while the answer is no, and applies the brief once it is yes', async () => {
      briefInProgress.mockResolvedValue(false)
      await start()
      await run(10 * SECOND)
      expect(briefInProgress).toHaveBeenCalledTimes(1)
      expect(latest.state.brief).toBeNull()
      // The meeting under way is now the held brief's meeting (the calendar moved on); nothing about the call changed.
      briefInProgress.mockResolvedValue(true)
      await run(51 * SECOND)
      expect(briefInProgress).toHaveBeenCalledTimes(2)
      expect(latest.state.brief?.meetingKey).toBe(KEY)
    })

    it('keeps asking every minute after a yes, and takes the brief back once main no longer confirms it', async () => {
      await start()
      await run(3 * 60 * SECOND)
      expect(briefInProgress.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(briefInProgress.mock.calls.length).toBeLessThanOrEqual(5)
      expect(latest.state.brief?.meetingKey).toBe(KEY)
      // A later meeting started: the calendar now says the held brief's meeting is not the one under way.
      briefInProgress.mockResolvedValue(false)
      await run(60 * SECOND)
      expect(latest.state.brief).toBeNull()
    })

    it('an unplanned call does not pick up the next meeting brief', async () => {
      modelReady.mockResolvedValue(true)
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

    it('moves the question on when the context line only joins the queue behind a cue on screen', async () => {
      briefGet.mockResolvedValue({ kind: 'unavailable' })
      const m = await start()
      m.update({ lines: monologue() })
      await run(3 * SECOND)
      expect(latest.state.arbiter.visible?.type).toBe('pace')
      // The brief arrives after the pace cue went up. Its line waits in the queue: the minimum gap has not passed.
      briefGet.mockImplementation(async () => ready())
      due?.()
      await mounted?.settle()
      await run(3 * SECOND)
      expect(latest.state.arbiter.visible?.type).toBe('pace')
      expect(latest.state.arbiter.queue.map((c) => c.key)).toEqual(['context:0'])
      expect(nextQuestion(latest.state)).toBe(latest.state.brief?.questions[1])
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
      expect(latest.state.arbiter.visible?.key.startsWith('context')).not.toBe(true)
      await run(6 * 60 * SECOND)
      expect(contextKeys()).toEqual(['context:0', 'context:1'])
    })
  })

  describe('a concern left in the brief after the open commitments', () => {
    const CONCERN = 'Worried the rollout will slow the support team'
    const withConcern = (promise = true): CoachBrief =>
      composeBrief(
        {
          meetingKey: '1700000600000',
          company: 'Acme Corp',
          lastMeeting: fact('Acme kickoff'),
          commitments: promise ? [{ by: 'you', fact: fact('Send the pricing proposal') }] : [],
          people: [],
          objections: [fact(CONCERN)]
        },
        Date.now()
      )
    const asksAboutConcern = (): boolean => (nextQuestion(latest.state) ?? '').includes(CONCERN)

    it('is asked about until the next five-minute turn has nothing left to offer, then its question goes', async () => {
      briefGet.mockImplementation(async () => ({ kind: 'ready', brief: withConcern() }))
      // A meeting that has just begun, so no discovery cue falls due inside these minutes.
      await start({ meetingStartMs: Date.now() })
      await run(2 * SECOND)
      expect(latest.state.arbiter.visible?.key).toBe('context:0')
      expect(asksAboutConcern()).toBe(true)
      latest.done()
      await mounted?.settle()
      await run(4 * 60 * SECOND)
      expect(asksAboutConcern()).toBe(true)
      await run(61 * SECOND)
      expect(asksAboutConcern()).toBe(false)
      expect(latest.state.arbiter.seenKeys).toContain('context:objection:0')
      expect(latest.state.arbiter.visible).toBeNull()
    })

    it('does not stay for the whole call when the brief holds only the concern', async () => {
      briefGet.mockImplementation(async () => ({ kind: 'ready', brief: withConcern(false) }))
      await start({ meetingStartMs: Date.now() })
      await run(2 * SECOND)
      expect(asksAboutConcern()).toBe(true)
      await run(4 * 60 * SECOND)
      expect(asksAboutConcern()).toBe(true)
      await run(61 * SECOND)
      expect(asksAboutConcern()).toBe(false)
    })
  })
})
