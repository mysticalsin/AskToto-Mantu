/**
 * On-device OCR of one meeting window. Images stay in this process.
 * A missing Screen Recording grant, a blank frame, or a failed read is no name.
 */
import { desktopCapturer, systemPreferences } from 'electron'
import { observationsFromOcr, type SpeakerObservation } from '@shared/speaker-attribution'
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

export async function readMeetingWindowOcr(hint: { atMs: number; title?: string }): Promise<SpeakerObservation[]> {
  const title = (hint.title ?? '').trim().slice(0, 200)
  if (title.length < 2 || !screenGranted()) return []
  let image: string | null = null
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
    const thumb = source?.thumbnail
    if (!thumb || thumb.isEmpty()) return []
    const size = thumb.getSize()
    if (size.width < 16 || size.height < 16) return []
    image = thumb.toJPEG(80).toString('base64')
    height = size.height
  } catch {
    return []
  }
  const readLines = screenOcr.readLines
  if (!readLines || !image) return []
  try {
    const text = await within(readLines(image), OCR_TIMEOUT_MS)
    if (!text || text.lines.length === 0) return []
    return observationsFromOcr(text.lines, hint.atMs, [], height || text.height)
  } catch {
    return []
  }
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
