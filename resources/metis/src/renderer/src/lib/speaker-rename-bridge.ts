import type { SpeakerScope } from '@shared/speaker-identity-ipc'

/** What the live transcript offers the rename popover: which meeting it is capturing, and a way to rename its lines. */
export interface LiveSpeakerLines {
  startedAt(): number | undefined
  rename(from: string, to: string): void
  /** This is me or Not me: move the lines by the relabel map main answered with. */
  relabel(relabel: Record<string, string>): void
}

let current: LiveSpeakerLines | null = null

/**
 * The seam between the transcript hook that owns the live lines and the speaker chip that renames them, so neither
 * has to be threaded through the screens between them. One live transcript per window.
 */
export const liveSpeakerLines = {
  register(lines: LiveSpeakerLines): () => void {
    current = lines
    return () => {
      if (current === lines) current = null
    }
  },
  /** The live meeting's scope for a rename request, or null when nothing is capturing in this window. */
  scope(): SpeakerScope | null {
    const startedAt = current?.startedAt()
    return startedAt !== undefined && Number.isInteger(startedAt) && startedAt > 0 ? { kind: 'live', startedAt } : null
  },
  rename(from: string, to: string): void {
    current?.rename(from, to)
  },
  relabel(relabel: Record<string, string>): void {
    current?.relabel(relabel)
  }
}
