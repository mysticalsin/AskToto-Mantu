import { useEffect, useMemo, useRef, useState } from 'react'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { useSpeechBackup } from '../features/settings/SpeechBackupStatus'
import { nudgeOnDeviceDownload } from './on-device-speech-wait'
import { engineModelAsBackup, type EngineModelSnapshot } from './product-speech-onboarding'

const ENGINE_MODEL_POLL_MS = 1500

/** Polls the Whisper/Cohere model while it is the one a screen is waiting on. */
function useEngineModel(enabled: boolean, engine: string | undefined): EngineModelSnapshot | undefined {
  const [tier, setTier] = useState<WhisperDeviceTierState | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    const read = (): void => {
      void window.toto
        .whisperTierState?.()
        // Keep the same object while nothing changed, so screens do not redraw on every tick.
        .then((next) => live && setTier((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next)))
        .catch(() => undefined)
    }
    read()
    const poll = setInterval(read, ENGINE_MODEL_POLL_MS)
    return () => {
      live = false
      clearInterval(poll)
    }
  }, [enabled])
  return useMemo(() => (enabled ? engineModelAsBackup(engine, tier) : undefined), [enabled, engine, tier])
}

/**
 * The on-device speech backup for a screen that waits on it (first-run setup). While the download is only waiting for its
 * first scheduled attempt, it is asked once to start now: Parakeet is the default engine, so there is nothing to spare.
 *
 * With no backup on a weak PC, the answer follows the selected engine's own model instead.
 */
export function useOnDeviceSpeech(enabled: boolean, engine?: string): EngineModelSnapshot | undefined {
  const { lean, backup, parakeet } = useSpeechBackup(window.toto as never)
  const nudged = useRef(false)
  const waiting = enabled && backup?.state === 'waiting'
  useEffect(() => {
    if (!waiting || nudged.current || !parakeet) return
    nudged.current = true
    nudgeOnDeviceDownload(window.toto as never, {
      components: [{ componentId: parakeet.componentId, manifestIdentity: parakeet.manifestIdentity }]
    })
  }, [waiting, parakeet])
  const ownModel = engine === 'whisper' || engine === 'cohere' || engine === 'downloading'
  const engineModel = useEngineModel(enabled && lean === true && !backup && ownModel, engine)
  return enabled ? (backup ?? engineModel) : undefined
}
