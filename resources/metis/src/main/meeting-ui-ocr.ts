/**
 * On-device OCR and active-speaker highlight fusion for one meeting window.
 * Images and pixel buffers stay in this process.
 * A missing Screen Recording grant, a blank frame, or a failed read is no name.
 */
import { desktopCapturer, systemPreferences } from 'electron'
import {
  TEAMS_RING_OCR_KILL_SWITCH,
  detectTeamsActiveSpeakers,
  foldSpeakerName,
  observationsFromOcr,
  type OcrTextLine,
  type SpeakerObservation
} from '@shared/speaker-attribution'
import { screenOcr } from './features/screen-ocr/host'

const THUMB = { width: 1280, height: 720 }
const OCR_TIMEOUT_MS = 2_500

/** Windows has no per-app screen consent. macOS must already be granted. Other platforms stay off. */
export function meetingOcrAllowed(platform: string, screenStatus: string | null): boolean {
  if (platform === 'win32') return true
  if (platform !== 'darwin') return false
  return screenStatus === 'granted'
}

/**
 * Shortest window title that contains the meeting title.
 * A longer window that merely mentions the meeting loses to the meeting window itself.
 */
export function pickMeetingWindowTitle(names: readonly string[], title: string): string | null {
  const needle = title.trim()
  if (needle.length < 2) return null
  let best: string | null = null
  for (const name of names) {
    if (typeof name !== 'string' || !name.includes(needle)) continue
    if (!best || name.length < best.length) best = name
  }
  return best
}

export async function readMeetingWindowOcr(hint: {
  atMs: number
  title?: string
  roster?: readonly string[]
}): Promise<SpeakerObservation[]> {
  const title = (hint.title ?? '').trim().slice(0, 200)
  if (title.length < 2 || !screenGranted()) return []
  let image: string | null = null
  let bitmap: Uint8Array | null = null
  let width = 0
  let height = 0
  try {
    const sources = await within(
      desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: THUMB,
        fetchWindowIcons: false
      }),
      OCR_TIMEOUT_MS
    )
    if (!sources) return []
    const picked = pickMeetingWindowTitle(
      sources.map((item) => item.name),
      title
    )
    const source = picked ? sources.find((item) => item.name === picked) : undefined
    const thumb = source?.thumbnail as
      | {
          isEmpty(): boolean
          getSize(): { width: number; height: number }
          toJPEG(quality: number): Buffer
          toBitmap?: () => Buffer
        }
      | undefined
    if (!thumb || thumb.isEmpty()) return []
    const size = thumb.getSize()
    if (size.width < 16 || size.height < 16) return []
    image = thumb.toJPEG(80).toString('base64')
    width = size.width
    height = size.height
    if (process.env[TEAMS_RING_OCR_KILL_SWITCH] !== '1' && typeof thumb.toBitmap === 'function') {
      try {
        const raw = thumb.toBitmap()
        if (raw && raw.byteLength >= width * height * 4) {
          bitmap = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        }
      } catch {
        bitmap = null
      }
    }
  } catch {
    return []
  }
  const readLines = screenOcr.readLines
  if (!readLines || !image) return []
  try {
    const text = await within(readLines(image), OCR_TIMEOUT_MS)
    if (!text || text.lines.length === 0) return []
    const roster = hint.roster ?? []
    const captions = observationsFromOcr(text.lines, hint.atMs, roster, height || text.height)
    if (!bitmap || width < 16 || height < 16) return captions
    const lines = scaleLines(text.lines, text.width, text.height, width, height)
    const visual = detectTeamsActiveSpeakers({ data: bitmap, width, height, format: 'bgra' }, lines, roster)
    if (!visual.overlap && visual.active.length === 1) {
      const name = visual.active[0].name
      const folded = foldSpeakerName(name)
      if (!captions.some((item) => foldSpeakerName(item.name) === folded)) {
        return [...captions, { atMs: hint.atMs, kind: 'tile', name }]
      }
    }
    return captions
  } catch {
    return []
  }
}

function scaleLines(
  lines: readonly OcrTextLine[],
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): readonly OcrTextLine[] {
  if (!(srcW > 0) || !(srcH > 0) || (srcW === dstW && srcH === dstH)) return lines
  const sx = dstW / srcW
  const sy = dstH / srcH
  return lines.map((l) => ({ text: l.text, x: l.x * sx, y: l.y * sy, w: l.w * sx, h: l.h * sy }))
}

function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  const guarded = work.then(
    (value) => value,
    () => null
  )
  return Promise.race([guarded, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function screenGranted(): boolean {
  if (process.platform !== 'darwin') return meetingOcrAllowed(process.platform, null)
  try {
    return meetingOcrAllowed(process.platform, systemPreferences.getMediaAccessStatus('screen'))
  } catch {
    return false
  }
}
