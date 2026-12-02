import { useEffect, useRef } from 'react'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import { useSpeechBackup } from '../features/settings/SpeechBackupStatus'
import { nudgeOnDeviceDownload } from './on-device-speech-wait'

/**
 * The on-device speech backup for a screen that waits on it (first-run setup). While the download is only waiting for its
 * first scheduled attempt, it is asked once to start now: Parakeet is the default engine, so there is nothing to spare.
 */
export function useOnDeviceSpeech(enabled: boolean): SpeechBackupSnapshot | undefined {
  const { backup, parakeet } = useSpeechBackup(window.toto as never)
  const nudged = useRef(false)
  const waiting = enabled && backup?.state === 'waiting'
  useEffect(() => {
    if (!waiting || nudged.current || !parakeet) return
    nudged.current = true
    nudgeOnDeviceDownload(window.toto as never, {
      components: [{ componentId: parakeet.componentId, manifestIdentity: parakeet.manifestIdentity }]
    })
  }, [waiting, parakeet])
  return enabled ? backup : undefined
}
