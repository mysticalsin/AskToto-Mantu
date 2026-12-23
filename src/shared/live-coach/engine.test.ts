import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import type { VerifiedAnalysis } from './analysis'
import { composeBrief } from './brief'
import {
  type CoachInput,
  applyAnalysis,
  coachFeedback,
  coachHold,
  coachStep,
  initialCoachState,
  markModelUnavailable
} from './engine'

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
  farSideHeard: true,
  // Ready-made checklist questions belong to sales and cold calls only.
  ...{ mode: 'sales' },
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

  it('keeps the held brief through every step, a pause and a transcript that restarts', () => {
    const brief = composeBrief(
      { meetingKey: '1', company: 'Acme Corp', lastMeeting: null, commitments: [], people: [], objections: [] },
      T0
    )
    const held = { ...initialCoachState(), brief }
    const lines = [line('them', T0 + 1_000, 'it costs 5k a month'), line('you', T0 + 2_000, "I'll send the offer")]
    const stepped = coachStep(held, input({ lines, nowMs: T0 + 3_000 }))
    expect(stepped.brief).toBe(brief)
    expect(coachStep(stepped, input({ lines, nowMs: T0 + 4_000, enabled: false })).brief).toBe(brief)
    expect(coachStep(stepped, input({ lines: [], nowMs: T0 + 5_000 })).brief).toBe(brief)
    expect(initialCoachState().brief).toBeNull()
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
    expect(s.arbiter.visible?.chip).toBe('Hand over')
    expect(s.arbiter.visible?.say).toBe('What does that look like on your side?')
    expect(s.arbiter.visible?.why).toBe('You have talked for 2 min.')
  })

  describe('a call where the far side is not heard', () => {
    // Ten minutes of only you talking, a line every 30 seconds, the newest one 5 seconds old.
    const youOnly = Array.from({ length: 20 }, (_, n) => line('you', T0 + n * 30_000 + 25_000))
    const now = T0 + 10 * MIN

    it('has no talk share, no monologue and no pace cue', () => {
      const s = coachStep(initialCoachState(), input({ lines: youOnly, nowMs: now, farSideHeard: false }))
      expect(s.farSideHeard).toBe(false)
      expect(s.youShare).toBeNull()
      expect(s.monologueMs).toBe(0)
      expect(s.arbiter.visible?.type).not.toBe('pace')
      expect(s.arbiter.queue).toEqual([])
    })

    it('keeps the same pace behaviour when the far side is heard', () => {
      const s = coachStep(initialCoachState(), input({ lines: youOnly, nowMs: now, farSideHeard: true }))
      expect(s.farSideHeard).toBe(true)
      expect(s.youShare).toBe(1)
      expect(s.monologueMs).toBeGreaterThan(0)
      expect(s.arbiter.visible?.type).toBe('pace')
    })

    it('still reads commitments and clarity while the far side is not heard', () => {
      const lines = [line('you', T0 + 1_000, "I'll send you the deck tomorrow")]
      const s = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 2_000, farSideHeard: false }))
      expect(s.captures).toHaveLength(1)
      expect(s.arbiter.visible?.type).toBe('commitment')
    })
  })

  it('(d) captures a commitment once, even when the same lines are stepped again', () => {
    const lines = [line('you', T0 + 1_000, "I'll send you the deck tomorrow")]
    const once = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 2_000 }))
    const twice = coachStep(once, input({ lines, nowMs: T0 + 3_000 }))
    expect(twice.captures).toEqual([
      { kind: 'commitment', text: "I'll send you the deck tomorrow", t: T0 + 1_000, by: 'you', source: 'local' }
    ])
    expect(once.arbiter.visible?.type).toBe('commitment')
    expect(once.arbiter.visible?.chip).toBe('Pin a date')
    expect(once.arbiter.visible?.say).toBe('When do you need that from me?')
    expect(once.arbiter.visible?.why).toBe("You promised: I'll send you the deck tomorrow")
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
    expect(early.arbiter.visible?.type).not.toBe('discovery')
    expect(early.arbiter.queue).toEqual([])
    const later = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 16 * MIN }))
    expect(later.arbiter.visible?.key).toBe('discovery:impact')
    expect(later.arbiter.visible?.item).toBe('impact')
    expect(later.arbiter.visible?.chip).toBe('Go deeper')
    expect(later.arbiter.visible?.say).toBe('How many hours a week does this take?')
    expect(later.arbiter.visible?.why).toBe('No number yet.')
  })

  it('never cues an item the coach cannot detect, and gentle shows nothing, not discovery', () => {
    const lines = [line('them', T0 + 1_000, 'it takes 6 hours a week by Friday')]
    const s = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 20 * MIN }))
    expect(s.arbiter.visible?.key).toBe('discovery:nextStep')
    const calm = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 20 * MIN, intensity: 'calm' }))
    expect(calm.arbiter.visible).toBeNull()
  })

  it.each(['calm', 'standard', 'hard'] as const)('%s never fills silence with a ready-made line', (intensity) => {
    const hello = [line('them', T0 + 500, 'hello there')]
    const s = coachStep(initialCoachState(), input({ lines: hello, nowMs: T0 + 5 * MIN, intensity }))
    expect(s.arbiter.visible).toBeNull()
  })

  it('offers no checklist question outside sales and cold calls', () => {
    const hello = [line('them', T0 + 500, 'hello there')]
    const meeting = { ...input({ lines: hello, nowMs: T0 + 20 * MIN }), ...{ mode: 'meeting' } }
    expect(coachStep(initialCoachState(), meeting).arbiter.visible).toBeNull()
  })

  it.each([
    "I'll send the kickoff invite this afternoon",
    "I'll send the figures tomorrow morning",
    "I'll send the deck on Friday",
    'Je vous envoie le compte rendu demain'
  ])('asks for no date when one was said: %s', (text) => {
    const s = coachStep(initialCoachState(), input({ lines: [line('you', T0 + 1_000, text)], nowMs: T0 + 2_000 }))
    expect(s.arbiter.visible?.type).not.toBe('commitment')
    expect(s.arbiter.queue.some((c) => c.type === 'commitment')).toBe(false)
  })

  it('writes its own cues in French on a French call', () => {
    const texts = ["Alors voici la première partie de notre projet", 'et ensuite la deuxième partie pour vous',
      'puis la troisième partie avec les équipes', 'et enfin la quatrième partie dans le détail']
    const lines = [0, 30_000, 60_000, 95_000].map((at, i) => line('you', T0 + at, texts[i]))
    const s = coachStep(initialCoachState(), input({ lines, nowMs: T0 + 100_000 }))
    expect(s.arbiter.visible?.say).toMatch(/vous|votre/i)
  })

  it('(g) cues the close with the timed copy five minutes before the planned end, unless a next step exists', () => {
    const plannedEndMs = T0 + 30 * MIN
    const lines = [line('them', T0 + 1_000, 'hello there')]
    const s = coachStep(initialCoachState(), input({ lines, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(s.arbiter.visible?.type).toBe('close')
    expect(s.arbiter.visible?.item).toBe('nextStep')
    expect(s.arbiter.visible?.chip).toBe('Wrap up')
    expect(s.arbiter.visible?.say).toBe('Before we wrap up, who does what, and by when?')
    expect(s.arbiter.visible?.why).toBe('Five minutes left, no next step yet.')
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
    expect(s.arbiter.visible?.item).toBe('nextStep')
    expect(s.arbiter.visible?.say).toBe('Before we wrap up, who does what, and by when?')
    expect(s.arbiter.visible?.why).toBe('The call is wrapping up, no next step yet.')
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
    expect(late.arbiter.visible?.say).toBe('What is your take on this?')
    expect(late.arbiter.visible?.why).toBe('You are doing most of the talking.')
  })
})

describe('model results', () => {
  const tick = (item: VerifiedAnalysis['checklist'][number]['item']): VerifiedAnalysis['checklist'][number] => ({
    item,
    t: T0 + 1_000,
    quote: 'a quote from a line'
  })
  const analysis = (over: Partial<VerifiedAnalysis> = {}): VerifiedAnalysis => ({
    checklist: [],
    captures: [],
    ...over
  })
  const pain = {
    kind: 'pain' as const,
    text: 'Reporting takes two days',
    t: T0 + 1_000,
    by: null,
    source: 'model' as const
  }

  it('ticks a verified item, opens the model items and marks the model available', () => {
    const s = applyAnalysis(initialCoachState(), analysis({ checklist: [tick('pain')] }), T0)
    expect(s.checklist.pain).toBe('done')
    expect(s.checklist.tools).toBe('open')
    expect(s.checklist.context).toBe('open')
    expect(s.checklist.stakeholders).toBe('open')
    expect(s.modelAvailable).toBe(true)
    expect(s.modelAttempted).toBe(true)
  })

  it('stores the same capture once, however often it comes back', () => {
    const once = applyAnalysis(initialCoachState(), analysis({ captures: [pain] }), T0)
    const twice = applyAnalysis(once, analysis({ captures: [{ ...pain, text: ' reporting takes  two days. ' }] }), T0)
    expect(twice.captures).toEqual([pain])
  })

  it('does not store a model commitment that a local one already holds for the same line', () => {
    const local = { kind: 'commitment' as const, text: 'I will send it', t: T0 + 2_000, by: 'you' as const }
    const state = { ...initialCoachState(), captures: [{ ...local, source: 'local' as const }] }
    const next = applyAnalysis(
      state,
      analysis({ captures: [{ ...local, text: 'Send the file', source: 'model' }] }),
      T0
    )
    expect(next.captures).toHaveLength(1)
  })

  it('sends the model items back to unknown when the model goes away, keeping what was ticked', () => {
    const on = applyAnalysis(initialCoachState(), analysis({ checklist: [tick('pain')] }), T0)
    const off = markModelUnavailable(on)
    expect(off.checklist.tools).toBe('unknown')
    expect(off.checklist.context).toBe('unknown')
    expect(off.checklist.pain).toBe('done')
    expect(off.checklist.impact).toBe('open')
    expect(off.modelAvailable).toBe(false)
    expect(off.modelAttempted).toBe(true)
  })

  it('offers a discovery cue for an open model item, and none once the model is unavailable', () => {
    const ticked = analysis({
      checklist: (['context', 'pain', 'impact', 'timeline', 'nextStep'] as const).map(tick)
    })
    const on = applyAnalysis(initialCoachState(), ticked, T0)
    const at20 = (s: typeof on) => coachStep(s, input({ nowMs: T0 + 20 * MIN })).arbiter.visible
    expect(at20(on)?.key).toBe('discovery:tools')
    expect(at20(markModelUnavailable(on))).toBeNull()
  })

  it('a next step ticked by the model suppresses the close cue', () => {
    const planned = { plannedEndMs: T0 + 30 * MIN, nowMs: T0 + 26 * MIN }
    expect(coachStep(initialCoachState(), input(planned)).arbiter.visible?.type).toBe('close')
    const ticked = applyAnalysis(initialCoachState(), analysis({ checklist: [tick('nextStep')] }), T0)
    const s = coachStep(ticked, input(planned))
    expect(s.arbiter.visible?.type).not.toBe('close')
    expect(s.arbiter.queue.some((c) => c.type === 'close')).toBe(false)
  })

  it('keeps the model state across a step', () => {
    const on = applyAnalysis(initialCoachState(), analysis({ checklist: [tick('pain')] }), T0)
    const s = coachStep(on, input({ nowMs: T0 + 1_000 }))
    expect(s.modelAvailable).toBe(true)
    expect(s.modelAttempted).toBe(true)
    expect(s.checklist.pain).toBe('done')
  })

  it('offers a model commitment once, and holds it for quiet or a level that does not show it', () => {
    const commit = {
      kind: 'commitment' as const,
      text: 'Send the pricing note',
      t: T0 + 2_000,
      by: 'you' as const,
      source: 'model' as const
    }
    const offer = { intensity: 'standard' as const, quiet: false }
    const shown = applyAnalysis(initialCoachState(), analysis({ captures: [commit] }), T0, offer)
    expect(shown.captures).toEqual([commit])
    expect(shown.arbiter.visible?.type).toBe('commitment')
    expect(shown.arbiter.visible?.key).toBe(`commit:${commit.t}`)
    const again = applyAnalysis(shown, analysis({ captures: [commit] }), T0 + 1_000, offer)
    expect(again.captures).toHaveLength(1)
    expect(again.arbiter.queue.filter((c) => c.type === 'commitment')).toEqual([])
    const held = applyAnalysis(initialCoachState(), analysis({ captures: [commit] }), T0, { ...offer, quiet: true })
    expect(held.arbiter.visible).toBeNull()
    expect(held.arbiter.queue.some((c) => c.key === `commit:${commit.t}`)).toBe(true)
    const calm = applyAnalysis(initialCoachState(), analysis({ captures: [commit] }), T0, {
      intensity: 'calm',
      quiet: false
    })
    expect(calm.arbiter.visible?.type).not.toBe('commitment')
    expect(calm.arbiter.queue.some((c) => c.type === 'commitment')).toBe(false)
    const local = { ...commit, text: 'I will send it', source: 'local' as const }
    const dup = applyAnalysis(
      { ...initialCoachState(), captures: [local] },
      analysis({ captures: [{ ...commit, text: 'Send the file' }] }),
      T0,
      offer
    )
    expect(dup.captures).toEqual([local])
    expect(dup.arbiter.visible?.type).not.toBe('commitment')
    const unnamed = applyAnalysis(
      initialCoachState(),
      analysis({ captures: [{ ...commit, by: null }] }),
      T0,
      offer
    )
    const theirs = { ...commit, by: 'them' as const, t: T0 + 3_000 }
    const fromThem = applyAnalysis(initialCoachState(), analysis({ captures: [theirs] }), T0, offer)
    expect(fromThem.arbiter.visible?.key).toBe(`commit:${theirs.t}`)
    expect(fromThem.arbiter.visible?.say).toBe('When could you get that to me?')
  })

  it('recaps undated promises when the close window opens, and skips dated ones', () => {
    const plannedEndMs = T0 + 30 * MIN
    const undated = [line('you', T0 + 1_000, "I'll send the deck")]
    const s = coachStep(initialCoachState(), input({ lines: undated, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(s.arbiter.visible?.type).toBe('recap')
    expect(s.arbiter.visible?.say).toMatch(/1 open promise|One open promise/)
    expect((s.arbiter.visible?.say.length ?? 99) <= 90).toBe(true)
    expect(s.arbiter.visible?.why.length ?? 99).toBeLessThanOrEqual(90)
    const again = coachStep(s, input({ lines: undated, plannedEndMs, nowMs: T0 + 27 * MIN }))
    expect(again.arbiter.queue.filter((c) => c.key === 'recap:undated')).toEqual([])
    const dated = [line('you', T0 + 1_000, "I'll send the offer by Friday")]
    const quiet = coachStep(initialCoachState(), input({ lines: dated, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(quiet.arbiter.visible?.type).not.toBe('recap')
    expect(quiet.arbiter.queue.some((c) => c.type === 'recap')).toBe(false)
    const seen = initialCoachState()
    seen.arbiter.seenKeys = ['recap:model']
    const held = coachStep(seen, input({ lines: undated, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(held.arbiter.visible?.type).not.toBe('recap')
    expect(held.arbiter.queue.some((c) => c.type === 'recap')).toBe(false)
    const modelKey = initialCoachState()
    modelKey.arbiter.seenKeys = ['insight:recap:42']
    const blocked = coachStep(modelKey, input({ lines: undated, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(blocked.arbiter.visible?.type).not.toBe('recap')
    expect(blocked.arbiter.queue.some((c) => c.type === 'recap')).toBe(false)
    const two = [
      line('you', T0 + 1_000, "I'll send the deck"),
      line('them', T0 + 2_000, "I'll share the notes")
    ]
    const pair = coachStep(initialCoachState(), input({ lines: two, plannedEndMs, nowMs: T0 + 26 * MIN }))
    expect(pair.arbiter.visible?.say).toBe('2 open promises still have no date.')
    expect(pair.arbiter.visible?.say.length ?? 99).toBeLessThanOrEqual(90)
  })
})

describe('coachHold', () => {
  it('forwards a hold to the arbiter and clears it when the coach is off', () => {
    const shown = coachStep(initialCoachState(), input({ lines: monologue, nowMs: T0 + 100_000 }))
    expect(shown.arbiter.visible?.type).toBe('pace')
    const held = coachHold(shown, true, T0 + 101_000, 'standard')
    expect(held.arbiter.pausedAtMs).toBe(T0 + 101_000)
    expect(held.arbiter.visible?.key).toBe(shown.arbiter.visible?.key)
    const resumed = coachHold(held, false, T0 + 104_000, 'standard')
    expect(resumed.arbiter.pausedAtMs).toBeNull()
    expect(resumed.arbiter.shownAtMs).toBe((shown.arbiter.shownAtMs ?? 0) + 3_000)
    const off = coachStep(held, input({ lines: monologue, nowMs: T0 + 102_000, enabled: false }))
    expect(off.status).toBe('off')
    expect(off.arbiter.visible).toBeNull()
    expect(off.arbiter.pausedAtMs).toBeNull()
    expect(coachHold(off, true, T0 + 103_000, 'standard').arbiter.pausedAtMs).toBeNull()
  })
})

