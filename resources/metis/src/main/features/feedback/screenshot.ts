/**
 * Capture only the window the caller passes (the overlay). Never the desktop, never another window.
 * The long side is at most 1600 px and the JPEG is at most 900 KB.
 */
import { nativeImage, type NativeImage } from 'electron'
import { FEEDBACK_SCREENSHOT_MAX_BYTES, FEEDBACK_SCREENSHOT_MAX_EDGE } from '@shared/feedback-contract'

export interface OverlayCapture {
  isDestroyed?: () => boolean
  webContents: {
    capturePage: () => Promise<{ toPNG: () => Buffer }>
    send?: (channel: string, payload: unknown) => void
  }
}

export async function captureOverlay(
  win: OverlayCapture
): Promise<{ jpeg: Buffer; width: number; height: number } | null> {
  try {
    if (win.isDestroyed?.()) return null
    const captured = await win.webContents.capturePage()
    const image = nativeImage.createFromBuffer(captured.toPNG())
    if (image.isEmpty()) return null
    const fitted = fitLongSide(image, FEEDBACK_SCREENSHOT_MAX_EDGE)
    const jpeg = jpegUnder(fitted, FEEDBACK_SCREENSHOT_MAX_BYTES)
    if (!jpeg) return null
    const size = fitted.getSize()
    return { jpeg, width: size.width, height: size.height }
  } catch {
    return null
  }
}

function fitLongSide(image: NativeImage, edge: number): NativeImage {
  const { width, height } = image.getSize()
  const long = Math.max(width, height)
  if (long <= edge || long === 0) return image
  const scale = edge / long
  let nextWidth = Math.max(1, Math.round(width * scale))
  let nextHeight = Math.max(1, Math.round(height * scale))
  if (Math.max(nextWidth, nextHeight) > edge) {
    if (nextWidth >= nextHeight) nextWidth = edge
    else nextHeight = edge
  }
  return image.resize({ width: nextWidth, height: nextHeight, quality: 'good' })
}

function jpegUnder(image: NativeImage, maxBytes: number): Buffer | null {
  let quality = 80
  let jpeg = image.toJPEG(quality)
  while (jpeg.length > maxBytes && quality > 10) {
    quality -= 10
    jpeg = image.toJPEG(quality)
  }
  return jpeg.length <= maxBytes ? jpeg : null
}
