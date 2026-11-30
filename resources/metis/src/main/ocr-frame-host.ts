/**
 * Utility-process entry for screen frames. Resize, fingerprint, OCR and picture regions run here.
 * Main receives text and speaking scores, not pixels. One process stays up. Low priority. No names in logs.
 */
import { nativeImage, type NativeImage } from 'electron'
import { constants, setPriority } from 'node:os'
import { fingerprintBitmap, type FramePrint } from './features/screen-ocr/frame-fingerprint'
import { loadOcrNative } from './features/screen-ocr/ocr-native'
import { createOcrRead, reportServedEngine, RUST_READER_ENABLED, type OcrMode } from './features/screen-ocr/ocr-read'
import { findPictureRegions, type NormalizedBox } from './features/screen-ocr/picture-regions'
import { formatScreenText, type ScreenText } from './features/screen-ocr/screen-layout'
import { scoreSpeakingTiles } from './features/speaker-from-screen/scores'
import { extractScreenLines } from './mac-helper'
import { createWinOcrReader, winOcrHelperPresent } from './features/screen-ocr/win-ocr'

const OCR_MAX_EDGE = 1280
const OCR_JPEG_QUALITY = 90
const VISION_JPEG_QUALITY = 72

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

function speakingScores(img: NativeImage, text: ScreenText): { name: string; score: number }[] {
  try {
    const size = img.getSize()
    if (size.width < 1 || size.height < 1) return []
    const data = img.toBitmap()
    if (data.length < size.width * size.height * 4) return []
    return scoreSpeakingTiles({
      data,
      width: size.width,
      height: size.height,
      order: 'bgra',
      lines: text.lines
    })
  } catch {
    return []
  }
}

function fromBitmap(data: Uint8Array, width: number, height: number): NativeImage | null {
  const img = nativeImage.createFromBitmap(Buffer.from(data), { width, height, scaleFactor: 1 })
  return img.isEmpty() ? null : img
}

function fromBase64(image: string): NativeImage | null {
  const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
  return img.isEmpty() ? null : img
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

function jpeg(
  img: NativeImage,
  maxEdge: number,
  quality: number
): { image: string; width: number; height: number } | null {
  let current = img
  const size = current.getSize()
  const edge = Math.max(size.width, size.height)
  if (edge > maxEdge && edge > 0) {
    const scale = maxEdge / edge
    current = current.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'best'
    })
  }
  const bytes = current.toJPEG(quality)
  const out = current.getSize()
  if (out.width < 1 || out.height < 1 || bytes.length < 1) return null
  return { image: bytes.toString('base64'), width: out.width, height: out.height }
}

async function legacyLines(image: string): Promise<ScreenText | null> {
  if (process.platform === 'darwin') return extractScreenLines(image)
  if (!win) return null
  const result = await win.readLines(image)
  if (!result) return null
  return { width: result.width, height: result.height, lines: result.lines }
}

const bridge = createOcrRead({
  enabled: RUST_READER_ENABLED,
  loadNative: loadOcrNative,
  decode(image) {
    const img = fromBase64(image)
    if (!img) return null
    const size = img.getSize()
    if (size.width < 1 || size.height < 1) return null
    const data = img.toBitmap()
    if (data.length < size.width * size.height * 4) return null
    return { data, width: size.width, height: size.height }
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
  const reading = await bridge.ocrRead(image, mode)
  const reported = reportServedEngine(reading, bridge.status())
  if (!reading || reading.width < 1 || reading.height < 1) {
    return { text: null, engine: reported.engine, reason: reported.reason }
  }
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

function picturesOf(img: NativeImage, text: ScreenText): NormalizedBox[] {
  const size = img.getSize()
  if (size.width < 1 || size.height < 1 || text.width < 1 || text.height < 1) return []
  const boxes = text.lines.map((line) => ({
    x: line.x / text.width,
    y: line.y / text.height,
    w: line.w / text.width,
    h: line.h / text.height
  }))
  return findPictureRegions({ data: img.toBitmap(), width: size.width, height: size.height }, boxes)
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
      const vision = jpeg(img, visionMaxEdge, VISION_JPEG_QUALITY)
      if (!vision) return { id, type: 'result' }
      const edge = Math.max(width, height)
      const ocr = edge > visionMaxEdge ? jpeg(img, OCR_MAX_EDGE, OCR_JPEG_QUALITY) : null
      return {
        id,
        type: 'result',
        image: vision.image,
        width: vision.width,
        height: vision.height,
        ...(ocr ? { ocrImage: ocr.image } : {}),
        print: wirePrint(printOf(img))
      }
    }
    if (msg.type === 'read' && typeof msg.image === 'string') {
      const mode = msg.mode === 'accurate' ? 'accurate' : 'fast'
      const img = fromBase64(msg.image)
      const read = await readLines(msg.image, mode)
      const engine = read.engine
      const reason = read.reason
      if (!img || !read.text) return { id, type: 'result', text: null, pictures: [], flat: null, engine, reason }
      const pictures = picturesOf(img, read.text)
      const speakers = speakingScores(img, read.text)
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
    reason: reported.reason
  })
  let queue: Promise<void> = Promise.resolve()
  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    queue = queue.then(() => handle(raw).then((reply) => port.postMessage(reply)))
  })
  port.start?.()
}
