import { useEffect } from 'react'
import { CloudSpeechConsentDialog } from './CloudSpeechConsentDialog'
import type { CloudSpeechConsentAccepted, CloudSpeechConsentFlow } from '../lib/cloud-speech-consent'

export function CloudSpeechConsentPrompt({
  flow,
  onStart
}: {
  flow: CloudSpeechConsentFlow
  onStart(rescueExisting: boolean, consent: CloudSpeechConsentAccepted['consent'], afterStart?: () => void): void
}): JSX.Element | null {
  const { request, deferredStart } = flow
  // Cloud speech is unavailable and the on-device backup is ready: start the meeting there, with no cloud consent asked.
  useEffect(() => {
    const deferred = deferredStart ? flow.takeDeferredStart?.() : null
    if (deferred) onStart(deferred.rescueExisting, deferred.consent, deferred.afterStart)
  }, [deferredStart])
  if (!request) return null
  return (
    <CloudSpeechConsentDialog
      route={request.route}
      tracks={request.tracks}
      onCancel={flow.cancel}
      onAccept={() => {
        const accepted = flow.accept()
        if (accepted) onStart(accepted.rescueExisting, accepted.consent, accepted.afterStart)
      }}
    />
  )
}
