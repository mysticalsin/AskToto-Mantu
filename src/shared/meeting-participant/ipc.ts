/**
 * CAP-41 desktop contract: IPC channels, request schemas, the Operator wire responses and the read model the
 * renderer will show ("Métis is in this meeting for you" / "Métis <name> is taking notes for you"). No UI yet.
 *
 * The renderer never supplies consent or delivery: both come from main's settings (`meetingParticipantOptIn`,
 * `meetingParticipantDelivery`). The join URL can carry a passcode, so it travels only in the register request,
 * is never echoed back, and never appears in the read model (the meeting key is the handle).
 */
import { z } from 'zod'

export const MEETING_PARTICIPANT_IPC = {
  readModel: 'meeting-participant:read-model',
  register: 'meeting-participant:register',
  withdraw: 'meeting-participant:withdraw',
  deleteMeeting: 'meeting-participant:delete'
} as const

const MEETING_KEY = z.string().regex(/^m1:[A-Za-z0-9_-]{43}$/)

export const MeetingParticipantRegisterRequestSchema = z.strictObject({
  joinUrl: z.string().min(1).max(2048),
  iCalUId: z.string().min(1).max(512).optional(),
  recurringInstanceStart: z.union([z.string().min(1).max(64), z.number().int().nonnegative()]).optional(),
  isOrganizer: z.boolean(),
  displayName: z.string().trim().min(1).max(120),
  scheduledStartAt: z.number().int().nonnegative().optional(),
  scheduledEndAt: z.number().int().nonnegative().optional()
})
export type MeetingParticipantRegisterRequest = z.infer<typeof MeetingParticipantRegisterRequestSchema>

export const MeetingParticipantKeyRequestSchema = z.strictObject({ meetingKey: MEETING_KEY })
export type MeetingParticipantKeyRequest = z.infer<typeof MeetingParticipantKeyRequestSchema>

export const MEETING_PARTICIPANT_REFUSALS = [
  'not_opted_in',
  'unavailable',
  'invalid',
  'kill_switch',
  'org_disabled',
  'quota',
  'meeting_objected',
  'meeting_ended',
  'identity_unverified',
  'alias_conflict',
  'unknown_meeting'
] as const
/** Shown when the Operator refuses because this seat has no verified company identity. */
export const MEETING_PARTICIPANT_IDENTITY_MESSAGE = 'Sign in with your company account to use the note-taker'

export type MeetingParticipantRefusal = (typeof MEETING_PARTICIPANT_REFUSALS)[number]

export type MeetingParticipantRole = 'active' | 'standby' | 'none'
export type MeetingParticipantSessionState = 'scheduled' | 'active' | 'ended' | 'deleted'

export interface MeetingParticipantEntry {
  meetingKey: string
  role: MeetingParticipantRole
  /** Display name of the user whose bot is taking notes (the user's own name when role is `active`). */
  notesBy: string | null
  state: MeetingParticipantSessionState | null
  /** Number of gaps the notes carry (a failover or a withdrawn bot). */
  gaps: number
  disabled: 'kill_switch' | 'org_disabled' | null
  /** The region the meeting is processed in, as the Operator reports it (EU or US); absent from an older Operator. */
  region?: 'eu' | 'us'
  /** Epoch ms of the last successful status answer; null before the first one. */
  checkedAt: number | null
  /** True when the last poll failed: the values above are the last known ones. */
  stale: boolean
}

export interface MeetingParticipantReadModel {
  optedIn: boolean
  /** False when this seat has no managed Operator connection: nothing can be registered. */
  available: boolean
  /** `self`: our bot is in a meeting for you. `other`: another Métis is taking notes for you. */
  indicator: 'none' | 'self' | 'other'
  /** True when the Operator last refused for lack of a verified identity: show MEETING_PARTICIPANT_IDENTITY_MESSAGE. */
  identityRequired: boolean
  entries: MeetingParticipantEntry[]
}

export type MeetingParticipantRegisterResult =
  | { ok: true; meetingKey: string; role: 'active' | 'standby'; state: MeetingParticipantSessionState }
  | { ok: false; reason: MeetingParticipantRefusal }

export type MeetingParticipantActionResult = { ok: true } | { ok: false; reason: MeetingParticipantRefusal }

// ---- Operator wire responses (strict enough to refuse a hostile or broken server; extra keys are ignored) ----

const SESSION_STATE = z.enum(['scheduled', 'active', 'ended', 'deleted'])

export const IntentResponseSchema = z.object({
  ok: z.literal(true),
  claimId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  meetingKey: MEETING_KEY,
  role: z.enum(['active', 'standby']),
  state: SESSION_STATE
})
export const StatusResponseSchema = z.object({
  ok: z.literal(true),
  role: z.enum(['active', 'standby', 'none']),
  notesBy: z.string().max(200).nullable(),
  state: SESSION_STATE.nullable(),
  gaps: z.number().int().nonnegative().max(10_000),
  disabled: z.enum(['kill_switch', 'org_disabled']).nullable(),
  region: z.enum(['eu', 'us']).optional()
})
export const RefusalResponseSchema = z.object({ ok: z.literal(false), reason: z.string().max(40).optional() })
