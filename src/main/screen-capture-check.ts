/**
 * Screen-capture self-check runner.
 *
 * Probe pass: OS capture only (probeScreenCapture / desktopCapturer).
 * Vision pass: one on-device OCR read of the frame. No model and no failover.
 * Never routes through askStart (overlay chat) and never pushes to a teammate / CRM.
 */

import {
  formatProbeMessage,
  formatVisionMessage,
  interpretVisionReply,
  planScreenCaptureCheck,
  type ScreenCheckPass,
  type VisionBackend,
  type VisionCheckContext
} from '@shared/screen-capture-check'

export interface ScreenCaptureCheckResult {
  ok: boolean
  pass: ScreenCheckPass
  backend?: 'probe' | VisionBackend
  backendLabel?: string
  failedOver?: boolean
  message: string
  preview?: string
}

export interface VisionAskResult {
  text: string
  label: string
}

export interface ScreenCaptureCheckDeps {
  probe: () => Promise<boolean>
  capture: () => Promise<{ image: string }>
  askVision: (backend: VisionBackend, image: string) => Promise<VisionAskResult>
  context: VisionCheckContext
}

/** Collect a one-shot vision stream. Isolated from askStart — nothing is painted on the overlay. */
export function collectVisionStream(
  start: (handlers: {
    onDelta: (text: string) => void
    onDone: () => void
    onError: (message: string) => void
  }) => { abort: () => void }
): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    start({
      onDelta: (chunk) => {
        text += chunk
      },
      onDone: () => resolve(text.trim()),
      onError: (message) => reject(new Error(message))
    })
  })
}

export async function runScreenCaptureCheck(
  pass: ScreenCheckPass,
  deps: ScreenCaptureCheckDeps
): Promise<ScreenCaptureCheckResult> {
  const plan = planScreenCaptureCheck(pass, deps.context)

  if (plan.pass === 'probe') {
    const ok = await deps.probe()
    return {
      ok,
      pass: 'probe',
      backend: 'probe',
      backendLabel: 'OS probe',
      message: formatProbeMessage(ok)
    }
  }

  let image: string
  try {
    image = (await deps.capture()).image
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      pass: 'vision',
      message: formatVisionMessage({
        ok: false,
        reason: reason || 'Could not capture a frame.'
      })
    }
  }
  if (!image) {
    return {
      ok: false,
      pass: 'vision',
      message: formatVisionMessage({ ok: false, reason: 'Capture returned an empty frame.' })
    }
  }

  try {
    const { text, label } = await deps.askVision('local', image)
    const verdict = interpretVisionReply(text)
    if (verdict.sawShot) {
      return {
        ok: true,
        pass: 'vision',
        backend: 'local',
        backendLabel: label,
        failedOver: false,
        message: formatVisionMessage({ ok: true, backendLabel: label }),
        preview: verdict.preview
      }
    }
    return {
      ok: false,
      pass: 'vision',
      backend: 'local',
      backendLabel: label,
      failedOver: false,
      message: formatVisionMessage({
        ok: false,
        backendLabel: label,
        reason: verdict.preview ? `Reader said: ${verdict.preview}` : 'The reader found nothing readable.'
      }),
      preview: verdict.preview
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      pass: 'vision',
      backend: 'local',
      failedOver: false,
      message: formatVisionMessage({ ok: false, reason })
    }
  }
}
