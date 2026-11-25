import { describe, expect, it } from 'vitest'
import {
  buildWhisperDecoderInputIds,
  buildWhisperInitialPrompt,
  normalizeAsrVocabulary,
  stripWhisperPromptPrefix
} from './asr-vocabulary'

describe('normalizeAsrVocabulary', () => {
  it('trims, collapses whitespace, drops control chars and short/overlong entries, and deduplicates preferring richer spelling', () => {
    const out = normalizeAsrVocabulary([
      '  ',
      'a',
      'metis',
      'Métis',
      '  Azure   DevOps ',
      'azure devops',
      'Q4',
      'bad\u0007term',
      'x'.repeat(65),
      'Mantu'
    ])
    expect(out).toEqual(['Métis', 'Azure DevOps', 'Q4', 'badterm', 'Mantu'])
  })

  it('caps the list at maxTerms preserving priority order', () => {
    const out = normalizeAsrVocabulary(['Alpha', 'Bravo', 'Charlie', 'Delta'], 2)
    expect(out).toEqual(['Alpha', 'Bravo'])
  })
})

describe('buildWhisperInitialPrompt', () => {
  it('joins normalized terms up to the character budget without splitting a term mid-word', () => {
    expect(buildWhisperInitialPrompt(['Métis', 'Mantu', 'Azure DevOps'], 18)).toBe('Métis, Mantu')
    expect(buildWhisperInitialPrompt([])).toBe('')
  })
})

describe('stripWhisperPromptPrefix', () => {
  it('removes the echoed prompt prefix while keeping the spoken transcript intact', () => {
    const prompt = 'Métis, Mantu, Azure DevOps, Q4'
    expect(
      stripWhisperPromptPrefix(
        'Métis, Mantu, Azure DevOps, Q4 Let us review the Q4 pipeline for Mantu.',
        prompt
      )
    ).toBe('Let us review the Q4 pipeline for Mantu.')
  })

  it('handles minor punctuation or spacing drift around the prompt boundary', () => {
    const prompt = 'Métis, Mantu, Azure DevOps'
    expect(stripWhisperPromptPrefix('Metis, Mantu, Azure DevOps.  Bonjour Mantu.', prompt)).toBe('Bonjour Mantu.')
  })

  it('returns empty string when output only echoes the prompt', () => {
    const prompt = 'Métis, Mantu, Azure DevOps'
    expect(stripWhisperPromptPrefix('Métis, Mantu, Azure DevOps.', prompt)).toBe('')
  })

  it('never strips text that does not begin with the prompt', () => {
    const prompt = 'Métis, Mantu'
    expect(stripWhisperPromptPrefix('We talked about Métis, Mantu yesterday.', prompt)).toBe(
      'We talked about Métis, Mantu yesterday.'
    )
  })
})

describe('buildWhisperDecoderInputIds', () => {
  function fakePipeline(opts: { withRetrieve?: boolean } = {}) {
    const gc = {
      decoder_start_token_id: 50258,
      no_timestamps_token_id: 50363,
      is_multilingual: true,
      lang_to_id: { '<|en|>': 50259, '<|fr|>': 50265, '<|pt|>': 50267, '<|es|>': 50262 },
      task_to_id: { transcribe: 50359, translate: 50358 }
    }
    return {
      tokenizer: {
        model: { tokens_to_ids: new Map([['<|startofprev|>', 50361]]) },
        encode: (text: string) => text.split(/\s+/).map((_, i) => 100 + i)
      },
      model: {
        generation_config: gc,
        ...(opts.withRetrieve
          ? {
              _retrieve_init_tokens: (cfg: { language?: string; task?: string }) => {
                const map: Record<string, number> = { english: 50259, french: 50265, portuguese: 50267, spanish: 50262 }
                const langId = map[String(cfg.language ?? '').toLowerCase()]
                return langId ? [50258, langId, 50359, 50363] : [50258, 50259, 50359, 50363]
              }
            }
          : {})
      }
    }
  }

  it('prepends <|startofprev|> and encoded prompt tokens before the pinned Whisper init tokens', () => {
    const ids = buildWhisperDecoderInputIds(fakePipeline({ withRetrieve: true }), 'Métis, Mantu', 'french', 'transcribe')
    expect(ids).toEqual([50361, 100, 101, 50258, 50265, 50359, 50363])
  })

  it('returns null when un-pinned (no language), when prompt is empty, or when model metadata is absent', () => {
    const pipe = fakePipeline({ withRetrieve: true })
    expect(buildWhisperDecoderInputIds(pipe, 'Métis, Mantu', undefined, 'transcribe')).toBeNull()
    expect(buildWhisperDecoderInputIds(pipe, '', 'english', 'transcribe')).toBeNull()
    expect(buildWhisperDecoderInputIds({}, 'Métis, Mantu', 'english', 'transcribe')).toBeNull()
  })

  it('caps prompt tokens so long vocabularies never exceed Whisper context bounds', () => {
    const pipe = fakePipeline({ withRetrieve: true })
    const longPrompt = Array.from({ length: 150 }, (_, i) => `term${i}`).join(' ')
    const ids = buildWhisperDecoderInputIds(pipe, longPrompt, 'english', 'transcribe')
    expect(ids).not.toBeNull()
    expect(ids!.length).toBeLessThanOrEqual(1 + 100 + 4)
  })
})
