import { useCallback, useRef, useState } from 'react'
import { stillAsksFor } from './listen-preflight'
import type { Track } from '@shared/contracts/speech'
import type { CloudSpeechEngine, CloudSpeechRouteSelection } from '@shared/cloud-speech'
import type { AudioSource } from './listen'
import { selectCloudSpeechStartRoute } from './cloud-speech-startup'
import { CLOUD_SPEECH_DISCLOSURE_VERSION } from '@shared/cloud-speech'
import { cloudSpeechStartMessage } from './listen-notes'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import { cloudSpeechConsentMatches } from './cloud-speech-listen'
import { leanStartMessage, onDeviceStartAcknowledgement, planOnDeviceStart } from './listen-on-device-switch'
import {
  nudgeOnDeviceDownload,
  onDeviceStartPlan,
  waitForOnDeviceSpeech,
  type OnDeviceSnapshot
} from './on-device-speech-wait'
import { resolveListenEngine } from './listen-startup-policy'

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
  /** Absent for an ordinary start that was only held until on-device speech was ready. */
  consent?: CloudSpeechConsentAcknowledgement
  /** The caller's continuation, run once the start lands. */
  afterStart?: () => void
}

/** The slice of Settings a start reads: the transport, the engine choice and the audio source. */
type StartSettings =
  | (NonNullable<Parameters<typeof resolveListenEngine>[0]> & {
      brokerSpeech?: { transport?: string; engine?: string }
      audioSource?: AudioSource
    })
  | null

export interface CloudSpeechConsentFlow {
  request: CloudSpeechConsentRequest | null
  /** A start that will run on the on-device backup because cloud speech is unavailable (LS-2); the prompt starts it. */
  deferredStart?: CloudSpeechConsentAccepted | null
  takeDeferredStart?(): CloudSpeechConsentAccepted | null
  cancel(): void
  accept(): CloudSpeechConsentAccepted | null
  authorizeSettingsStart(
    settings: StartSettings,
    rescueExisting: boolean,
    consent?: CloudSpeechConsentAcknowledgement,
    afterStart?: () => void
  ): boolean
}

/** The last backup snapshot Listen saw, so the start decision stays synchronous. Refreshed on every start and while waiting. */
let onDeviceSnapshot: OnDeviceSnapshot = null
let onDevicePrimed = false
/** The engine selected at the last priming: a "no backup" answer belongs to it and is stale after a change. */
let primedEngine: string | undefined
const readOnDevice = (): Promise<OnDeviceSnapshot> => {
  const bridge =
    typeof window === 'undefined' ? undefined : (window.toto as { speechPackState?: () => Promise<OnDeviceSnapshot> })
  return typeof bridge?.speechPackState === 'function'
    ? bridge.speechPackState().then((value) => (onDeviceSnapshot = value))
    : Promise.resolve(null)
}
/** Reads the backup state once ahead of the first Listen, so that start can decide without waiting. */
export const primeOnDeviceSpeech = (): Promise<void> => {
  onDevicePrimed = true
  return readOnDevice().then(
    () => undefined,
    () => undefined
  )
}
export function resetOnDeviceSpeechForTests(): void {
  onDeviceSnapshot = null
  onDevicePrimed = false
  primedEngine = undefined
}

type CurrentSettingsRef = {
  current: {
    brokerSpeech?: { transport?: string; engine?: string }
    audioSource?: AudioSource
    enterpriseLive?: unknown
    asrEngine?: string
  } | null
}

export function useCloudSpeechConsent(
  settingsRef: CurrentSettingsRef,
  onNotice: (message: string | null) => void,
  /** A start was given up (cancelled, or refused before consent): nothing chosen for it may carry over. */
  onAbandoned?: () => void
) {
  const abandoned = useRef(onAbandoned)
  abandoned.current = onAbandoned
  if (!onDevicePrimed || settingsRef.current?.asrEngine !== primedEngine) {
    primedEngine = settingsRef.current?.asrEngine
    void primeOnDeviceSpeech()
  }
  const waiting = useRef<symbol | null>(null)
  const [request, setRequest] = useState<CloudSpeechConsentRequest | null>(null)
  const [deferredStart, setDeferredStart] = useState<CloudSpeechConsentAccepted | null>(null)
  const checking = useRef(false)

  const begin = useCallback(
    (rescueExisting: boolean, engine: CloudSpeechEngine, source: AudioSource, afterStart?: () => void): void => {
      if (checking.current) return
      checking.current = true
      const refuse = (message: string): void => {
        onNotice(message)
        abandoned.current?.()
      }
      const tracks: Track[] =
        source === 'mic' ? ['microphone'] : source === 'system' ? ['system'] : ['microphone', 'system']
      void window.toto
        .cloudSpeechCapability()
        .then(async (capability) => {
          const latest = settingsRef.current
          if (
            latest?.brokerSpeech?.transport !== 'broker-v1' ||
            latest.brokerSpeech.engine !== engine ||
            !stillAsksFor(latest.audioSource, source)
          ) {
            refuse('Cloud speech settings changed. Start Listen again to review the current selection.')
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
            refuse(
              leanStartMessage(selected.code, plan?.facts ?? null) ??
                cloudSpeechStartMessage(undefined, plan?.facts?.backup)
            )
            return
          }
          setRequest({ rescueExisting, engine, source, tracks, route: selected.selected, afterStart })
        })
        .catch(() => refuse('Cloud speech readiness could not be verified. Listen did not start.'))
        .finally(() => {
          checking.current = false
        })
    },
    [settingsRef, onNotice]
  )

  const cancel = useCallback((): void => {
    waiting.current = null // a held first-run start is abandoned too
    setRequest(null)
    abandoned.current?.()
  }, [])
  /** True when this start is held (or already being held) until on-device speech is ready; it then starts by itself. */
  const holdForOnDevice = useCallback(
    (settings: NonNullable<StartSettings>, rescueExisting: boolean, afterStart?: () => void): boolean => {
      if (resolveListenEngine(settings) !== 'parakeet') return false
      if (onDeviceStartPlan(onDeviceSnapshot).action === 'start') {
        void primeOnDeviceSpeech() // keep the answer fresh for the next start
        return false
      }
      if (waiting.current) return true
      const token = Symbol('on-device-wait')
      waiting.current = token
      void waitForOnDeviceSpeech({
        read: readOnDevice,
        say: (message) => {
          if (waiting.current === token) onNotice(message)
        },
        nudge: (snapshot) => nudgeOnDeviceDownload(window.toto as never, snapshot),
        cancelled: () => waiting.current !== token,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      }).then((outcome) => {
        if (waiting.current !== token) return
        waiting.current = null
        if (outcome !== 'ready') return
        onNotice(null)
        setDeferredStart({ rescueExisting, afterStart })
      })
      return true
    },
    [onNotice]
  )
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
      afterStart?: () => void,
      settings?: StartSettings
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
      if (transport !== 'broker-v1')
        return consent || !settings ? true : !holdForOnDevice(settings, rescueExisting, afterStart)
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
    [begin, holdForOnDevice, onNotice]
  )
  const authorizeSettingsStart = useCallback(
    (
      settings: StartSettings,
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
        afterStart,
        settings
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
