/**
 * Speaker identity actions behind the rename popover and the Speakers settings: rename a voice (in the live meeting or
 * in a saved one), remember it, suggestions from the invite, and the saved voices list. Everything the outside world
 * provides comes in through `SpeakerIdentityDeps`, so the sequence is testable on its own.
 *
 * Audit events carry counts only, never a name. Suggestions are returned to the window and never written anywhere.
 */
import type {
  SpeakerDeleteResult,
  SpeakerProfilesResult,
  SpeakerRenameRequest,
  SpeakerRenameResult,
  SpeakerScope,
  SpeakerSuggestions
} from '@shared/speaker-identity-ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import type { SpeakerId } from '../../speaker-id-types'
import type { MeetingPrintsStore } from './meeting-prints'

export interface SpeakerIdentityDeps {
  /** True while speaker identification is on (applies the privacy policy on the way). */
  speakerEnabled(): boolean
  /** True while the user has opted in to saving voiceprints. */
  saveVoiceprints(): boolean
  /** The speaker identifier, built on first use. */
  speakerId(): SpeakerId
  /** The speaker identifier only if it already exists. */
  existingSpeakerId(): SpeakerId | null
  safeMeetingBasename(file: string): string | null
  recallRead(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[]; startedAt?: number }>
  updateTranscript(file: string, lines: TranscriptLine[]): Promise<{ ok: boolean; error?: string }>
  /** Queue the brain's extraction again after a saved transcript changed. Best effort. */
  afterTranscriptRewrite(file: string): Promise<unknown>
  prints: MeetingPrintsStore
  suggest(startedAt: number): Promise<SpeakerSuggestions>
  audit(event: 'speaker.renamed' | 'speaker.voice_deleted', data: Record<string, number>): void
}

export interface SpeakerIdentityService {
  rename(request: SpeakerRenameRequest): Promise<SpeakerRenameResult>
  suggestions(scope: SpeakerScope): Promise<SpeakerSuggestions>
  profiles(): Promise<SpeakerProfilesResult>
  deleteProfile(name: string): Promise<SpeakerDeleteResult>
  forgetAll(): Promise<SpeakerDeleteResult>
}

/** Seam: every action answers that it is not available yet. */
export function createSpeakerIdentityService(_deps: SpeakerIdentityDeps): SpeakerIdentityService {
  return {
    rename: async () => ({ ok: false, reason: 'unavailable' }),
    suggestions: async () => ({ source: 'none', names: [] }),
    profiles: async () => ({ ok: false, reason: 'unavailable' }),
    deleteProfile: async () => ({ ok: false, reason: 'unavailable' }),
    forgetAll: async () => ({ ok: false, reason: 'unavailable' })
  }
}
