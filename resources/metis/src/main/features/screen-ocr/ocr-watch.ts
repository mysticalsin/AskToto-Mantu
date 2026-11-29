/**
 * ocr-watch.ts — continuous on-device screen reading (COMPUTER-FR-24).
 *
 * One sample looks through the capture the caller already has (screen observation). It does not open a
 * second capture stack, and it never sends a frame or the text it reads to a cloud vision model: the only
 * read is the injected on-device reader (macOS Vision or Windows OCR).
 *
 * A sample is a no-op while Private View is on, while the screen-permission gate is closed, or while this
 * platform has no reader. An unchanged frame is not read again. A capture or read that fails resolves to
 * nothing read; it does not throw and it does not queue, so a slow or broken read cannot pile up on the UI.
 */

/** How often the background reader looks when on-device OCR is available. A warm read is far shorter than this. */
export const OCR_WATCH_INTERVAL_MS = 1_000

export interface OcrWatchFrame {
  image: string
  ocrImage?: string
  dispId?: number
  displayMismatch?: boolean
  observation?: { generation: number }
}

export type OcrWatchOutcome<T extends OcrWatchFrame> =
  | { kind: 'blocked' }
  | { kind: 'idle' }
  | { kind: 'unchanged'; frame: T; digest: number }
  | { kind: 'fresh'; frame: T; digest: number; key: string; text: string | null; failed: boolean }
  | { kind: 'unread'; message: string; name: string }

/** FNV-1a over the frame bytes. A false "same" only skips a re-read; it never invents text. */
export function frameDigest(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export interface OcrWatchDeps<T extends OcrWatchFrame> {
  /** The existing screen-observation capture. This module never captures on its own. */
  capture: () => Promise<T>
  /** On-device text of one frame, or null when the screen has nothing legible. */
  read: (frame: T) => Promise<string | null>
  privateViewOn: () => boolean
  /** The existing screen-permission gate. False: do not look. */
  screenAllowed: () => boolean
  /** False where this install has no on-device reader (no helper, or not macOS or Windows). */
  hasReader: () => boolean
}

export interface OcrWatch<T extends OcrWatchFrame> {
  /** One look. Never rejects. A second call while a look is in flight returns `idle` and does not capture. */
  sample: () => Promise<OcrWatchOutcome<T>>
  /** Keep this frame's key so the next identical sample skips the reader. */
  remember: (key: string) => void
  /** Drop the remembered frame (Private View, a lost grant, a window change, stop). */
  forget: () => void
}

function watchKey(frame: OcrWatchFrame, digest: number): string {
  const generation = frame.observation?.generation
  return `${generation ?? 'na'}:${digest}`
}

/**
 * The continuous reader. `sample` checks Private View and the screen gate before and after the capture,
 * skips a frame it has already accepted, and turns a thrown capture or read into an outcome.
 */
export function createOcrWatch<T extends OcrWatchFrame>(deps: OcrWatchDeps<T>): OcrWatch<T> {
  let busy = false
  let remembered: string | null = null

  const blocked = (): boolean => deps.privateViewOn() || !deps.screenAllowed()

  return {
    remember(key) {
      remembered = key
    },
    forget() {
      remembered = null
    },
    async sample() {
      if (blocked()) return { kind: 'blocked' }
      if (!deps.hasReader()) return { kind: 'idle' }
      if (busy) return { kind: 'idle' }
      busy = true
      try {
        let frame: T
        try {
          frame = await deps.capture()
        } catch (error) {
          const thrown = error instanceof Error ? error : new Error(String(error))
          return { kind: 'unread', message: thrown.message, name: thrown.name }
        }
        if (blocked()) return { kind: 'blocked' }
        const digest = frameDigest(frame.image)
        const key = watchKey(frame, digest)
        if (key === remembered) return { kind: 'unchanged', frame, digest }
        let text: string | null = null
        let failed = false
        try {
          text = await deps.read(frame)
        } catch {
          failed = true
          text = null
        }
        if (blocked()) return { kind: 'blocked' }
        const trimmed = text?.trim() ? text.trim() : null
        return { kind: 'fresh', frame, digest, key, text: trimmed, failed }
      } finally {
        busy = false
      }
    }
  }
}
