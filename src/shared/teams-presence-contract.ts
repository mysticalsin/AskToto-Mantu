import { z } from 'zod'

/** Exact notice line pinned across desktop chat card and Teams presence service. */
export const PRESENCE_MEMO_TEXT = 'Métis is recording this call.'

const THREAD_ID = /^19:[A-Za-z0-9][A-Za-z0-9_-]{0,170}@(thread\.v2|thread\.tacv2|thread\.skype)$/

export const ThreadIdSchema = z.string().max(200).regex(THREAD_ID)

export function isTeamsJoinWebUrl(value: string): boolean {
  if (value.length > 2048) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
  return url.hostname === 'teams.microsoft.com' || url.hostname === 'teams.live.com'
}

export const JoinWebUrlSchema = z.string().max(2048).refine(isTeamsJoinWebUrl)
export const RequestIdSchema = z.string().uuid()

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

export const RefusedReasonSchema = z.enum(['not_member', 'tenant', 'scope'])
export type RefusedReason = z.infer<typeof RefusedReasonSchema>

export const PresenceJoinRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    joinWebUrl: JoinWebUrlSchema,
    requestId: RequestIdSchema
  })
  .strict()

export type PresenceJoinRequest = z.infer<typeof PresenceJoinRequestSchema>

export const PresenceLeaveRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    requestId: RequestIdSchema
  })
  .strict()

export type PresenceLeaveRequest = z.infer<typeof PresenceLeaveRequestSchema>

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
  z.object({ state: z.literal('not_joined') }).strict(),
  z.object({ state: z.literal('refused'), reason: z.literal('not_member') }).strict()
])

export const ACCEPTED_JOIN_STATES = new Set<PresenceState>(['announced', 'already', 'joining'])
export const CONFIRMED_LEAVE_STATES = new Set<PresenceState>(['left', 'not_joined'])

/** Strictly validates an owner-configured https Teams presence service base URL. */
export function normalizePresenceBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed || trimmed.length > 2048) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.search !== '' || parsed.hash !== '') return null
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

export const TEAMS_PRESENCE_SETTINGS_SHAPE = {
  teamsPresenceJoin: z.boolean().default(true),
  teamsPresenceUrl: z.string().max(2048).default(''),
  teamsPresenceScope: z.string().max(256).default('')
}

export const TEAMS_PRESENCE_DEFAULTS = {
  teamsPresenceJoin: true,
  teamsPresenceUrl: '',
  teamsPresenceScope: ''
} as const
