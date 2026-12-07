/**
 * The copy a dictation falls back to when its words cannot be typed into the field (it refuses typing, or it changed
 * while the person spoke). The person then pastes them where they want them, instead of the dictation being lost.
 *
 * It only writes, and only text the session hands over after the field refused it (never from a secure field, never an
 * uncertain write). It checks that the write stuck, because another app may own the shared buffer for a moment.
 */
import { clipboard } from 'electron'

export interface RescuePort {
  writeText(text: string): void
  readText(): string
}

/** Far longer than a 15 second dictation can produce; anything longer is not ours. */
const MAX_CHARS = 100_000

export function createDictationRescue(port: RescuePort = clipboard): { copy(text: string): boolean } {
  return {
    copy(text) {
      if (text.trim().length === 0 || text.length > MAX_CHARS) return false
      try {
        port.writeText(text)
        return port.readText() === text
      } catch {
        return false
      }
    }
  }
}
