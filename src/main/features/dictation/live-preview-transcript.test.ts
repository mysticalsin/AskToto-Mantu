import { describe, expect, it } from 'vitest'
import {
  INITIAL_PREVIEW_DELAY_MS,
  LivePreviewTranscript,
  PREVIEW_WINDOW_SAMPLES,
  computeNextPreviewDelayMs,
  groupSubwordTokens
} from './live-preview-transcript'

describe('LivePreviewTranscript (C2)', () => {
  it('enforces the 10% CPU duty cycle and exposes timing constants', () => {
    expect(INITIAL_PREVIEW_DELAY_MS).toBe(1_000)
    expect(PREVIEW_WINDOW_SAMPLES).toBe(96_000)
    expect(computeNextPreviewDelayMs(0)).toBe(2_000)
    expect(computeNextPreviewDelayMs(150)).toBe(2_000)
    expect(computeNextPreviewDelayMs(222)).toBe(2_000)
    expect(computeNextPreviewDelayMs(300)).toBe(2_700)
    expect(computeNextPreviewDelayMs(550)).toBe(4_950)
    expect(computeNextPreviewDelayMs(-50)).toBe(2_000)
    expect(computeNextPreviewDelayMs(Number.NaN)).toBe(2_000)
  })

  it('groups SentencePiece, BPE leading-space, and WordPiece subword tokens into whole words', () => {
    const sp = groupSubwordTokens([
      { text: '\u2581trans', start: 0.1, end: 0.25 },
      { text: 'cription', start: 0.25, end: 0.5 },
      { text: '\u2581works', start: 0.6, end: 0.9 },
      { text: '.', start: 0.9, end: 0.92 }
    ])
    expect(sp).toEqual([
      { text: 'transcription', start: 0.1, end: 0.5 },
      { text: 'works.', start: 0.6, end: 0.92 }
    ])

    const bpe = groupSubwordTokens([
      { text: ' docu', start: 0.2, end: 0.4 },
      { text: 'mentation', start: 0.4, end: 0.8 },
      { text: ' ready', start: 1.0, end: 1.3 }
    ])
    expect(bpe).toEqual([
      { text: 'documentation', start: 0.2, end: 0.8 },
      { text: 'ready', start: 1.0, end: 1.3 }
    ])

    const wp = groupSubwordTokens([
      { text: 'auto', start: 0.0, end: 0.2 },
      { text: '##matic', start: 0.2, end: 0.45 }
    ])
    expect(wp).toEqual([{ text: 'automatic', start: 0.0, end: 0.45 }])
  })

  it('promotes words before windowStartSec into confirmed and filters pending without flicker', () => {
    const transcript = new LivePreviewTranscript()

    // Window 1: [0.0s .. 6.0s]
    const s1 = transcript.update(0.0, [
      { text: 'We', start: 0.2, end: 0.4 },
      { text: 'will', start: 0.5, end: 0.7 },
      { text: 'review', start: 1.1, end: 1.5 },
      { text: 'the', start: 1.6, end: 1.8 },
      { text: 'deck', start: 2.1, end: 2.5 }
    ])
    expect(s1.confirmed).toBe('')
    expect(s1.confirmedThrough).toBe(0)
    expect(s1.text).toBe('We will review the deck')

    // Window 2 rolls forward to start at 1.0s: "We" (0.2) and "will" (0.5) promote into confirmed
    const s2 = transcript.update(1.0, [
      { text: 'will', start: 0.5, end: 0.7 },
      { text: 'review', start: 1.1, end: 1.5 },
      { text: 'the', start: 1.6, end: 1.8 },
      { text: 'budget', start: 2.1, end: 2.6 },
      { text: 'today', start: 2.7, end: 3.1 }
    ])
    expect(s2.confirmed).toBe('We will')
    expect(s2.confirmedThrough).toBe(1.0)
    expect(s2.pending.map((w) => w.text)).toEqual(['review', 'the', 'budget', 'today'])
    expect(s2.text).toBe('We will review the budget today')

    // Window 3 rolls forward to start at 2.0s: "review" (1.1) and "the" (1.6) promote into confirmed
    const s3 = transcript.update(2.0, [
      { text: 'budget', start: 2.1, end: 2.6 },
      { text: 'today', start: 2.7, end: 3.1 },
      { text: 'please', start: 3.3, end: 3.7 }
    ])
    expect(s3.confirmed).toBe('We will review the')
    expect(s3.confirmedThrough).toBe(2.0)
    expect(s3.text).toBe('We will review the budget today please')
  })

  it('ignores empty or silence-marker hypotheses without wiping displayed text', () => {
    const transcript = new LivePreviewTranscript()
    transcript.update(0, [
      { text: 'Hold', start: 0.1, end: 0.3 },
      { text: 'steady', start: 0.4, end: 0.7 }
    ])

    const afterEmpty = transcript.update(0.5, [])
    expect(afterEmpty.text).toBe('Hold steady')

    const afterSilence = transcript.update(1.0, [
      { text: '[BLANK_AUDIO]', start: 1.0, end: 1.5 },
      { text: '<|nospeech|>', start: 1.5, end: 2.0 },
      { text: '   ', start: 2.0, end: 2.1 }
    ])
    expect(afterSilence.text).toBe('Hold steady')
    expect(transcript.finalize()).toBe('Hold steady')

    transcript.reset()
    expect(transcript.text).toBe('')
    expect(transcript.confirmedThrough).toBe(0)
  })
})
