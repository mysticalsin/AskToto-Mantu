import {
  CLOUD_SPEECH_DISCLOSURE_VERSION,
  CloudSpeechStartRequestSchema,
  type CloudSpeechEvent,
  type CloudSpeechStartRequest
} from '@shared/cloud-speech'
import type { Capture } from '@shared/contracts/speech'
import type { Track } from '@shared/contracts/speech'
import type { CloudSpeechEngine } from '@shared/cloud-speech'
import type { CloudSpeechFailure, CloudSpeechStartResult } from '@shared/cloud-speech'
import { cloudUtteranceId, lineIdentityFromSpeech } from '@shared/transcript-line-identity'
import type { FallbackEligibleCode } from '@shared/speech-route-fallback'
import type { CloudSpeechController, CloudSpeechControllerBridge } from './cloud-speech-controller'
import { createCloudSpeechController } from './cloud-speech-controller'

/** Starts a meeting. Kept in a ref too: a yes can come after the drain settled, and only the newest start then rescues it. */
export type StartMeeting = (
  rescueExisting?: boolean,
  consent?: CloudSpeechConsentAcknowledgement,
  afterStart?: () => void
) => void

export interface CloudSpeechConsentAcknowledgement {
  engine: CloudSpeechEngine
  requestedTracks: Track[]
  disclosureVersion: typeof CLOUD_SPEECH_DISCLOSURE_VERSION
  /**
   * Set only by the start flow when cloud speech was unavailable before this meeting began and the on-device backup
   * will carry it (LS-2). It is NOT consent to send audio to the cloud: a request marked this way never matches
   * `cloudSpeechConsentMatches` and never builds a cloud start request, so it can only start local speech.
   */
  onDeviceFallback?: { code: FallbackEligibleCode }
}

export interface CloudSpeechTranscriptSegment {
  text: string
  speaker: 'you' | 'them'
  segmentId: string
  providerLanguage?: string
  speech: Extract<CloudSpeechEvent, { type: 'segment' }>
}

export interface CloudSpeechSessionStart {
  epoch: number
  captureId: string
  capture: Capture
  consent: CloudSpeechConsentAcknowledgement
}

export interface CloudSpeechSessionStartHost {
  bridge: CloudSpeechControllerBridge
  language: string
  isAdmissionOpen(epoch: number): boolean
  setController(controller: CloudSpeechController): void
  setCaptureId(captureId: string): void
  applyEvent(event: CloudSpeechEvent, epoch: number): void
  onFailure(
    code: CloudSpeechFailure['code'],
    identity: { epoch: number; captureId: string },
    controller: CloudSpeechController
  ): void
  onStopped(identity: { epoch: number; captureId: string }, reason: 'user' | 'ceiling', complete: boolean): void
  attachTrack(track: Track, controller: CloudSpeechController): Promise<boolean>
  fail(error: string): void
  setReady(): void
  /** The cloud route was retired, or a fallback owns the meeting now: this start must not fail it. */
  retired?(controller: CloudSpeechController): boolean
}

export function cloudSpeechListenStopped(
  identity: { epoch: number; captureId: string },
  reason: 'user' | 'ceiling',
  complete: boolean,
  ownerCurrent: boolean,
  fail: (error: string, options?: { cloudCaptureId?: string }) => void
): void {
  if (reason !== 'ceiling' || !ownerCurrent) return
  fail(cloudSpeechCaptureLimitMessage(complete), { cloudCaptureId: identity.captureId })
}

export function cloudSpeechCaptureLimitMessage(complete: boolean): string {
  return complete
    ? 'Cloud speech reached the four-hour capture limit. Listen has stopped.'
    : 'Cloud speech reached the four-hour capture limit, but the final transcript could not be confirmed. Listen has stopped.'
}

export function cloudSpeechListenOwnerCallbacks(
  shouldHandle: (identity: { epoch: number; captureId: string }, reason: 'failure' | 'user' | 'ceiling') => boolean,
  fail: (error: string, options?: { cloudCaptureId?: string }) => void,
  /**
   * Lets the on-device backup take over instead of stopping the meeting (LS-2). It must call `otherwise` when the
   * meeting is not continued elsewhere; `message` is lean start copy, or null for the usual text.
   */
  fallback?: (code: string, epoch: number, otherwise: (message: string | null) => void) => void
): Pick<CloudSpeechSessionStartHost, 'onFailure' | 'onStopped'> {
  return {
    onFailure: (code, identity) => {
      if (!shouldHandle(identity, 'failure')) return
      const stop = (message: string | null): void =>
        fail(message ?? `Cloud speech stopped safely (${code}).`, { cloudCaptureId: identity.captureId })
      if (fallback) fallback(code, identity.epoch, stop)
      else stop(null)
    },
    onStopped: (identity, reason, complete) => {
      if (!shouldHandle(identity, reason)) return
      cloudSpeechListenStopped(identity, reason, complete, true, fail)
    }
  }
}

export async function startCloudSpeechSession(
  input: CloudSpeechSessionStart,
  host: CloudSpeechSessionStartHost
): Promise<boolean> {
  const { epoch, captureId, capture, consent } = input
  const request = buildCloudSpeechStartRequest({ captureId, capture, language: host.language, consent })
  if (!request || !host.isAdmissionOpen(epoch)) {
    if (host.isAdmissionOpen(epoch)) host.fail('Broker speech consent or capture details were rejected.')
    return false
  }
  let controller!: CloudSpeechController
  controller = createCloudSpeechController({
    bridge: host.bridge,
    request,
    applyEvent: (event) => host.applyEvent(event, epoch),
    onFailure: (code) => host.onFailure(code, { epoch, captureId }, controller),
    onStopped: (identity, reason, complete) =>
      host.onStopped({ epoch: identity.captureGeneration, captureId: identity.captureId }, reason, complete)
  })
  host.setController(controller)
  host.setCaptureId(captureId)
  let started: CloudSpeechStartResult
  try {
    started = await controller.start()
  } catch {
    started = { ok: false, code: 'TRANSPORT', captureId, captureGeneration: epoch }
  }
  if (host.retired?.(controller)) return true
  if (!host.isAdmissionOpen(epoch)) {
    void controller.cancel()
    return false
  }
  if (!started.ok) {
    host.fail(`Cloud speech could not start (${started.code}).`)
    return false
  }
  for (const track of capture.capturedTracks) {
    if (!(await host.attachTrack(track, controller))) {
      if (host.retired?.(controller)) return true
      host.fail(`Cloud ${track === 'microphone' ? 'microphone' : 'system-audio'} stream could not be attached.`)
      return false
    }
  }
  if (host.retired?.(controller)) return true
  if (!host.isAdmissionOpen(epoch)) {
    void controller.cancel()
    return false
  }
  host.setReady()
  return true
}

/** Keep each provider segment distinct; its text is not normalized or deduplicated. */
export function cloudSpeechTranscriptSegment(event: CloudSpeechEvent): CloudSpeechTranscriptSegment | null {
  if (event.type !== 'segment' || !event.segment.final) return null
  const segment = event.segment
  const languages = new Set([
    ...(event.languages ?? []),
    ...(event.words ?? []).flatMap((word) => (word.language ? [word.language] : []))
  ])
  return {
    text: segment.text,
    speaker: segment.stream.track === 'microphone' ? 'you' : 'them',
    segmentId: cloudUtteranceId(segment.stream, segment.index),
    ...(languages.size === 1 ? { providerLanguage: [...languages][0] } : {}),
    speech: event
  }
}

/**
 * The line fields a committed cloud final carries beyond its text: the provider segment itself and the canonical
 * utterance identity derived from it. Empty for a partial, or when the line's text was changed after the fact.
 */
export function cloudFinalLineFields(
  speech: Extract<CloudSpeechEvent, { type: 'segment' }> | undefined,
  text: string
): { speech?: Extract<CloudSpeechEvent, { type: 'segment' }>; utteranceId?: string; revision?: number } {
  return speech?.segment.final === true && speech.segment.text === text
    ? { speech, ...lineIdentityFromSpeech(speech) }
    : {}
}

export function cloudSpeechConsentMatches(
  engine: unknown,
  source: unknown,
  consent: CloudSpeechConsentAcknowledgement | undefined
): boolean {
  const requestedTracks: Track[] = Array.isArray(source)
    ? source
    : source === 'mic'
      ? ['microphone']
      : source === 'system'
        ? ['system']
        : source === 'both'
          ? ['microphone', 'system']
          : []
  return (
    !!consent &&
    !consent.onDeviceFallback &&
    consent.engine === engine &&
    consent.disclosureVersion === CLOUD_SPEECH_DISCLOSURE_VERSION &&
    requestedTracks.length > 0 &&
    requestedTracks.length === consent.requestedTracks.length &&
    requestedTracks.every((track, index) => consent.requestedTracks[index] === track)
  )
}

/** Construct only a capture-scoped request backed by the actual acquired-track snapshot. */
export function buildCloudSpeechStartRequest(input: {
  captureId: string
  capture: Capture
  language: string
  consent: CloudSpeechConsentAcknowledgement | undefined
}): CloudSpeechStartRequest | null {
  if (!input.consent || input.consent.onDeviceFallback || input.consent.engine !== input.capture.engine) return null
  if (input.consent.disclosureVersion !== CLOUD_SPEECH_DISCLOSURE_VERSION) return null
  if (
    input.consent.requestedTracks.length !== input.capture.requestedTracks.length ||
    !input.capture.requestedTracks.every((track, index) => input.consent?.requestedTracks[index] === track)
  )
    return null
  const parsed = CloudSpeechStartRequestSchema.safeParse({
    captureId: input.captureId,
    capture: {
      generation: input.capture.generation,
      engine: input.capture.engine,
      requestedTracks: [...input.capture.requestedTracks],
      capturedTracks: [...input.capture.capturedTracks]
    },
    language: input.language,
    consent: { accepted: true, disclosureVersion: CLOUD_SPEECH_DISCLOSURE_VERSION }
  })
  return parsed.success ? parsed.data : null
}
