/**
 * Utility-process entry for screen frames. Resize, fingerprint, OCR and picture regions run here.
 * Main receives text and speaking scores, not pixels. One process stays up. Low priority. No names in logs.
 */
import { nativeImage, type NativeImage } from 'electron'
import { constants, setPriority } from 'node:os'
import { fingerprintBitmap, type FramePrint } from './features/screen-ocr/frame-fingerprint'
import { loadOcrNative } from './features/screen-ocr/ocr-native'
import { createOcrRead, reportServedEngine, RUST_READER_ENABLED, type OcrMode } from './features/screen-ocr/ocr-read'
import { createFrameDecodeMemo, encodeFrameCopies, type FrameImageOps } from './features/screen-ocr/frame-encode'
import { findPictureRegions, type NormalizedBox } from './features/screen-ocr/picture-regions'
import { formatScreenText, type ScreenText } from './features/screen-ocr/screen-layout'
import { scoreSpeakingTiles } from './features/speaker-from-screen/scores'
import { extractScreenLines } from './mac-helper'
import { createWinOcrReader, winOcrHelperPresent } from './features/screen-ocr/win-ocr'

const OCR_MAX_EDGE = 1920
const OCR_JPEG_QUALITY = 90
const VISION_JPEG_QUALITY = 78

try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
} catch {
  // Background priority is best effort when the OS refuses.
}

interface HostPort {
  on(event: 'message', listener: (event: { data?: unknown } | unknown) => void): unknown
  postMessage(message: Record<string, unknown>): void
  start?(): void
}

const port = (process as NodeJS.Process & { parentPort?: HostPort }).parentPort

const win = process.platform === 'win32' && winOcrHelperPresent() ? createWinOcrReader({ log: () => undefined }) : null

let winStopped = false
const stopWinOcr = (): void => {
  if (winStopped) return
  winStopped = true
  win?.stop()
}
process.once('SIGTERM', stopWinOcr)
process.once('disconnect', stopWinOcr)

/** One decoded JPEG. The bitmap is copied out of it once, the first time a step needs pixels. */
interface DecodedFrame {
  img: NativeImage
  width: number
  height: number
  bitmap(): Buffer | null
}

const hasNativeImage = Boolean(
  nativeImage &&
    typeof nativeImage.createFromBitmap === 'function' &&
    typeof nativeImage.createFromBuffer === 'function'
)

function fromBitmap(data: Uint8Array, width: number, height: number): NativeImage | null {
  if (!hasNativeImage) return null
  const img = nativeImage.createFromBitmap(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
    width,
    height,
    scaleFactor: 1
  })
  return img.isEmpty() ? null : img
}

function fromBase64(image: string): NativeImage | null {
  if (!hasNativeImage) return null
  const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
  return img.isEmpty() ? null : img
}

function decodeFrame(image: string): DecodedFrame | null {
  const img = fromBase64(image)
  if (!img) return null
  const { width, height } = img.getSize()
  if (width < 1 || height < 1) return null
  let pixels: Buffer | null | undefined
  return {
    img,
    width,
    height,
    bitmap() {
      if (pixels === undefined) {
        const data = img.toBitmap()
        pixels = data.length >= width * height * 4 ? data : null
      }
      return pixels
    }
  }
}

/** A read decodes its JPEG here once. OCR, picture regions and speaking tiles share it; it is dropped after the read. */
const decoded = createFrameDecodeMemo(decodeFrame)

const nativeOps: FrameImageOps<NativeImage> = {
  size: (img) => img.getSize(),
  resize: (img, width, height) => img.resize({ width, height, quality: 'best' }),
  jpeg: (img, quality) => img.toJPEG(quality),
  printOf
}

function wirePrint(print: FramePrint | null): { tiles: Array<{ bits: string; level: number }> } | null {
  if (!print || print.tiles.length === 0) return null
  return { tiles: print.tiles.map((tile) => ({ bits: tile.bits.toString(), level: tile.level })) }
}

function printOf(img: NativeImage): FramePrint | null {
  const small = img.resize({ width: 32, height: 32, quality: 'good' })
  const size = small.getSize()
  if (size.width < 1 || size.height < 1) return null
  return fingerprintBitmap(small.toBitmap(), size.width, size.height)
}

async function legacyLines(image: string): Promise<ScreenText | null> {
  if (process.platform === 'darwin') return extractScreenLines(image)
  if (!win) return null
  const result = await win.readLines(image)
  if (!result) return null
  return { width: result.width, height: result.height, lines: result.lines }
}

/** BGRA from main, for this read only. The utility process has no nativeImage, so it cannot decode JPEGs itself. */
let suppliedPixels: { data: Buffer; width: number; height: number } | null = null

function pixelsNow(image: string): { data: Buffer; width: number; height: number } | null {
  if (suppliedPixels && suppliedPixels.data.length >= suppliedPixels.width * suppliedPixels.height * 4) {
    return suppliedPixels
  }
  const frame = decoded.get(image)
  const data = frame?.bitmap()
  if (!frame || !data || data.length < frame.width * frame.height * 4) return null
  return { data, width: frame.width, height: frame.height }
}

function takeBitmap(msg: Record<string, unknown>): { data: Buffer; width: number; height: number } | null {
  const width = Number(msg.width)
  const height = Number(msg.height)
  const raw = msg.bitmap
  if (!(raw instanceof Uint8Array) || !(width >= 1) || !(height >= 1)) return null
  const data = Buffer.from(raw)
  if (data.length < width * height * 4) return null
  return { data, width, height }
}

const bridge = createOcrRead({
  // The addon loads here even when Electron nativeImage is missing. OCR still runs off the main thread.
  enabled: RUST_READER_ENABLED,
  loadNative: loadOcrNative,
  decode(image) {
    return pixelsNow(image)
  },
  async fallback(image) {
    const text = await legacyLines(image)
    if (!text) return null
    return {
      width: text.width,
      height: text.height,
      lines: text.lines.map((line) => ({ ...line, confidence: 1 })),
      engine: 'system',
      cache: 'fallback'
    }
  }
})

async function readLines(
  image: string,
  mode: OcrMode
): Promise<{ text: ScreenText | null; engine: 'rust' | 'system' | 'unset'; reason: string }> {
  // No pixels means the Rust reader cannot run. Use the system helper instead of returning a blank miss.
  if (RUST_READER_ENABLED && pixelsNow(image)) {
    const reading = await bridge.ocrRead(image, mode)
    const reported = reportServedEngine(reading, bridge.status())
    if (reading && reading.width >= 1 && reading.height >= 1) {
      return {
        text: {
          width: reading.width,
          height: reading.height,
          lines: reading.lines.map((line) => ({ text: line.text, x: line.x, y: line.y, w: line.w, h: line.h }))
        },
        engine: reported.engine,
        reason: reported.reason
      }
    }
  }
  const text = await legacyLines(image)
  const status = bridge.status()
  const reason = status.engine === 'rust' ? 'fallback' : status.reason === 'unloaded' ? 'load' : status.reason
  if (!text || text.width < 1 || text.height < 1) {
    return { text: null, engine: 'system', reason }
  }
  return { text, engine: 'system', reason }
}

function picturesOf(pixels: { data: Uint8Array; width: number; height: number }, text: ScreenText): NormalizedBox[] {
  if (text.width < 1 || text.height < 1) return []
  if (pixels.data.length < pixels.width * pixels.height * 4) return []
  const boxes = text.lines.map((line) => ({
    x: line.x / text.width,
    y: line.y / text.height,
    w: line.w / text.width,
    h: line.h / text.height
  }))
  return findPictureRegions({ data: pixels.data, width: pixels.width, height: pixels.height }, boxes)
}

function speakersOf(
  pixels: { data: Uint8Array; width: number; height: number },
  text: ScreenText
): { name: string; score: number }[] {
  try {
    return scoreSpeakingTiles({
      data: pixels.data,
      width: pixels.width,
      height: pixels.height,
      order: 'bgra',
      lines: text.lines
    })
  } catch {
    return []
  }
}

async function handle(raw: unknown): Promise<Record<string, unknown>> {
  const msg = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const id = typeof msg.id === 'string' ? msg.id : ''
  try {
    if (msg.type === 'fingerprint' && typeof msg.image === 'string') {
      const img = fromBase64(msg.image)
      return { id, type: 'result', print: img ? wirePrint(printOf(img)) : null }
    }
    if (msg.type === 'encode' && msg.bitmap instanceof Uint8Array) {
      const width = Number(msg.width)
      const height = Number(msg.height)
      const visionMaxEdge = Number(msg.visionMaxEdge)
      const img = fromBitmap(msg.bitmap, width, height)
      if (!img) return { id, type: 'result' }
      // A 5K or 4K frame is resampled once; both JPEGs and the print come from that smaller copy.
      const copies = encodeFrameCopies(nativeOps, img, {
        visionMaxEdge,
        ocrMaxEdge: OCR_MAX_EDGE,
        visionQuality: VISION_JPEG_QUALITY,
        ocrQuality: OCR_JPEG_QUALITY
      })
      if (!copies) return { id, type: 'result' }
      return {
        id,
        type: 'result',
        image: copies.vision.image,
        width: copies.vision.width,
        height: copies.vision.height,
        ...(copies.ocr ? { ocrImage: copies.ocr.image } : {}),
        print: wirePrint(copies.print)
      }
    }
    if (msg.type === 'read' && typeof msg.image === 'string') {
      const mode = msg.mode === 'accurate' ? 'accurate' : 'fast'
      suppliedPixels = takeBitmap(msg)
      try {
        const read = await readLines(msg.image, mode)
        const engine = read.engine
        const reason = read.reason
        const pixels = read.text ? pixelsNow(msg.image) : null
        if (!read.text) return { id, type: 'result', text: null, pictures: [], flat: null, engine, reason }
        const pictures = pixels ? picturesOf(pixels, read.text) : []
        const speakers = pixels ? speakersOf(pixels, read.text) : []
        return {
          id,
          type: 'result',
          text: read.text,
          pictures,
          flat: formatScreenText(read.text, pictures),
          engine,
          reason,
          ...(speakers.length ? { speakers } : {})
        }
      } finally {
        suppliedPixels = null
        decoded.clear()
      }
    }
    return { id, type: 'error' }
  } catch {
    return { id, type: 'error' }
  }
}

if (port) {
  const reported = bridge.probe()
  port.postMessage({
    type: 'engine',
    engine: reported.engine === 'rust' || reported.engine === 'system' ? reported.engine : 'unset',
    reason: reported.reason,
    canEncode: hasNativeImage
  })
  let queue: Promise<void> = Promise.resolve()
  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    queue = queue.then(() => handle(raw).then((reply) => port.postMessage(reply)))
  })
  port.start?.()
  // Prewarm Apple Vision's CoreML/ANE accurate recognizer asynchronously on a tiny 32x32 blank
  // frame so the first user-triggered Capture Screen / Summarize Screen responds in ~75 ms instead
  // of paying the 15-25 s cold CoreML graph compilation penalty during an interactive click.
  if (reported.engine === 'rust' && process.platform === 'darwin') {
    const prewarmTimer = setTimeout(() => {
      queue = queue.then(async () => {
        try {
          suppliedPixels = { data: Buffer.alloc(32 * 32 * 4, 240), width: 32, height: 32 }
          await bridge.ocrRead('prewarm', 'accurate')
        } catch {
          // Best-effort prewarm only.
        } finally {
          suppliedPixels = null
        }
      })
    }, 250)
    prewarmTimer.unref?.()
  }
}
