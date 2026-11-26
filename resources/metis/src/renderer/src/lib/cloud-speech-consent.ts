import { useCallback, useRef, useState } from 'react'
import type { Track } from '@shared/contracts/speech'
import type { CloudSpeechEngine, CloudSpeechRouteSelection } from '@shared/cloud-speech'
import type { AudioSource } from './listen'
import { selectCloudSpeechStartRoute } from './cloud-speech-startup'
import { CLOUD_SPEECH_DISCLOSURE_VERSION } from '@shared/cloud-speech'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import { cloudSpeechConsentMatches } from './cloud-speech-listen'
import { leanStartMessage, onDeviceStartAcknowledgement, planOnDeviceStart } from './listen-on-device-switch'

export interface CloudSpeechConsentRequest {
  rescueExisting: boolean
  engine: CloudSpeechEngine
  source: AudioSource
  tracks: Track[]
  route: CloudSpeechRouteSelection
  afterStart?: () => void
}

export interface CloudSpeechConsentAccepted {
  rescueExisting: boolean
  consent: CloudSpeechConsentAcknowledgement
  /** The caller's continuation, run once the start lands. */
  afterStart?: () => void
}

export interface CloudSpeechConsentFlow {
  request: CloudSpeechConsentRequest | null
  /** A start that will run on the on-device backup because cloud speech is unavailable (LS-2); the prompt starts it. */
  deferredStart?: CloudSpeechConsentAccepted | null
  takeDeferredStart?(): CloudSpeechConsentAccepted | null
  cancel(): void
  accept(): CloudSpeechConsentAccepted | null
  authorizeSettingsStart(
    settings: { brokerSpeech?: { transport?: string; engine?: string }; audioSource?: AudioSource } | null,
    rescueExisting: boolean,
    consent?: CloudSpeechConsentAcknowledgement,
    afterStart?: () => void
  ): boolean
}

type CurrentSettingsRef = {
  current: {
    brokerSpeech?: { transport?: string; engine?: string }
    audioSource?: AudioSource
    enterpriseLive?: unknown
  } | null
}

export function useCloudSpeechConsent(settingsRef: CurrentSettingsRef, onNotice: (message: string) => void) {
  const [request, setRequest] = useState<CloudSpeechConsentRequest | null>(null)
  const [deferredStart, setDeferredStart] = useState<CloudSpeechConsentAccepted | null>(null)
  const checking = useRef(false)

  const begin = useCallback(
    (rescueExisting: boolean, engine: CloudSpeechEngine, source: AudioSource, afterStart?: () => void): void => {
      if (checking.current) return
      checking.current = true
      const tracks: Track[] =
        source === 'mic' ? ['microphone'] : source === 'system' ? ['system'] : ['microphone', 'system']
      void window.toto
        .cloudSpeechCapability()
        .then(async (capability) => {
          const latest = settingsRef.current
          if (
            latest?.brokerSpeech?.transport !== 'broker-v1' ||
            latest.brokerSpeech.engine !== engine ||
            (latest.audioSource ?? 'both') !== source
          ) {
            onNotice('Cloud speech settings changed. Start Listen again to review the current selection.')
            return
          }
          const selected = selectCloudSpeechStartRoute(capability, engine)
          // Offline, not enrolled or route not ready: a meeting can start on the on-device backup when it is ready.
          const offline = typeof navigator !== 'undefined' && navigator.onLine === false
          const refusal = offline ? 'TRANSPORT' : selected.ok ? null : selected.code
          const plan = refusal
            ? await planOnDeviceStart({ refusal, enterpriseLive: latest?.enterpriseLive, bridge: window.toto })
            : null
          if (plan?.code) {
            setDeferredStart({
              rescueExisting,
              consent: onDeviceStartAcknowledgement(engine, tracks, plan.code),
              afterStart
            })
            return
          }
          if (!selected.ok) {
            onNotice(
              leanStartMessage(selected.code, plan?.facts ?? null) ??
                `Cloud speech is unavailable (${selected.code}). Listen did not start.`
            )
            return
          }
          setRequest({ rescueExisting, engine, source, tracks, route: selected.selected, afterStart })
        })
        .catch(() => onNotice('Cloud speech readiness could not be verified. Listen did not start.'))
        .finally(() => {
          checking.current = false
        })
    },
    [settingsRef, onNotice]
  )

  const cancel = useCallback((): void => setRequest(null), [])
  const takeDeferredStart = useCallback((): CloudSpeechConsentAccepted | null => {
    const current = deferredStart
    setDeferredStart(null)
    return current
  }, [deferredStart])
  const authorizeStart = useCallback(
    (
      transport: string | undefined,
      engine: string | undefined,
      source: AudioSource,
      rescueExisting: boolean,
      consent?: CloudSpeechConsentAcknowledgement,
      afterStart?: () => void
    ): boolean => {
      if (transport === 'refused') {
        onNotice('Cloud speech settings are invalid. Review the Audio settings before starting Listen.')
        return false
      }
      if (consent && transport !== 'broker-v1') {
        onNotice('Cloud speech settings changed. Start Listen again to review the current selection.')
        return false
      }
      if (consent?.onDeviceFallback) return true // runs on-device: no cloud session, so no cloud consent is involved
      if (transport !== 'broker-v1') return true
      if (!engine || engine === 'unconfigured') {
        onNotice('Choose a configured cloud speech engine before starting Listen.')
        return false
      }
      if (!consent) {
        begin(rescueExisting, engine as CloudSpeechEngine, source, afterStart)
        return false
      }
      if (!cloudSpeechConsentMatches(engine, source, consent)) {
        onNotice('Cloud speech consent no longer matches the current engine and audio selection.')
        return false
      }
      return true
    },
    [begin, onNotice]
  )
  const authorizeSettingsStart = useCallback(
    (
      settings: { brokerSpeech?: { transport?: string; engine?: string }; audioSource?: AudioSource } | null,
      rescueExisting: boolean,
      consent?: CloudSpeechConsentAcknowledgement,
      afterStart?: () => void
    ): boolean =>
      authorizeStart(
        settings?.brokerSpeech?.transport,
        settings?.brokerSpeech?.engine,
        settings?.audioSource ?? 'both',
        rescueExisting,
        consent,
        afterStart
      ),
    [authorizeStart]
  )
  const accept = useCallback((): CloudSpeechConsentAccepted | null => {
    const current = request
    setRequest(null)
    if (!current) return null
    return {
      rescueExisting: current.rescueExisting,
      consent: {
        engine: current.engine,
        requestedTracks: [...current.tracks],
        disclosureVersion: CLOUD_SPEECH_DISCLOSURE_VERSION
      },
      afterStart: current.afterStart
    }
  }, [request])

  return { request, deferredStart, takeDeferredStart, begin, authorizeStart, authorizeSettingsStart, cancel, accept }
}
