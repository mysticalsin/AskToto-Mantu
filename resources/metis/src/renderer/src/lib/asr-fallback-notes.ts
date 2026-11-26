import { useEffect, useRef } from 'react'
import { SPEECH_ROUTE_FALLBACK_OBSERVER_REASON } from '@shared/speech-route'

/**
 * Surfaces a best-quality ASR downgrade (listen.qualityDegraded — WebGPU/large model unavailable) to
 * Settings, mirroring the onEngineFallback → asrLastFallbackAt wiring. Patches exactly once per transition
 * to true — guarded by a ref (not the persisted field) so a user who dismisses the note in Settings
 * mid-session isn't immediately fought by this effect re-firing off the same still-true state; re-arms once
 * the flag clears so a later session's fresh downgrade notifies again.
 */
export function useWebgpuFallbackNote(
  qualityDegraded: boolean | undefined,
  patch: (p: { asrWebgpuFallbackAt: number }) => unknown
): void {
  const webgpuNotifiedRef = useRef(false)
  useEffect(() => {
    if (qualityDegraded) {
      if (!webgpuNotifiedRef.current) {
        webgpuNotifiedRef.current = true
        void patch({ asrWebgpuFallbackAt: Date.now() })
      }
    } else {
      webgpuNotifiedRef.current = false
    }
  }, [qualityDegraded, patch])
}

/**
 * The Settings footnote an engine fallback leaves behind. A meeting that continued on the on-device backup because
 * cloud speech failed (LS-2) sets `speechLastCloudFallbackAt`; every other fallback (Parakeet to Whisper) keeps
 * `asrLastFallbackAt`. Both are checkable after the fact and dismissed in Settings, never shown as a live banner.
 */
export function engineFallbackPatch(
  reason: string,
  at: number
): { asrLastFallbackAt: number } | { speechLastCloudFallbackAt: number } {
  return reason === SPEECH_ROUTE_FALLBACK_OBSERVER_REASON
    ? { speechLastCloudFallbackAt: at }
    : { asrLastFallbackAt: at }
}
