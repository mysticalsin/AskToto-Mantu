import type { PublicSettings } from '@shared/ipc'

const NAMES: Record<PublicSettings['asrEngine'], string> = {
  parakeet: 'Parakeet',
  whisper: 'Whisper',
  apple: 'Apple Speech',
  cohere: 'Cohere Transcribe 2'
}

/** The name of the engine that transcribes a meeting right now, in plain words. */
export const activeSpeechEngineName = (engine: PublicSettings['asrEngine'] | undefined): string =>
  NAMES[engine ?? 'parakeet'] ?? NAMES.parakeet

export function ActiveSpeechEngine({ engine }: { engine: PublicSettings['asrEngine'] | undefined }): JSX.Element {
  return (
    <p data-active-speech-engine className="m-0 px-1 text-[13px] text-[color:var(--cl-foreground)]">
      Speech engine: {activeSpeechEngineName(engine)}
    </p>
  )
}
