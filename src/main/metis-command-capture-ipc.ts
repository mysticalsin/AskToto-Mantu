import { MetisCommandCapture } from './metis-command-capture'

type CaptureIpcEvent = { sender: { id: number } }
type UnavailableReason = 'authorization_required' | 'model_unavailable' | 'meeting_in_progress'

type CaptureIpcDeps<Event extends CaptureIpcEvent> = {
  capture: MetisCommandCapture
  assertMainWindow: (event: Event) => void
  canBegin: () => UnavailableReason | null
  onBegin?: () => void
  onCancel?: () => void
}

function validCaptureId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

function exactPayload(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === keys[index])
}

/** No text-ingest endpoint exists: only an explicit lease and bounded PCM can reach local ASR. */
export function makeMetisCommandCaptureHandlers<Event extends CaptureIpcEvent>(deps: CaptureIpcDeps<Event>) {
  return {
    begin(event: Event) {
      deps.assertMainWindow(event)
      const unavailable = deps.canBegin()
      if (unavailable) return { ok: false as const, reason: unavailable }
      const lease = deps.capture.begin(event.sender.id)
      if (lease.ok) deps.onBegin?.()
      return lease
    },
    async finish(event: Event, raw: unknown) {
      deps.assertMainWindow(event)
      if (!exactPayload(raw, ['captureId', 'samples']) || !validCaptureId(raw.captureId) || !(raw.samples instanceof Float32Array)) {
        return { ok: false as const, reason: 'invalid_capture' }
      }
      const unavailable = deps.canBegin()
      if (unavailable) {
        if (deps.capture.cancel(event.sender.id, raw.captureId).ok) deps.onCancel?.()
        return { ok: false as const, reason: unavailable }
      }
      return deps.capture.finish(event.sender.id, raw.captureId, raw.samples)
    },
    cancel(event: Event, raw: unknown) {
      deps.assertMainWindow(event)
      if (!exactPayload(raw, ['captureId']) || !validCaptureId(raw.captureId)) {
        return { ok: false as const, reason: 'invalid_capture' }
      }
      const result = deps.capture.cancel(event.sender.id, raw.captureId)
      if (result.ok) deps.onCancel?.()
      return result
    }
  }
}
