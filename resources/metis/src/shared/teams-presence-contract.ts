import { z } from 'zod'

/** Closed service states from the presence plan. No other state is accepted. */
export const PRESENCE_STATES = [
  'announced',
  'already',
  'joining',
  'refused',
  'busy',
  'rate_limited',
  'disabled',
  'unavailable',
  'left',
  'not_joined'
] as const

export type PresenceState = (typeof PRESENCE_STATES)[number]

/** Why the desktop posted the chat card instead of trusting a bot memo. */
export const PRESENCE_FALLBACK_REASONS = [
  'disabled',
  'unavailable',
  'not_member',
  'tenant',
  'scope',
  'busy',
  'rate_limited',
  'timeout',
  'network',
  'no_token'
] as const

export type PresenceFallbackReason = (typeof PRESENCE_FALLBACK_REASONS)[number]

export const PRESENCE_ACCEPTED_STATES = ['announced', 'already', 'joining'] as const
export type PresenceAcceptedState = (typeof PRESENCE_ACCEPTED_STATES)[number]

const THREAD_ID = /^19:[^/\s]+@thread\.(?:v2|tacv2|skype)$/
const PRESENCE_SCOPE = /^api:\/\/[^\s/?#]+\/Presence\.Join$/

/** Empty, or https with no user info. Anything else is dropped so the feature stays dormant. */
export function isHttpsPresenceUrl(value: string): boolean {
  if (value === '') return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/** Empty, or an api://…/Presence.Join scope. Other shapes are dropped. */
export function isPresenceScope(value: string): boolean {
  return value === '' || PRESENCE_SCOPE.test(value)
}

/** https on teams.microsoft.com or teams.live.com, at most 2048 characters, no user info. */
export function isTeamsJoinWebUrl(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
    const host = url.hostname.toLowerCase()
    return host === 'teams.microsoft.com' || host === 'teams.live.com'
  } catch {
    return false
  }
}

const ThreadIdSchema = z.string().max(200).regex(THREAD_ID)
const RequestIdSchema = z.guid()
const JoinWebUrlSchema = z.string().max(2048).refine(isTeamsJoinWebUrl)

export const PresenceJoinRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    joinWebUrl: JoinWebUrlSchema,
    requestId: RequestIdSchema
  })
  .strict()

export const PresenceLeaveRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    requestId: RequestIdSchema
  })
  .strict()

const RefusedReasonSchema = z.enum(['not_member', 'tenant', 'scope'])

export const PresenceJoinResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('announced') }).strict(),
  z.object({ state: z.literal('already') }).strict(),
  z.object({ state: z.literal('joining') }).strict(),
  z.object({ state: z.literal('refused'), reason: RefusedReasonSchema }).strict(),
  z.object({ state: z.literal('busy') }).strict(),
  z.object({ state: z.literal('rate_limited') }).strict(),
  z.object({ state: z.literal('disabled') }).strict(),
  z.object({ state: z.literal('unavailable') }).strict()
])

export const PresenceLeaveResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('left') }).strict(),
  z.object({ state: z.literal('not_joined') }).strict()
])

export const teamsPresenceSettingsShape = {
  // D-TJ-04 option A: on, and dormant until the URL and scope are set.
  teamsNoticePresence: z.boolean().default(true),
  teamsPresenceUrl: z.string().refine(isHttpsPresenceUrl, 'Presence URL must be empty or https').default(''),
  teamsPresenceScope: z
    .string()
    .refine(isPresenceScope, 'Presence scope must be empty or api://…/Presence.Join')
    .default('')
}

export const TEAMS_PRESENCE_DEFAULTS = {
  teamsNoticePresence: true,
  teamsPresenceUrl: '',
  teamsPresenceScope: ''
} as const

/**
 * Worker meeting phases. `creating` is the in-flight call create. It is not a join HTTP state:
 * the service still answers announced, joining, or already while that phase is current.
 */
export const MEETING_PHASES = [
  'idle',
  'installing',
  'announced',
  'creating',
  'joining',
  'in_lobby',
  'in_call',
  'leaving',
  'done',
  'failed'
] as const

export type MeetingPhase = (typeof MEETING_PHASES)[number]

export const MeetingPhaseSchema = z.enum(MEETING_PHASES)
