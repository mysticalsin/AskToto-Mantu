/**
 * Voice embeddings kept from recent meetings, so a speaker renamed in Review can still become a saved voice after the
 * live session is gone. A biometric at-rest file, so it is as guarded as the voiceprint store: written only while
 * speaker identification and "save voiceprints" are both on, sealed, capped at 20 meetings, expired after 14 days
 * (checked when read or written, no timer), and removed by forget-all, the off switch sweep and the data-rights eraser.
 */
import type { SpeakerSessionPrint } from '../../speaker-id-types'

export const MEETING_PRINTS_FILE = 'voiceprint-meetings.bin'
export const MEETING_PRINTS_MAX_MEETINGS = 20
export const MEETING_PRINTS_TTL_MS = 14 * 24 * 60 * 60 * 1000

export interface MeetingPrintsDeps {
  /** Absolute path of the sealed file. */
  path(): string
  seal: { encrypt(text: string): Buffer; decrypt(buf: Buffer): string }
  /** True only while speaker identification and saving voiceprints are both on. Asked at every read and write. */
  enabled(): boolean
  now(): number
  warn?(message: string): void
}

export interface MeetingPrintsStore {
  /** Keep what a live session heard, keyed by the saved meeting's file name. False when nothing was written. */
  put(meeting: string, prints: readonly SpeakerSessionPrint[]): Promise<boolean>
  /** The meeting's prints, or null when absent, expired, or while the feature is off (which also removes the file). */
  get(meeting: string): Promise<SpeakerSessionPrint[] | null>
  /** Drop one label of a meeting once it has been used. */
  consume(meeting: string, label: string): Promise<void>
  /** Remove the file. */
  clear(): Promise<void>
}

/** Seam: keeps nothing. */
export function createMeetingPrintsStore(_deps: MeetingPrintsDeps): MeetingPrintsStore {
  return {
    put: async () => false,
    get: async () => null,
    consume: async () => undefined,
    clear: async () => undefined
  }
}
