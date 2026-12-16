import { desktopCapturer, screen, systemPreferences } from 'electron'
import type { ScreenRegion } from '@shared/screen-observation'
import { cropNormalizedRegion } from '../features/screen-observation/crop'
import type { OcrCopy, ocrCapture as ocrCaptureObj, screenOcr as screenOcrObj } from '../features/screen-ocr/host'
import {
  matchDisplaySource,
  resolveSourceDisplayId,
  selectReadableDisplayCapture
} from '../features/screen-ocr/multi-display-fallback'
import { noteScreenCaptureOutcome } from '../platform-perms'
import { getScreenSourcesWithRetry, isUsableScreenSource, screenCaptureUnavailableMessage } from '../screen-capture'

export type CapturedScreen = {
  image: string
  width: number
  height: number
  dispId: number
  displayMismatch: boolean
}

export interface CaptureScreenshotDeps {
  ocrCapture: typeof ocrCaptureObj
  screenOcr: typeof screenOcrObj
  notePermissionOutcome: (ok: boolean) => void
  interactiveCaptureDepth: () => number
  logWarn: (message: string) => void
  auditLog: (event: string, data: Record<string, unknown>) => void
}

export interface CapturedDisplayFrame {
  disp: Electron.Display
  src: Electron.DesktopCapturerSource
  matched: Electron.DesktopCapturerSource | undefined
  switchedDisplay: boolean
  encoded: {
    image: string
    width: number
    height: number
    ocrImage?: OcrCopy['ocrImage']
    print?: OcrCopy['print'] | null
  }
}

/**
 * Captures and encodes one frame from the requested display (optionally cropped to a normalized region),
 * handling multi-display matching, readable-display fallback, and Screen Recording permission feedback.
 */
export async function captureAndEncodeDisplayFrame(
  displayId: number,
  region: ScreenRegion | undefined,
  deps: CaptureScreenshotDeps
): Promise<CapturedDisplayFrame> {
  const { ocrCapture, screenOcr, notePermissionOutcome, interactiveCaptureDepth, logWarn, auditLog } = deps
  const allDisplays = screen.getAllDisplays()
  const disp = allDisplays.find(({ id }) => id === displayId)
  if (!disp) throw new Error('The selected display changed before Métis could capture it. Try again.')
  const sf = disp.scaleFactor || 1
  const VISION_MAX_EDGE = 960
  const CAPTURE_EDGE = ocrCapture.maxEdge(VISION_MAX_EDGE)
  const fullW = Math.round(disp.size.width * sf)
  const fullH = Math.round(disp.size.height * sf)
  const capScale = region ? 1 : Math.min(1, CAPTURE_EDGE / Math.max(fullW, fullH))
  const thumbnailSize =
    !region && allDisplays.length > 1
      ? { width: CAPTURE_EDGE, height: CAPTURE_EDGE }
      : {
          width: Math.max(1, Math.round(fullW * capScale)),
          height: Math.max(1, Math.round(fullH * capScale))
        }

  const accessStatus = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
  if (process.platform === 'darwin' && accessStatus !== 'granted' && accessStatus !== 'not-determined') {
    throw new Error(screenCaptureUnavailableMessage(process.platform, accessStatus))
  }

  const sources = await getScreenSourcesWithRetry(
    () => desktopCapturer.getSources({ types: ['screen'], thumbnailSize }),
    isUsableScreenSource,
    {
      onError: (error, attempt) =>
        logWarn(
          `[capture] getSources failed (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}`
        )
    }
  )

  noteScreenCaptureOutcome(sources.length > 0)
  notePermissionOutcome(sources.length > 0)

  let matched = matchDisplaySource(sources, disp.id, allDisplays)
  if (!matched && sources.length > 1) {
    auditLog('capture.display_mismatch', {
      requested: String(disp.id),
      available: sources.map((s) => resolveSourceDisplayId(s))
    })
    throw new Error('Métis could not identify the selected display. Check your display connection and try again.')
  }

  let src = matched ?? sources[0]
  if (!src) {
    const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
    throw new Error(screenCaptureUnavailableMessage(process.platform, status))
  }

  const encodeThumbnail = (source: (typeof sources)[number]) => {
    let thumb = source.thumbnail
    if (region) thumb = cropNormalizedRegion(thumb, region)
    const sz = thumb.getSize()
    const bitmap = ocrCapture.prefersMainEncode?.() ? new Uint8Array(0) : thumb.toBitmap()
    return ocrCapture.encodeFrame(bitmap, sz.width, sz.height, VISION_MAX_EDGE, thumb)
  }

  let encoded: Awaited<ReturnType<typeof encodeThumbnail>>
  let switchedDisplay = false
  if (!region && interactiveCaptureDepth() > 0 && sources.length > 1) {
    const picked = await selectReadableDisplayCapture({
      src,
      matched,
      sources,
      primaryDisplayId: screen.getPrimaryDisplay().id,
      encodeSource: encodeThumbnail,
      readText: screenOcr.read ?? null
    })
    src = picked.src
    matched = picked.matched
    switchedDisplay = picked.switched
    encoded = picked.encoded as Awaited<ReturnType<typeof encodeThumbnail>>
  } else {
    encoded = await encodeThumbnail(src)
  }

  if (!encoded || encoded.width < 1 || encoded.height < 1 || !encoded.image) {
    throw new Error('Screen capture returned an empty image. Try again in a moment.')
  }

  return { disp, src, matched, switchedDisplay, encoded }
}
