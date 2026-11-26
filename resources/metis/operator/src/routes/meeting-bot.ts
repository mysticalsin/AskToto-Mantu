/**
 * CAP-41 bot routes (worker pod -> Operator). Auth is a per-claim HMAC bearer token (`meeting-bot-token.ts`, verified
 * with the `MEETING_BOT_SECRET` binding); it is checked before the body is read, and the body's `claimId` must equal the
 * token's claim. Every write is fenced by (claimId, epoch): a stale holder gets `409 {error:'fenced'}` and must stop.
 * Nothing here logs a token, a join URL or transcript text; the join URL is returned only by `acquire`, only to the bot.
 *
 *   POST /v1/meeting-bot/acquire     {claimId, region}                       -> epoch, lease, joinUrl, botName
 *   POST /v1/meeting-bot/heartbeat   {claimId, epoch}                -> lease, leave: null|kill_switch|org_disabled
 *   POST /v1/meeting-bot/in-meeting  {claimId, epoch}
 *   POST /v1/meeting-bot/chunks      {claimId, epoch, seq, speaker?, startMs, endMs, text}
 *   POST /v1/meeting-bot/leave       {claimId, epoch, reason}
 *   POST /v1/meeting-bot/objection   {claimId, epoch?, kind}  UNFENCED: any claim of the session, any epoch; idempotent; deletes + tombstones
 *   POST /v1/meeting-bot/summary     {claimId, epoch, title, notes, markdown} -> queues ONE package per enrolled recipient
 *                                    (ended session only; not fenced by a lease, which is gone by then, but accepted only
 *                                    from the claim that held the FINAL lease at that epoch, else 403 not_final_holder)
 */
import { z } from 'zod'
import { json } from '../http'
import {
  acquire,
  appendTranscriptChunk,
  getSession,
  heartbeat,
  leave,
  markInMeeting,
  objectionByClaim,
  publicMeetingKey
} from '../meeting-claims'
import { verifyBotToken } from '../meeting-bot-token'
import { deliverSession, seatEmailResolver, type Mailer } from '../meeting-delivery'
import { announcementSafeName } from '../meeting-identity'
import { resolveMeetingPolicy } from '../meeting-policy'
import { sealText, unsealText } from '../meeting-seal'
import type { Env } from './admin-ctx'
import type { OperatorStore } from '../store'

const BOT_PREFIX = '/v1/meeting-bot/'
export function isMeetingBotPath(pathname: string): boolean {
  return pathname.startsWith(BOT_PREFIX)
}

const MAX_BODY_CHARS = 64 * 1024
const MAX_SUMMARY_BODY_CHARS = 1_200_000
/** Byte caps enforced while the body is read (Content-Length first, then a streaming count), CAP41-H1 S6. */
const MAX_BODY_BYTES = 96 * 1024
const MAX_SUMMARY_BODY_BYTES = 3_000_000
const BOT_RATE_PER_MIN = 600
const RATE_WINDOW_MS = 60_000

const CLAIM_ID = z.string().regex(/^[A-Za-z0-9-]{8,64}$/)
const EPOCH = z.number().int().nonnegative()
// The pod declares the region it runs in; a session of another region is refused (`region_mismatch`), CAP41-H1 EU.
const Acquire = z.strictObject({ claimId: CLAIM_ID, region: z.enum(['eu', 'us']) })
const Fenced = z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH })
const Chunk = z.strictObject({
  claimId: CLAIM_ID,
  epoch: EPOCH,
  seq: z.number().int().nonnegative(),
  speaker: z.string().max(128).nullable().optional(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  text: z.string().min(1).max(16_000)
})
const Leave = z.strictObject({
  claimId: CLAIM_ID,
  epoch: EPOCH,
  reason: z.enum(['meeting_ended', 'kill_switch', 'org_disabled', 'bot_error'])
})
// The epoch is optional and ignored: an objection is authorised by the claim token alone (CAP41-H1 G1).
const Objection = z.strictObject({ claimId: CLAIM_ID, epoch: EPOCH.optional(), kind: z.enum(['chat', 'host_removed']) })

const Summary = z.strictObject({
  claimId: CLAIM_ID,
  epoch: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(200),
  notes: z.strictObject({
    overview: z.string().max(20_000),
    keyPoints: z
      .array(
        z.strictObject({
          topic: z.string().max(500),
          speaker: z.string().max(200).nullable(),
          text: z.string().max(5_000)
        })
      )
      .max(500),
    actionItems: z
      .array(z.strictObject({ text: z.string().max(2_000), owner: z.string().max(200).nullable() }))
      .max(500)
  }),
  markdown: z.string().min(1).max(1_000_000)
})

const ROUTES: Record<string, z.ZodType> = {
  summary: Summary,
  acquire: Acquire,
  heartbeat: Fenced,
  'in-meeting': Fenced,
  chunks: Chunk,
  leave: Leave,
  objection: Objection
}

const fenced = (sessionState?: string | null) =>
  json({ ok: false, error: 'fenced', ...(sessionState !== undefined ? { sessionState } : {}) }, 409)

export interface MeetingBotCtx {
  request: Request
  url: URL
  env: Env
  store: OperatorStore
  now: number
  /** Email port; absent in production until Sol wires a sender (email rows then stay `pending`). */
  mailer?: Mailer | null
}

const SUMMARY_REFUSAL_STATUS = {
  unknown_session: 404,
  not_ready: 409,
  deleted: 409,
  expired: 409,
  invalid_summary: 400,
  summary_too_large: 413
} as const

/** The body as text, or null when it is larger than `maxBytes`: Content-Length is checked first, then the stream is counted and cut. */
async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

export async function handleMeetingBot(ctx: MeetingBotCtx): Promise<Response> {
  const { request, url, env, store, now } = ctx
  const auth = await verifyBotToken(env.MEETING_BOT_SECRET, request.headers.get('authorization'), now)
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status)
  const action = url.pathname.slice(BOT_PREFIX.length)
  const schema = ROUTES[action]
  if (!schema) return json({ ok: false, error: 'not found' }, 404)
  if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405)
  const db = env.DB
  if (!db) return json({ ok: false, error: 'db unbound' }, 503)

  const text = await readBoundedText(request, action === 'summary' ? MAX_SUMMARY_BODY_BYTES : MAX_BODY_BYTES)
  if (text === null) return json({ ok: false, error: 'request too large' }, 413)
  let parsed: z.ZodSafeParseResult<unknown> | null = null
  if (text.length > 0 && text.length <= (action === 'summary' ? MAX_SUMMARY_BODY_CHARS : MAX_BODY_CHARS)) {
    try {
      parsed = schema.safeParse(JSON.parse(text))
    } catch {
      parsed = null
    }
  }
  if (!parsed || !parsed.success) return json({ ok: false, error: 'invalid request' }, 400)
  const body = parsed.data as { claimId: string; epoch?: number }
  if (body.claimId !== auth.claimId) return json({ ok: false, error: 'claim mismatch' }, 403)
  if (await store.hitRate(`meeting-bot:${auth.claimId}`, now, RATE_WINDOW_MS, BOT_RATE_PER_MIN)) {
    return json({ ok: false, error: 'rate limited', retryAfterMs: RATE_WINDOW_MS }, 429)
  }
  const claimId = body.claimId
  // Switches, quotas and the kill switch are those of the organisation that owns this claim's session, nobody else's.
  const owner = await db
    .prepare('SELECT org_id FROM meeting_claims WHERE claim_id = ?')
    .bind(claimId)
    .first<{ org_id: string }>()
  const resolved = await resolveMeetingPolicy(store, env, db, now, owner?.org_id)

  if (action === 'acquire') {
    // Taking the lease without the vault key would stall the session: the bot could never be told the join link.
    if (!env.OPERATOR_VAULT_KEY) return json({ ok: false, error: 'sealing unavailable' }, 503)
    const podRegion = (body as z.infer<typeof Acquire>).region
    const r = await acquire(db, { now, claimId, podRegion, killSwitch: resolved.killSwitch, policy: resolved.policy })
    if (!r.acquired) {
      const status =
        r.reason === 'unknown_claim' ? 404 : ['kill_switch', 'org_disabled', 'quota'].includes(r.reason) ? 403 : 409
      return json({ ok: false, reason: r.reason }, status)
    }
    const claim = await db
      .prepare('SELECT meeting_key, display_name FROM meeting_claims WHERE claim_id = ?')
      .bind(claimId)
      .first<{ meeting_key: string; display_name: string }>()
    const session = claim ? await getSession(db, claim.meeting_key) : null
    const joinUrl = env.OPERATOR_VAULT_KEY ? await unsealText(session?.join_url_sealed, env.OPERATOR_VAULT_KEY) : null
    return json({
      ok: true,
      epoch: r.epoch,
      leaseExpiresAt: r.leaseExpiresAt,
      meetingKey: claim ? publicMeetingKey(claim.meeting_key) : null,
      orgId: owner?.org_id ?? null,
      provider: session?.provider ?? null,
      region: session?.region ?? null,
      botName: claim ? `Métis notes for ${announcementSafeName(claim.display_name)}` : null,
      joinUrl
    })
  }

  if (action === 'summary') {
    if (!env.OPERATOR_VAULT_KEY) return json({ ok: false, error: 'sealing unavailable' }, 503)
    // The emergency stop also holds delivery back; the summary can be posted again once it is lifted (CAP41-H1 O3).
    if (resolved.killSwitch) return json({ ok: false, reason: 'kill_switch' }, 403)
    const claim = await db
      .prepare('SELECT meeting_key FROM meeting_claims WHERE claim_id = ?')
      .bind(claimId)
      .first<{ meeting_key: string }>()
    if (!claim) return json({ ok: false, error: 'unknown claim' }, 404)
    const s = body as unknown as z.infer<typeof Summary>
    // Only the claim that held the session's FINAL lease, at that exact epoch, may post the summary. A bot that was
    // replaced (crash, takeover) still carries a valid token, but its notes are partial and must reach nobody.
    const session = await getSession(db, claim.meeting_key)
    if (session && (session.last_claim_id !== claimId || s.epoch !== session.lease_epoch)) {
      return json({ ok: false, reason: 'not_final_holder' }, 403)
    }
    const r = await deliverSession(db, {
      now,
      meetingKey: claim.meeting_key,
      summary: { title: s.title, notes: s.notes, markdown: s.markdown },
      vaultKey: env.OPERATOR_VAULT_KEY,
      mailer: ctx.mailer ?? null,
      emailFor: seatEmailResolver(store)
    })
    if (!r.ok) return json({ ok: false, reason: r.reason }, SUMMARY_REFUSAL_STATUS[r.reason])
    return json({
      ok: true,
      recipients: r.recipients,
      queued: r.queued,
      alreadyQueued: r.alreadyQueued,
      email: r.email
    })
  }

  if (action === 'objection') {
    // Never fenced and never blocked by a switch: the objection must delete even when the bot was just replaced.
    const r = await objectionByClaim(db, { now, claimId, kind: (body as z.infer<typeof Objection>).kind })
    return r.ok
      ? json({ ok: true, alreadyDeleted: r.alreadyDeleted })
      : json({ ok: false, error: 'invalid request' }, 400)
  }

  const epoch = body.epoch as number
  switch (action) {
    case 'heartbeat': {
      const r = await heartbeat(db, {
        now,
        claimId,
        epoch,
        killSwitch: resolved.killSwitch,
        orgEnabled: resolved.policy.meetingBotEnabled
      })
      return r.ok ? json({ ok: true, leaseExpiresAt: r.leaseExpiresAt, leave: r.leave }) : fenced(r.sessionState)
    }
    case 'in-meeting': {
      const r = await markInMeeting(db, { now, claimId, epoch })
      return r.ok ? json({ ok: true }) : fenced()
    }
    case 'chunks': {
      const c = body as z.infer<typeof Chunk>
      if (c.endMs < c.startMs) return json({ ok: false, error: 'invalid request' }, 400)
      if (!env.OPERATOR_VAULT_KEY) return json({ ok: false, error: 'sealing unavailable' }, 503)
      const r = await appendTranscriptChunk(db, {
        now,
        claimId,
        epoch,
        seq: c.seq,
        speaker: c.speaker ?? null,
        startMs: c.startMs,
        endMs: c.endMs,
        textSealed: await sealText(c.text, env.OPERATOR_VAULT_KEY)
      })
      if (r.ok) return json({ ok: true, duplicate: r.duplicate })
      return r.error === 'fenced' ? fenced() : json({ ok: false, error: 'invalid request' }, 400)
    }
    case 'leave': {
      const r = await leave(db, { now, claimId, epoch, reason: (body as z.infer<typeof Leave>).reason })
      return r.ok ? json({ ok: true, ended: r.ended, summaryReady: r.summaryReady }) : fenced()
    }
    default:
      return json({ ok: false, error: 'not found' }, 404)
  }
}
