/**
 * Main-process NativeImage helpers for screen OCR. Kept out of host.ts so the host stays a pure
 * OCR-text router (ocr-only.contract.test.ts). Electron's utilityProcess has no nativeImage, so
 * these run only in main and every helper degrades to null when nativeImage is unavailable.
 */
import { nativeImage, type NativeImage } from 'electron'
import type { FrameImageOps } from './frame-encode'
import { fingerprintBitmap, type FramePrint } from './frame-fingerprint'

export function hasMainNativeImage(): boolean {
  return Boolean(nativeImage && typeof nativeImage.createFromBuffer === 'function')
}

export const mainNativeOps: FrameImageOps<NativeImage> = {
  size: (img) => img.getSize(),
  resize: (img, width, height) => img.resize({ width, height, quality: 'good' }),
  jpeg: (img, quality) => img.toJPEG(quality),
  printOf: (img) => {
    const small = img.resize({ width: 32, height: 32, quality: 'good' })
    const sz = small.getSize()
    return sz.width >= 1 && sz.height >= 1 ? fingerprintBitmap(small.toBitmap(), sz.width, sz.height) : null
  }
}

/** Luma print of a base64 frame in main, for when the utility process could not compute it. */
export function mainFingerprintBase64(image: string): FramePrint | null {
  if (!hasMainNativeImage()) return null
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
    if (img.isEmpty()) return null
    return mainNativeOps.printOf(img)
  } catch {
    return null
  }
}

/**
 * BGRA pixels for the OCR utility process. Decoding stays on main because the utility process has no
 * nativeImage. The Rust reader itself must run off main: host.ts never calls it.
 */
export function decodeMainFrame(image: string): { data: Uint8Array; width: number; height: number } | null {
  if (!hasMainNativeImage() || !image.trim()) return null
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return null
    const size = img.getSize()
    const width = size?.width ?? 0
    const height = size?.height ?? 0
    if (width < 1 || height < 1) return null
    const raw = img.toBitmap()
    if (!raw || raw.length < width * height * 4) return null
    return { data: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), width, height }
  } catch {
    return null
  }
}
