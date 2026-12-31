/** Which speech engines to try for one decode, the selected one first. */
import { tinyAsrCandidates } from '@shared/tinyasr-packs'
import type { SpeakFeedReply } from './bar-speak-audio'
import { hasVoice } from './vad'

type Feed = (
  samples: Float32Array,
  speaker: string,
  startedAt?: number,
  partial?: boolean,
  language?: string
) => Promise<SpeakFeedReply>

/** What the choice needs from the controller's dependencies, named here so the two files do not import each other. */
export interface SpeechEngineDeps {
  getAsrBackend?: () => string | undefined
  getLanguage?: () => string | undefined
  parakeetFeed?: Feed
  appleSpeechFeed?: (
    samples: Float32Array,
    speaker: string,
    startedAt?: number,
    partial?: boolean
  ) => Promise<SpeakFeedReply>
  whisperSherpaFeed?: Feed
  cohereSherpaFeed?: Feed
  tinyAsrFeed?: Feed
}

/** The per-window speech models as dictation and voice memos call them. */
export function sherpaSpeakFeeds(): Required<
  Pick<SpeechEngineDeps, 'whisperSherpaFeed' | 'cohereSherpaFeed' | 'tinyAsrFeed'>
> {
  return {
    whisperSherpaFeed: (...args) => window.toto.whisperSherpaFeed(...args),
    cohereSherpaFeed: (...args) => window.toto.cohereSherpaFeed(...args),
    tinyAsrFeed: (...args) => window.toto.tinyAsrFeed(...args)
  }
}

export function speechEngines(
  deps: SpeechEngineDeps,
  samples: Float32Array,
  startedAt: number,
  partial: boolean
): Array<{ id: 'whisper' | 'apple' | 'parakeet' | 'cohere' | 'tinyasr'; run: () => Promise<SpeakFeedReply> }> {
  // A knock or a mouse click held down as dictation is not words: no engine gets to invent some.
  if (!hasVoice(samples, samples.length)) return [{ id: 'parakeet', run: async () => '' }]
  const backend = deps.getAsrBackend?.()
  const useApple = backend === 'apple' || backend === 'apple-speech'
  const useWhisper = backend === 'whisper'
  const useCohere = backend === 'cohere'
  const language = deps.getLanguage?.()
  const normalizedLang = language && language !== 'auto' ? language : undefined
  // Not for a chosen language it does not know: Whisper goes first then, as in a meeting.
  const useTiny = backend === 'tinyasr'
  const tinyKnows = !normalizedLang || tinyAsrCandidates(normalizedLang, '').length > 0

  type EngineAttempt = ReturnType<typeof speechEngines>[number]
  const cohereAttempt: EngineAttempt | null = deps.cohereSherpaFeed
    ? { id: 'cohere', run: () => deps.cohereSherpaFeed!(samples, 'you', startedAt, partial, normalizedLang) }
    : null
  const tinyAttempt: EngineAttempt | null =
    deps.tinyAsrFeed && tinyKnows
      ? { id: 'tinyasr', run: () => deps.tinyAsrFeed!(samples, 'you', startedAt, partial, normalizedLang) }
      : null
  const whisperAttempt: EngineAttempt | null = deps.whisperSherpaFeed
    ? { id: 'whisper', run: () => deps.whisperSherpaFeed!(samples, 'you', startedAt, partial, normalizedLang) }
    : null
  const appleAttempt: EngineAttempt | null = deps.appleSpeechFeed
    ? { id: 'apple', run: () => deps.appleSpeechFeed!(samples, 'you', startedAt, partial) }
    : null
  const parakeetAttempt: EngineAttempt | null = deps.parakeetFeed
    ? { id: 'parakeet', run: () => deps.parakeetFeed!(samples, 'you', startedAt, partial, normalizedLang) }
    : null

  return (
    useCohere
      ? [cohereAttempt, whisperAttempt, appleAttempt, parakeetAttempt]
      : useTiny
        ? [tinyAttempt, whisperAttempt, appleAttempt, parakeetAttempt]
        : useWhisper
          ? [whisperAttempt, appleAttempt, parakeetAttempt]
          : useApple
            ? [appleAttempt, whisperAttempt, parakeetAttempt]
            : [parakeetAttempt, whisperAttempt, appleAttempt]
  ).filter((a): a is EngineAttempt => a !== null)
}
