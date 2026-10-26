import { describe, expect, it } from 'vitest'
import { computeMetrics, countQuestions, countWords } from './metrics'
import type { TranscriptChunk } from '../core/types'

const seg = (seq: number, speaker: string, startMs: number, endMs: number, text: string): TranscriptChunk => ({
  seq,
  speaker,
  startMs,
  endMs,
  text
})

describe('metrics', () => {
  it('counts words and questions', () => {
    expect(countWords('  Hello, world — 42 times ... ')).toBe(4)
    expect(countQuestions('Is it ready? Yes. Are you sure? ok')).toBe(2)
    expect(countQuestions('¿Listo? Sí.')).toBe(1)
    expect(countQuestions('?')).toBe(0)
    expect(countQuestions('No questions here.')).toBe(0)
  })

  it('computes talk ratio, pace, questions and the longest monologue', () => {
    const m = computeMetrics([
      seg(0, 'Ada', 0, 30_000, 'one two three four five six'), // 6 words in 30 s
      seg(1, 'Ada', 31_000, 61_000, 'seven eight? nine'), // joins the monologue (gap 1 s)
      seg(2, 'Ben', 62_000, 92_000, 'a b c d e f g h i j k l m n o p q r s t'), // 20 words
      seg(3, 'Ada', 100_000, 110_000, 'ten') // gap too large: new monologue
    ])
    expect(m.totalSpeakingMs).toBe(100_000)
    const ada = m.speakers.find((s) => s.speaker === 'Ada')
    const ben = m.speakers.find((s) => s.speaker === 'Ben')
    expect(ada).toMatchObject({ speakingMs: 70_000, talkRatio: 0.7, words: 10, questions: 1 })
    expect(ada?.paceWpm).toBeCloseTo(8.6, 1)
    expect(ben).toMatchObject({ talkRatio: 0.3, words: 20, paceWpm: 40 })
    expect(m.speakers[0].speaker).toBe('Ada')
    expect(m.questions).toBe(1)
    expect(m.longestMonologue).toEqual({ speaker: 'Ada', ms: 61_000 })
    expect(m.overallPaceWpm).toBeCloseTo(18, 1)
  })

  it('handles an empty meeting and unknown speakers', () => {
    expect(computeMetrics([])).toEqual({
      totalSpeakingMs: 0,
      speakers: [],
      overallPaceWpm: 0,
      questions: 0,
      longestMonologue: null
    })
    const m = computeMetrics([{ seq: 0, speaker: null, startMs: 0, endMs: 1000, text: 'hi' }])
    expect(m.speakers[0].speaker).toBe('Unknown')
  })
})
