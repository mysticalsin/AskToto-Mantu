/**
 * Speaker identity channels: rename a speaker, suggestions from the invite, and the saved voices list. One contract
 * for main, preload and the renderer, kept out of `ipc.ts` so that file stays flat.
 */
import { z } from 'zod'
import { isOverlapSpeakerLabel, isSessionSpeakerLabel, isUnknownSpeakerLabel } from './speaker-names'

export const SPEAKER_IDENTITY_IPC = {
  rename: 'speaker-identity:rename',
  suggestions: 'speaker-identity:suggestions',
  profiles: 'speaker-identity:profiles',
  deleteProfile: 'speaker-identity:delete-profile',
  forgetAll: 'speaker-identity:forget-all',
  thisIsMe: 'speaker-identity:this-is-me',
  notMe: 'speaker-identity:not-me'
} as const

export const SPEAKER_NAME_MAX = 80
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/u
/** Words that name a side of the call or an internal profile, never a person. Compared case-insensitively. */
const RESERVED_NAMES = new Set(['you', 'them', '__operator__'])

/**
 * The one rule for a name the user types: whitespace collapsed, 1 to 80 characters, no control characters, and never
 * a label the app hands out itself ("Speaker 4", "Unknown speaker 1", "Overlapping speakers"), a side of the call
 * ("You", "Them"), the reserved operator profile, or a name that ends like a guess ("(not sure)"). Returns the cleaned
 * name, or null when it is not acceptable.
 */
export function validateSpeakerName(raw: string): string | null {
  if (CONTROL_CHARS.test(raw)) return null
  const name = raw.replace(/\s+/g, ' ').trim()
  if (name.length < 1 || name.length > SPEAKER_NAME_MAX) return null
  if (RESERVED_NAMES.has(name.toLowerCase())) return null
  if (isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name)) return null
  if (/\(not sure\)$/i.test(name)) return null
  return name
}

const SpeakerScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('live'), startedAt: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('saved'), file: z.string().min(1).max(255) }).strict()
])
export type SpeakerScope = z.infer<typeof SpeakerScopeSchema>

export const SpeakerRenameRequestSchema = z
  .object({
    scope: SpeakerScopeSchema,
    from: z.string().min(1).max(SPEAKER_NAME_MAX),
    to: z
      .string()
      .min(1)
      .max(SPEAKER_NAME_MAX)
      .refine((name) => validateSpeakerName(name) !== null),
    remember: z.boolean()
  })
  .strict()
export type SpeakerRenameRequest = z.infer<typeof SpeakerRenameRequestSchema>

export const SpeakerSuggestionsRequestSchema = z.object({ scope: SpeakerScopeSchema }).strict()
export type SpeakerSuggestionsRequest = z.infer<typeof SpeakerSuggestionsRequestSchema>

/** "This is me" on a voice the lines show as `label`. */
export const SpeakerThisIsMeRequestSchema = z
  .object({ scope: SpeakerScopeSchema, label: z.string().min(1).max(SPEAKER_NAME_MAX) })
  .strict()
export type SpeakerThisIsMeRequest = z.infer<typeof SpeakerThisIsMeRequestSchema>

/** "Not me" on the owner's lines. */
export const SpeakerNotMeRequestSchema = z.object({ scope: SpeakerScopeSchema }).strict()
export type SpeakerNotMeRequest = z.infer<typeof SpeakerNotMeRequestSchema>

/** `relabel` maps the line names as shown now to the names the lines take: the owner's lines carry no name or the
 *  owner's name, which the empty string stands for on the left. Applied to the lines of the screen that asked. */
export type SpeakerOwnerResult =
  | { ok: true; relabel: Record<string, string> }
  | { ok: false; reason: 'invalid' | 'unavailable' | 'unknown-speaker' | 'failed' }

export const SpeakerDeleteProfileRequestSchema = z.object({ name: z.string().min(1).max(SPEAKER_NAME_MAX) }).strict()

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
