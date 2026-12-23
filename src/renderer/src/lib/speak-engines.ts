/** Which speech engines to try for one decode, the selected one first. */
import type { BarSpeakToWriteDeps } from './bar-speak-to-write'
import type { SpeakFeedReply } from './bar-speak-audio'

export function speechEngines(
  deps: BarSpeakToWriteDeps,
  samples: Float32Array,
  startedAt: number,
  partial: boolean
): Array<{ id: 'whisper' | 'apple' | 'parakeet' | 'cohere'; run: () => Promise<SpeakFeedReply> }> {
  const backend = deps.getAsrBackend?.()
  const useApple = backend === 'apple' || backend === 'apple-speech'
  const useWhisper = backend === 'whisper'
  const useCohere = backend === 'cohere'
  const language = deps.getLanguage?.()
  const normalizedLang = language && language !== 'auto' ? language : undefined

  type EngineAttempt = ReturnType<typeof speechEngines>[number]
  const cohereAttempt: EngineAttempt | null = deps.cohereSherpaFeed
    ? { id: 'cohere', run: () => deps.cohereSherpaFeed!(samples, 'you', startedAt, partial, normalizedLang) }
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
      : useWhisper
        ? [whisperAttempt, appleAttempt, parakeetAttempt]
        : useApple
          ? [appleAttempt, whisperAttempt, parakeetAttempt]
          : [parakeetAttempt, whisperAttempt, appleAttempt]
  ).filter((a): a is EngineAttempt => a !== null)
}
