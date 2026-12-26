import { describe, expect, it } from 'vitest'
import type { IntelBrief } from './company-intel'
import {
  SIMULATOR_BEATS,
  SIMULATOR_BUYER_LINE,
  SIMULATOR_DURATION_MS,
  createSimulatorSteps,
  currentSimulatorStep,
  initialSimulatorState,
  nextBeatDelayMs,
  reduceSimulator
} from './simulator'

const BANNED_AI_WORDS =
  /\b(?:delve|landscape|pivotal|crucial|leverage|streamline|empower|foster|robust|cutting-edge|holistic|synergy|paradigm)\b/i

describe('live coach simulator', () => {
  it('defines three timed beats spanning the 10-second preview window', () => {
    expect(SIMULATOR_BEATS.map((b) => [b.id, b.atMs])).toEqual([
      ['reflex', 0],
      ['objection-cue', 1_600],
      ['intel-cue', 5_500]
    ])
    expect(SIMULATOR_DURATION_MS).toBe(10_000)
  })

  it('creates beat 0 reflex, beat 1 urgent objection cue, and beat 2 verified media intel cue', () => {
    const steps = createSimulatorSteps()
    expect(steps).toHaveLength(3)

    const [beat0, beat1, beat2] = steps
    expect(beat0.id).toBe('reflex')
    expect(beat0.atMs).toBe(0)
    expect(beat0.transcriptLine).toBe(SIMULATOR_BUYER_LINE)
    expect(beat0.reflex?.kind).toBe('pricing')
    expect(beat0.cue).toBeNull()

    expect(beat1.id).toBe('objection-cue')
    expect(beat1.atMs).toBe(1_600)
    expect(beat1.reflex).toBeNull()
    expect(beat1.cue?.type).toBe('objection')
    expect(beat1.cue?.chip).toBe('Counter')
    expect(beat1.cue?.citation).toBe('Live Coach')

    expect(beat2.id).toBe('intel-cue')
    expect(beat2.atMs).toBe(5_500)
    expect(beat2.reflex).toBeNull()
    expect(beat2.cue?.type).toBe('context')
    expect(beat2.cue?.key).toBe('intel:preview')
    expect(beat2.cue?.chip).toBe('Media Intel')
    expect(beat2.cue?.citation).toBe('Reuters, 8 Dec')
  })

  it('uses a real IntelBrief bullet for beat 2 when provided', () => {
    const brief: IntelBrief = {
      company: 'Airbus',
      generatedAtMs: 1_700_000_000_000,
      bullets: [
        {
          text: 'Airbus opens new European AI engineering hub in Toulouse.',
          tip: 'Ask how internal teams plan to staff delivery in Q1.',
          sourceId: 'gdelt-news',
          sourceName: 'BBC',
          date: '2026-12-08',
          url: 'https://www.bbc.com/news/airbus-hub'
        }
      ]
    }

    const steps = createSimulatorSteps(brief)
    const intel = steps[2].cue
    expect(intel?.type).toBe('context')
    expect(intel?.key).toBe('intel:preview')
    expect(intel?.chip).toBe('Media Intel')
    expect(intel?.citation).toBe('BBC, 8 Dec')
    expect(intel?.say).toBe('Airbus opens new European AI engineering hub in Toulouse.')
    expect(intel?.why).toContain('BBC, 8 Dec')
    expect(intel?.why).toContain('Ask how internal teams plan to staff delivery in Q1.')
  })

  it('walks through idle -> running -> done via start, advance, done-cue, skip-cue, and reset', () => {
    const idle = initialSimulatorState()
    expect(idle.phase).toBe('idle')
    expect(currentSimulatorStep(idle)).toBeNull()
    expect(nextBeatDelayMs(idle)).toBeNull()

    // Advance/done/skip are no-ops while idle.
    expect(reduceSimulator(idle, { type: 'advance' })).toBe(idle)
    expect(reduceSimulator(idle, { type: 'done-cue' })).toBe(idle)
    expect(reduceSimulator(idle, { type: 'skip-cue' })).toBe(idle)

    // Start enters beat 0 (reflex).
    const s0 = reduceSimulator(idle, { type: 'start' })
    expect(s0.phase).toBe('running')
    expect(s0.beatIndex).toBe(0)
    expect(currentSimulatorStep(s0)?.id).toBe('reflex')
    expect(nextBeatDelayMs(s0)).toBe(1_600)

    // done-cue/skip-cue ignore reflex beat (no cue yet).
    expect(reduceSimulator(s0, { type: 'done-cue' })).toBe(s0)
    expect(reduceSimulator(s0, { type: 'skip-cue' })).toBe(s0)

    // Advance enters beat 1 (objection-cue).
    const s1 = reduceSimulator(s0, { type: 'advance' })
    expect(s1.beatIndex).toBe(1)
    expect(currentSimulatorStep(s1)?.id).toBe('objection-cue')
    expect(nextBeatDelayMs(s1)).toBe(3_900)

    // done-cue records usedCount and enters beat 2 (intel-cue).
    const s2 = reduceSimulator(s1, { type: 'done-cue' })
    expect(s2.beatIndex).toBe(2)
    expect(s2.usedCount).toBe(1)
    expect(s2.skippedCount).toBe(0)
    expect(currentSimulatorStep(s2)?.id).toBe('intel-cue')
    expect(nextBeatDelayMs(s2)).toBe(4_500)

    // skip-cue on final beat finishes preview.
    const done = reduceSimulator(s2, { type: 'skip-cue' })
    expect(done.phase).toBe('done')
    expect(done.usedCount).toBe(1)
    expect(done.skippedCount).toBe(1)
    expect(currentSimulatorStep(done)).toBeNull()
    expect(nextBeatDelayMs(done)).toBeNull()

    // Reset returns to idle with zeroed counters.
    const reset = reduceSimulator(done, { type: 'reset' })
    expect(reset.phase).toBe('idle')
    expect(reset.beatIndex).toBe(0)
    expect(reset.usedCount).toBe(0)
    expect(reset.skippedCount).toBe(0)
  })

  it('contains zero em dashes, en dashes, or banned AI words across all preview strings', () => {
    const steps = createSimulatorSteps()
    const texts = [
      SIMULATOR_BUYER_LINE,
      ...SIMULATOR_BEATS.map((b) => b.label),
      ...steps.flatMap((s) => [
        s.transcriptLine,
        s.reflex?.label ?? '',
        s.cue?.chip ?? '',
        s.cue?.say ?? '',
        s.cue?.why ?? '',
        s.cue?.citation ?? ''
      ])
    ]
    for (const text of texts) {
      expect(text, text).not.toMatch(/[\u2014\u2013]/)
      expect(text, text).not.toMatch(BANNED_AI_WORDS)
    }
  })
})
