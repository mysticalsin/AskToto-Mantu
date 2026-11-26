import type { SpeechRoute } from '@shared/speech-route'

/**
 * The speech route of the meeting that is running, or just ended, in this window (LS-2, S8). Listen writes it when a
 * meeting continues on the on-device backup; Review reads it for a meeting that has no saved file yet. A saved
 * meeting carries its route in its own frontmatter instead, so this holds one small value and never any text.
 */
export interface LiveSpeechRoute {
  startedAt: number
  route: SpeechRoute
}

let current: LiveSpeechRoute | null = null
const listeners = new Set<() => void>()

export const liveSpeechRoute = {
  get: (): LiveSpeechRoute | null => current,
  set(value: LiveSpeechRoute): void {
    current = value
    for (const listener of [...listeners]) listener()
  },
  clear(): void {
    if (current === null) return
    current = null
    for (const listener of [...listeners]) listener()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}
