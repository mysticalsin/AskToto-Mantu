import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { AutoTokenizer, env as transformersEnv } from '@huggingface/transformers'
import {
  buildWhisperDecoderInputIds,
  buildWhisperInitialPrompt,
  normalizeAsrVocabulary,
  stripWhisperPromptPrefix
} from './asr-vocabulary'

/** Byte-level BPE fixture loaded from this package's __fixtures__ directory. */
const WHISPER_TOKENIZER_FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '__fixtures__',
  'whisper-byte-tokenizer'
)

/** Pinned to added_tokens in src/shared/__fixtures__/whisper-byte-tokenizer. */
const WHISPER_FIXTURE_GENERATION = {
  decoder_start_token_id: 257,
  no_timestamps_token_id: 260,
  lang_to_id: { '<|en|>': 258 },
  task_to_id: { transcribe: 259 }
}

describe('normalizeAsrVocabulary', () => {
  it('trims, collapses whitespace, drops short or overlong entries, and prefers a richer spelling', () => {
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
      stripWhisperPromptPrefix('Métis, Mantu, Azure DevOps, Q4 Let us review the Q4 pipeline for Mantu.', prompt)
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
    const built = buildWhisperDecoderInputIds(
      fakePipeline({ withRetrieve: true }),
      'Métis, Mantu',
      'french',
      'transcribe'
    )
    expect(built).toEqual({
      ids: [50361, 100, 101, 50258, 50265, 50359, 50363],
      promptText: 'Métis, Mantu'
    })
  })

  it('returns null when un-pinned (no language), when prompt is empty, or when model metadata is absent', () => {
    const pipe = fakePipeline({ withRetrieve: true })
    expect(buildWhisperDecoderInputIds(pipe, 'Métis, Mantu', undefined, 'transcribe')).toBeNull()
    expect(buildWhisperDecoderInputIds(pipe, '', 'english', 'transcribe')).toBeNull()
    expect(buildWhisperDecoderInputIds({}, 'Métis, Mantu', 'english', 'transcribe')).toBeNull()
  })

  it('caps prompt tokens so long vocabularies never exceed Whisper context bounds', () => {
    const pipe = fakePipeline({ withRetrieve: true })
    const longPrompt = Array.from({ length: 150 }, (_, i) => `term${i}`).join(', ')
    const built = buildWhisperDecoderInputIds(pipe, longPrompt, 'english', 'transcribe')
    expect(built).not.toBeNull()
    const promptIds = built!.ids.slice(1, -4)
    expect(promptIds.length).toBeGreaterThan(0)
    expect(promptIds.length).toBeLessThanOrEqual(100)
    expect(built!.ids.length).toBeLessThanOrEqual(1 + 100 + 4)
  })

  it('drops a single term that would need more than 100 tokens instead of slicing it', () => {
    const blob = Array.from({ length: 150 }, (_, i) => `word${i}`).join(' ')
    const pipe = {
      tokenizer: {
        model: { tokens_to_ids: new Map([['<|startofprev|>', 50361]]) },
        encode: (text: string) =>
          text
            .split(/\s+/)
            .filter(Boolean)
            .map((_, index) => index)
      },
      model: {
        generation_config: {
          decoder_start_token_id: 50258,
          no_timestamps_token_id: 50363,
          lang_to_id: { '<|en|>': 50259 },
          task_to_id: { transcribe: 50359 }
        }
      }
    }
    expect(buildWhisperDecoderInputIds(pipe, blob, 'english', 'transcribe')).toBeNull()
  })

  it('strips the echoed prompt when the vocabulary encodes past 100 tokens', () => {
    const terms = Array.from({ length: 150 }, (_, i) => `T${i}`)
    const prompt = terms.join(', ')
    const encode = (text: string): number[] =>
      text
        .split(/,\s*/)
        .filter(Boolean)
        .map((_, index) => 1000 + index)
    const decode = (ids: number[]): string =>
      ids
        .map((id) => terms[id - 1000] ?? '')
        .filter(Boolean)
        .join(', ')
    const pipe = {
      tokenizer: {
        model: { tokens_to_ids: new Map([['<|startofprev|>', 50361]]) },
        encode,
        decode: (ids: number[]) => decode(ids)
      },
      model: {
        generation_config: {
          decoder_start_token_id: 50258,
          no_timestamps_token_id: 50363,
          lang_to_id: { '<|en|>': 50259 },
          task_to_id: { transcribe: 50359 }
        }
      }
    }
    const fullIds = encode(prompt)
    expect(fullIds).toHaveLength(150)
    const built = buildWhisperDecoderInputIds(pipe, prompt, 'english', 'transcribe')
    expect(built).not.toBeNull()
    if (!built) return
    const promptIds = built.ids.slice(1, -4)
    expect(promptIds.length).toBeLessThanOrEqual(100)
    const echoed = `${built.promptText} Hello there.`
    expect(stripWhisperPromptPrefix(echoed, built.promptText)).toBe('Hello there.')
    expect(stripWhisperPromptPrefix(echoed, built.promptText)).not.toMatch(/\bT\d+\b/)
  })
})

describe('buildWhisperDecoderInputIds with a fixture Whisper tokenizer', () => {
  const previousAllowRemote = transformersEnv.allowRemoteModels
  afterAll(() => {
    transformersEnv.allowRemoteModels = previousAllowRemote
  })

  it('bounds the prompt by real tokens and strips that exact decoded text', async () => {
    expect(WHISPER_TOKENIZER_FIXTURE.endsWith(join('__fixtures__', 'whisper-byte-tokenizer'))).toBe(true)
    transformersEnv.allowRemoteModels = false
    const tokenizer = await AutoTokenizer.from_pretrained(WHISPER_TOKENIZER_FIXTURE, { local_files_only: true })
    expect(transformersEnv.allowRemoteModels).toBe(false)
    expect(WHISPER_TOKENIZER_FIXTURE).not.toContain('Xenova')
    expect(WHISPER_TOKENIZER_FIXTURE).not.toContain('whisper-base')
    const pipe = { tokenizer, model: { generation_config: WHISPER_FIXTURE_GENERATION } }
    const terms = Array.from({ length: 80 }, (_, i) => `ContosoLabel${String(i).padStart(2, '0')}`)
    const prompt = terms.join(', ')
    const encoded = tokenizer.encode(prompt, { add_special_tokens: false })
    expect(encoded.length).toBeGreaterThan(100)
    expect(tokenizer.decode(encoded, { skip_special_tokens: true }).trim()).toBe(prompt)
    const built = buildWhisperDecoderInputIds(pipe, prompt, 'english', 'transcribe')
    expect(built).not.toBeNull()
    if (!built) return
    const promptIds = built.ids.slice(1, -4)
    expect(promptIds.length).toBeGreaterThan(0)
    expect(promptIds.length).toBeLessThanOrEqual(100)
    expect(built.promptText.startsWith(terms[0])).toBe(true)
    expect(built.promptText).toBe(tokenizer.decode(promptIds, { skip_special_tokens: true }).trim())
    expect(built.promptText).not.toContain(terms[terms.length - 1])
    expect(built.promptText).not.toContain('<|endoftext|>')
    const echoed = `${built.promptText} Hello there.`
    expect(stripWhisperPromptPrefix(echoed, built.promptText)).toBe('Hello there.')
  })
})
