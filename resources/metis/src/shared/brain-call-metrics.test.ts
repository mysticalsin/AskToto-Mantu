import { describe, expect, it } from 'vitest'
import { computeCallMetrics, countQuestions, nextStepFrom, parseTurns } from './brain-call-metrics'

const none = { next_step_agreed: false, next_step_dated: false, next_step_source: 'none' as const }
const line = (clock: string, label: string, text: string) => `**[${clock}] ${label}:** ${text}`

const CALL = [
  line('10:00:00', 'You', 'Thanks for joining. What does your current process look like?'),
  line('10:00:20', 'Them (Dana)', 'We use three tools and it is slow. Reports take two days to produce.'),
  line('10:00:50', 'You', 'Do you have a budget for this quarter? How many people are affected?'),
  line('10:01:10', 'Them (Dana)', 'About forty people. Budget is not fixed yet but it is being discussed'),
  line('10:01:11', 'You', 'Let me tell you everything our platform does. It has dashboards. It has workflows.'),
  line('10:01:50', 'You', 'And it also integrates with many systems. We have a long list of connectors.'),
  line('10:02:30', 'You', 'Our customers love the reporting module and the audit trail.'),
  line('10:03:00', 'Them (Dana)', 'Interesting. Send me something.'),
  '_[conversation switches to French]_',
  line('10:03:10', 'Speaker', 'background noise words here')
].join('\n\n')

describe('parseTurns', () => {
  it('reads sides from the saved transcript labels and skips non-utterance lines', () => {
    const turns = parseTurns(CALL)
    expect(turns.map((t) => t.side)).toEqual(['you', 'them', 'you', 'them', 'you', 'you', 'you', 'them', 'unknown'])
    expect(turns[0].t).toBe(36000)
    expect(parseTurns('# Heading\nplain text')).toEqual([])
  })

  it('rolls the clock over midnight', () => {
    const turns = parseTurns([line('23:59:50', 'You', 'late'), line('00:00:10', 'Them', 'later')].join('\n'))
    expect((turns[1].t ?? 0) - (turns[0].t ?? 0)).toBe(20)
  })
})

describe('computeCallMetrics', () => {
  const m = computeCallMetrics(CALL, none)

  it('computes the talk ratio from words of the attributed sides only', () => {
    expect(m).not.toBeNull()
    const turns = parseTurns(CALL)
    const you = turns.filter((t) => t.side === 'you').reduce((n, t) => n + t.words, 0)
    const them = turns.filter((t) => t.side === 'them').reduce((n, t) => n + t.words, 0)
    expect(m!.words_you).toBe(you)
    expect(m!.words_others).toBe(them)
    expect(m!.talk_ratio_you).toBeCloseTo(you / (you + them), 2)
    expect(m!.unattributed_share).toBeCloseTo(1 / 9, 2)
  })

  it('counts the questions the user asked and the clearly open ones', () => {
    expect(m!.questions_you).toBe(3)
    expect(m!.open_questions_you).toBe(2) // "What does...", "How many..."; "Do you have..." is closed
  })

  it('finds the longest uninterrupted run of the user and its duration', () => {
    // three consecutive You lines from 10:01:11 until Dana speaks at 10:03:00
    expect(m!.longest_monologue_you_seconds).toBe(109)
    expect(m!.longest_monologue_you_words).toBeGreaterThan(30)
  })

  it('counts a turn change inside 2 seconds that cut the previous line off', () => {
    // Dana's line 10:01:10 has no closing punctuation and You answers at 10:01:11
    expect(m!.interruptions_by_you).toBe(1)
    expect(m!.interruptions_of_you).toBe(0)
  })

  it('ignores lines without a parsable clock', () => {
    const noClock = computeCallMetrics('**[x] You:** hello there friend how are you\n\n**[x] Them:** fine', none)
    expect(noClock).toBeNull() // no parsable utterances at all
  })

  it('returns null talk ratio when nothing is attributed', () => {
    const only = computeCallMetrics(line('10:00:00', 'Speaker', 'some words spoken here'), none)
    expect(only?.talk_ratio_you).toBeNull()
    expect(only?.unattributed_share).toBe(1)
  })

  it('returns null for text with no utterance lines', () => {
    expect(computeCallMetrics('just notes', none)).toBeNull()
  })
})

describe('countQuestions', () => {
  it.each([
    ['What is the timeline?', 1, 1],
    ['So how does approval work?', 1, 1],
    ['Comment décidez-vous ?', 1, 1],
    ['Como vocês decidem?', 1, 1],
    ['Is that right? Can you confirm?', 2, 0],
    ['Tell me about it. That works.', 0, 0]
  ])('%s', (text, total, open) => {
    expect(countQuestions([text])).toEqual({ total, open })
  })
})

describe('nextStepFrom', () => {
  const run = (status: string) => ({ status })
  const step = (over: Record<string, unknown>) => ({
    step: 's',
    owner: 'both' as const,
    date: '',
    agreed: true,
    quote: 'q',
    ...over
  })

  it('uses the second pass when it produced steps', () => {
    const r = nextStepFrom({ run: run('complete'), next_steps: [step({ date: 'Friday' })] }, [])
    expect(r).toEqual({ next_step_agreed: true, next_step_dated: true, next_step_source: 'pass' })
  })

  it('an unagreed step does not count', () => {
    const r = nextStepFrom({ run: run('lean'), next_steps: [step({ agreed: false, date: 'Friday' })] }, [
      { due_hint: 'Friday' }
    ])
    expect(r.next_step_agreed).toBe(false)
  })

  it('falls back to commitments when the pass did not run, and to none without any', () => {
    expect(nextStepFrom(undefined, [{ due_hint: 'by Friday' }])).toEqual({
      next_step_agreed: true,
      next_step_dated: true,
      next_step_source: 'commitments'
    })
    expect(nextStepFrom({ run: run('skipped_no_provider'), next_steps: [] }, [])).toEqual(none)
  })
})
