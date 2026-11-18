import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { type CoachInput, coachFeedback, coachStep, initialCoachState } from './engine'

const T0 = 1_700_000_000_000
const MIN = 60_000
const line = (speaker: TranscriptLine['speaker'], t: number, text = 'one two three four five six') =>
  ({ speaker, text, t }) as TranscriptLine
const input = (over: Partial<CoachInput> = {}): CoachInput => ({
  lines: [],
  nowMs: T0,
  meetingStartMs: T0,
  plannedEndMs: null,
  intensity: 'standard',
  enabled: true,
  quiet: false,
  userPaused: false,
  health: 'ok',
  ...over
})
const monologue = [line('you', T0), line('you', T0 + 30_000), line('you', T0 + 60_000), line('you', T0 + 95_000)]

describe('coachStep', () => {
  it('(a) is off and never shows a cue when disabled', () => {
    const s = coachStep(initialCoachState(), input({ enabled: false, lines: monologue, nowMs: T0 + 100_000 }))
    expect(s.status).toBe('off')
    expect(s.arbiter.visible).toBeNull()
    expect(s.arbiter.queue).toEqual([])
  })

  it('(b) pauses on a transcript failure, keeps what it learned, and resumes', () => {
    const lines = [line('them', T0 + 1_000, 'it costs 5k a month'), line('you', T0 + 2_000, "I'll send the offer")]
    const paused = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 3_000, health: 'unavailable' }))
    expect(paused.status).toBe('paused-transcript')
    expect(paused.checklist.impact).toBe('done')
    expect(paused.captures).toHaveLength(1)
    expect(paused.arbiter.visible).toBeNull()
    const back = coachStep(paused, input({ lines, nowMs: T0 + 4_000 }))
    expect(back.status).toBe('on')
    expect(back.checklist.impact).toBe('done')
    expect(back.captures).toHaveLength(1)
  })

  it('reports paused-user and paused-quiet and shows nothing while paused', () => {
    const user = coachStep(initialCoachState(), input({ lines: monologue, nowMs: T0 + 100_000, userPaused: true }))
    expect(user.status).toBe('paused-user')
    expect(user.arbiter.visible).toBeNull()
    const quiet = coachStep(initialCoachState(), input({ lines: monologue, nowMs: T0 + 100_000, quiet: true }))
    expect(quiet.status).toBe('paused-quiet')
    expect(quiet.arbiter.visible).toBeNull()
  })

  it('(c) shows a pace cue with the fixed copy after a long monologue', () => {
    const s = coachStep(initialCoachState(), input({ lines: monologue, nowMs: T0 + 100_000 }))
    expect(s.monologueMs).toBe(95_000)
    expect(s.arbiter.visible?.type).toBe('pace')
    expect(s.arbiter.visible?.text).toBe('You have talked for 2 min. Ask a question and listen.')
  })

  it('(d) captures a commitment once, even when the same lines are stepped again', () => {
    const lines = [line('you', T0 + 1_000, "I'll send you the deck tomorrow")]
    const once = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 2_000 }))
    const twice = coachStep(once, input({ lines, nowMs: T0 + 3_000 }))
    expect(twice.captures).toEqual([
      { kind: 'commitment', text: "I'll send you the deck tomorrow", t: T0 + 1_000, by: 'you', source: 'local' }
    ])
    expect(once.arbiter.visible?.type).toBe('commitment')
    expect(once.arbiter.visible?.text).toBe("Captured your commitment: I'll send you the deck tomorrow")
  })

  it('reads a line again when its provisional placeholder is replaced by the final line', () => {
    const first = line('them', T0 + 1_000)
    const placeholder = { ...line('you', T0 + 2_000, "I'll send"), provisional: true }
    const s1 = coachStep(initialCoachState(), input({ lines: [first, placeholder], nowMs: T0 + 2_500 }))
    expect(s1.processedCount).toBe(1)
    const final = line('you', T0 + 3_000, "I'll send the offer")
    const s2 = coachStep(s1, input({ lines: [first, final], nowMs: T0 + 3_500 }))
    expect(s2.captures).toHaveLength(1)
    expect(s2.processedCount).toBe(2)
  })

  it('(e) starts with the model-only items unknown and the local items open', () => {
    const s = initialCoachState()
    expect(s.checklist).toEqual({
      context: 'unknown',
      pain: 'unknown',
      impact: 'open',
      tools: 'unknown',
      stakeholders: 'unknown',
      timeline: 'open',
      nextStep: 'open'
    })
    expect(s.modelAvailable).toBe(false)
  })

  it('(f) offers a discovery cue for an open item at half the assumed 30 minutes, not before', () => {
    const lines = [line('them', T0 + 1_000, 'hello there')]
    const early = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 14 * MIN }))
    expect(early.arbiter.visible).toBeNull()
    expect(early.arbiter.queue).toEqual([])
    const later = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 16 * MIN }))
    expect(later.arbiter.visible?.key).toBe('discovery:impact')
    expect(later.arbiter.visible?.text).toBe('No number yet. Ask how much time or money this costs.')
  })

  it('never cues an item the coach cannot detect and never shows discovery on calm', () => {
    const lines = [line('them', T0 + 1_000, 'it takes 6 hours a week by Friday')]
    const s = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 20 * MIN }))
    expect(s.arbiter.visible?.key).toBe('discovery:nextStep')
    const calm = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 20 * MIN, intensity: 'calm' }))
    expect(calm.arbiter.visible).toBeNull()
  })

  it('(g) cues the close with the timed copy five minutes before the planned end, unless a next step exists', () => {
    const plannedEndMs = T0 + 30 * MIN
    const lines = [line('them', T0 + 1_000, 'hello there')]
    const s = coachStep(initialCoachState(), input({ lines, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(s.arbiter.visible?.type).toBe('close')
    expect(s.arbiter.visible?.text).toBe('Five minutes left. Agree the next step: who and when.')
    const agreed = [...lines, line('you', T0 + 2_000, "I'll send the offer by Friday")]
    const quiet = coachStep(initialCoachState(), input({ lines: agreed, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(quiet.arbiter.visible?.type).not.toBe('close')
    expect(quiet.arbiter.queue.some((c) => c.type === 'close')).toBe(false)
    const tooEarly = coachStep(initialCoachState(), input({ lines, plannedEndMs, nowMs: T0 + 20 * MIN }))
    expect(tooEarly.arbiter.visible?.type).not.toBe('close')
  })

  it('falls back to the no-decision detector for the close when no end time is known', () => {
    const talk = Array.from({ length: 12 }, (_, i) =>
      line(i % 2 ? 'you' : 'them', T0 + i * MIN, 'we looked at the options')
    )
    const lines = [...talk, line('them', T0 + 13 * MIN, 'ok thanks everyone, talk soon')]
    const s = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 14 * MIN }))
    expect(s.arbiter.visible?.type).toBe('close')
    expect(s.arbiter.visible?.text).toBe('The call is wrapping up. Agree the next step: who and when.')
  })

  it('(h) restarts from the lines when the list shrinks', () => {
    const many = [line('them', T0 + 1_000), line('you', T0 + 2_000, "I'll send the offer"), line('them', T0 + 3_000)]
    const s1 = coachStep(initialCoachState(), input({ lines: many, nowMs: T0 + 4_000 }))
    expect(s1.processedCount).toBe(3)
    const fewer = [line('them', T0 + 1_000)]
    const s2 = coachStep(s1, input({ lines: fewer, nowMs: T0 + 5_000 }))
    expect(s2.processedCount).toBe(1)
    expect(s2.captures).toEqual([])
    expect(s2.checklist.nextStep).toBe('open')
  })

  it('(i) clears the cue on Done and counts it', () => {
    const shown = coachStep(initialCoachState(), input({ lines: monologue, nowMs: T0 + 100_000 }))
    expect(shown.arbiter.visible).not.toBeNull()
    const done = coachFeedback(shown, 'done', T0 + 101_000, 'standard')
    expect(done.arbiter.visible).toBeNull()
    expect(done.arbiter.feedback.done).toBe(1)
  })

  it('holds the share cue until the meeting is 5 minutes old, then cues above the intensity target', () => {
    const talk = (start: number) => [
      line('you', start, Array(60).fill('word').join(' ')),
      line('them', start + 1_000, 'short reply here')
    ]
    const early = coachStep(initialCoachState(), input({ lines: talk(T0), nowMs: T0 + 4 * MIN }))
    expect(early.youShare).toBeNull()
    const lines = talk(T0 + 5 * MIN)
    const late = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 5 * MIN + 30_000 }))
    expect(late.youShare ?? 0).toBeGreaterThan(0.9)
    expect(late.arbiter.visible?.text).toBe('You are doing most of the talking. Hand over with a question.')
  })
})
