/**
 * Speaker identity channels: rename a speaker, suggestions from the invite, and the saved voices list. One contract
 * for main, preload and the renderer, kept out of `ipc.ts` so that file stays flat.
 */
import { z } from 'zod'

export const SPEAKER_IDENTITY_IPC = {
  rename: 'speaker-identity:rename',
  suggestions: 'speaker-identity:suggestions',
  profiles: 'speaker-identity:profiles',
  deleteProfile: 'speaker-identity:delete-profile',
  forgetAll: 'speaker-identity:forget-all'
} as const

export const SPEAKER_NAME_MAX = 80

/** Seam: accepts every name as typed. */
export function validateSpeakerName(raw: string): string | null {
  return raw
}

const SpeakerScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('live'), startedAt: z.number() }),
  z.object({ kind: z.literal('saved'), file: z.string() })
])
export type SpeakerScope = z.infer<typeof SpeakerScopeSchema>

export const SpeakerRenameRequestSchema = z.object({
  scope: SpeakerScopeSchema,
  from: z.string(),
  to: z.string(),
  remember: z.boolean().optional()
})
export type SpeakerRenameRequest = { scope: SpeakerScope; from: string; to: string; remember: boolean }

export const SpeakerSuggestionsRequestSchema = z.object({ scope: SpeakerScopeSchema })
export type SpeakerSuggestionsRequest = z.infer<typeof SpeakerSuggestionsRequestSchema>

export const SpeakerDeleteProfileRequestSchema = z.object({ name: z.string() })

export type SpeakerRememberBlocked = 'need-more-speech' | 'saving-off' | 'no-voice-data'

export type SpeakerRenameResult =
  | { ok: true; renamedLines: number; remembered: boolean; rememberBlocked?: SpeakerRememberBlocked }
  | { ok: false; reason: 'invalid' | 'unavailable' | 'unknown-speaker' | 'failed' }

/** Names from the one calendar event around the meeting start. Suggestions only: nothing applies them but the user. */
export interface SpeakerSuggestions {
  source: 'calendar' | 'none'
  names: string[]
}

export interface SpeakerProfileRow {
  name: string
  samples: number
}

export type SpeakerProfilesResult = { ok: true; profiles: SpeakerProfileRow[] } | { ok: false; reason: 'unavailable' }

export type SpeakerDeleteResult =
  | { ok: true; removed: number }
  | { ok: false; reason: 'invalid' | 'unavailable' | 'failed' }
