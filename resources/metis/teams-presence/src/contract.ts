import { z } from 'zod'

export const PRESENCE_MEMO_TEXT = 'Métis is recording this call.'

export const BODY_CAP_BYTES = 16 * 1024
export const CLOCK_SKEW_MS = 60 * 1000
export const REQUEST_TIMEOUT_MS = 15_000
export const LOBBY_WAIT_MS = 5 * 60 * 1000
export const HARD_CAP_MS = 4 * 60 * 60 * 1000
export const TERMINAL_HOLD_MS = 12 * 60 * 60 * 1000
export const HANGUP_RETRY_MS = 60_000
export const JOIN_LIMIT = 30
export const JOIN_WINDOW_MS = 60 * 60 * 1000

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const THREAD_ID = /^19:[A-Za-z0-9][A-Za-z0-9_-]{0,170}@(thread\.v2|thread\.tacv2|thread\.skype)$/

export const threadIdSchema = z.string().max(200).regex(THREAD_ID)

export function isGuid(value: string): boolean {
  return GUID.test(value)
}

export function parseGuidList(raw: string | undefined): string[] {
  if (!raw || raw === '<set by owner>') return []
  return raw
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(item => GUID.test(item))
}

export function isTeamsJoinUrl(value: string): boolean {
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

export const joinWebUrlSchema = z.string().max(2048).refine(isTeamsJoinUrl)

export const joinBodySchema = z.strictObject({
  threadId: threadIdSchema,
  joinWebUrl: joinWebUrlSchema,
  requestId: z.string().uuid()
})

export const leaveBodySchema = z.strictObject({
  threadId: threadIdSchema,
  requestId: z.string().uuid()
})

export const presenceStateSchema = z.enum([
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
])

export type PresenceState = z.infer<typeof presenceStateSchema>

export const meetingPhaseSchema = z.enum([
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
])

export type MeetingPhase = z.infer<typeof meetingPhaseSchema>

const refusedReason = z.enum(['not_member', 'tenant', 'scope'])

export const joinResponseSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('announced') }),
  z.strictObject({ state: z.literal('already') }),
  z.strictObject({ state: z.literal('joining') }),
  z.strictObject({ state: z.literal('refused'), reason: refusedReason }),
  z.strictObject({ state: z.literal('busy') }),
  z.strictObject({ state: z.literal('rate_limited') }),
  z.strictObject({ state: z.literal('disabled') }),
  z.strictObject({ state: z.literal('unavailable') })
])

export const leaveResponseSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('left') }),
  z.strictObject({ state: z.literal('not_joined') }),
  z.strictObject({ state: z.literal('refused'), reason: z.literal('not_member') })
])

export const healthResponseSchema = z.strictObject({
  ok: z.literal(true),
  enabled: z.boolean()
})
