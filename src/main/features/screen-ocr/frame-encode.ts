/**
 * The frame helper's image work, written against a small image interface so it is testable without Electron.
 *
 * Encode resamples a large frame once per target edge, then takes the JPEG copies and the luma print from that
 * smaller copy. Read decodes a JPEG once, however many steps (OCR, picture regions, speaking tiles) look at it.
 */
import type { FramePrint } from './frame-fingerprint'

export interface FrameImageOps<I> {
  size(img: I): { width: number; height: number }
  resize(img: I, width: number, height: number): I
  jpeg(img: I, quality: number): Uint8Array
  printOf(img: I): FramePrint | null
}

export interface EncodedCopy {
  image: string
  width: number
  height: number
}

export interface EncodedCopies {
  vision: EncodedCopy
  ocr: EncodedCopy | null
  print: FramePrint | null
}

export interface EncodeOptions {
  visionMaxEdge: number
  ocrMaxEdge: number
  visionQuality: number
  ocrQuality: number
}

const toBase64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

/** The vision JPEG, the sharper OCR JPEG when the frame is larger than the vision edge, and the print. */
export function encodeFrameCopies<I>(ops: FrameImageOps<I>, img: I, opts: EncodeOptions): EncodedCopies | null {
  const full = ops.size(img)
  const edge = Math.max(full.width, full.height)
  if (!(full.width >= 1 && full.height >= 1)) return null
  const fitted = new Map<number, I>()
  const fit = (maxEdge: number): I => {
    if (!(maxEdge > 0) || edge <= maxEdge) return img
    const held = fitted.get(maxEdge)
    if (held) return held
    const scale = maxEdge / edge
    const next = ops.resize(
      img,
      Math.max(1, Math.round(full.width * scale)),
      Math.max(1, Math.round(full.height * scale))
    )
    fitted.set(maxEdge, next)
    return next
  }
  const encode = (source: I, quality: number): EncodedCopy | null => {
    const bytes = ops.jpeg(source, quality)
    const out = ops.size(source)
    if (out.width < 1 || out.height < 1 || bytes.length < 1) return null
    return { image: toBase64(bytes), width: out.width, height: out.height }
  }
  const vision = encode(fit(opts.visionMaxEdge), opts.visionQuality)
  if (!vision) return null
  const ocr = edge > opts.visionMaxEdge ? encode(fit(opts.ocrMaxEdge), opts.ocrQuality) : null
  // The 32 px print reads the same from any copy at or above 32 px; the smallest one costs the least.
  const print = ops.printOf(fit(Math.min(opts.visionMaxEdge, opts.ocrMaxEdge)))
  return { vision, ocr, print }
}

/** One decoded frame, held until the next frame or `clear`. A thrown decode is not held. */
export function createFrameDecodeMemo<F>(decode: (image: string) => F | null): {
  get(image: string): F | null
  clear(): void
} {
  let heldImage: string | null = null
  let held: F | null = null
  return {
    get(image) {
      if (heldImage !== null && heldImage === image) return held
      const next = decode(image)
      heldImage = image
      held = next
      return next
    },
    clear() {
      heldImage = null
      held = null
    }
  }
}
