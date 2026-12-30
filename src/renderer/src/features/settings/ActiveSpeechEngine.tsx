import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import { resolveSpeechSlot } from '@shared/speech-slot'
import { gateStartEngine, type ListenStartEngine } from '../../lib/listen-engine-fallback'

const NAMES: Record<ListenStartEngine, string> = {
  parakeet: 'Parakeet',
  whisper: 'Whisper',
  apple: 'Apple Speech',
  cohere: 'Cohere Transcribe 2',
  cloud: 'Cloud · Nova-3'
}

/** The name of the engine that transcribes a meeting right now, in plain words. */
export const activeSpeechEngineName = (engine: ListenStartEngine | undefined): string =>
  NAMES[engine ?? 'parakeet'] ?? NAMES.parakeet

type RunningSpeechSettings = Pick<PublicSettings, 'asrEngine'> &
  Partial<Pick<PublicSettings, 'asrLanguage' | 'brokerSpeech' | 'enterpriseLive' | 'cloudSttProvider'>>

/** The page has no TinyASR path yet: such a meeting runs on Whisper. */
const pageEngine = (engine: PublicSettings['asrEngine']) => (engine === 'tinyasr' ? 'whisper' : engine)

/** What a meeting started now would run: the same decisions the start of Listen takes. */
export async function runningSpeechEngine(settings: RunningSpeechSettings): Promise<ListenStartEngine> {
  if (resolveSpeechSlot(settings) === 'cloud') return 'cloud'
  const language = settings.asrLanguage ?? 'auto'
  const requested = liveEngineForLanguage(pageEngine(settings.asrEngine), language)
  const gate = await gateStartEngine(requested, settings.enterpriseLive, settings.cloudSttProvider, undefined, language)
  return gate.engine
}

export function ActiveSpeechEngine({ settings }: { settings: RunningSpeechSettings }): JSX.Element {
  const { asrEngine, asrLanguage, brokerSpeech, enterpriseLive, cloudSttProvider } = settings
  const [running, setRunning] = useState<ListenStartEngine | null>(null)
  useEffect(() => {
    let open = true
    void runningSpeechEngine({ asrEngine, asrLanguage, brokerSpeech, enterpriseLive, cloudSttProvider })
      .then((engine) => open && setRunning(engine))
      .catch(() => undefined)
    return () => {
      open = false
    }
  }, [asrEngine, asrLanguage, brokerSpeech, enterpriseLive, cloudSttProvider])
  const selected = resolveSpeechSlot(settings) === 'cloud' ? 'cloud' : pageEngine(asrEngine)
  return (
    <p data-active-speech-engine className="m-0 px-1 text-[13px] text-[color:var(--cl-foreground)]">
      Speech engine: {activeSpeechEngineName(running ?? selected)}
    </p>
  )
}
