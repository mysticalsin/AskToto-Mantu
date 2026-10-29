/**
 * CAP-41 seat routes (desktop Métis -> Operator). Device-HMAC authenticated exactly like `/v1/integrations`
 * (dispatched from `index.ts`'s device block after `verifyDeviceRequest`), so a request that reaches this module has
 * already proved a licensed device. Bodies are strict zod; refusals never echo the input. The join URL is read,
 * reduced to a meeting key, sealed and never logged or returned; audit rows carry only the meeting key.
 *
 *   POST /v1/meetings/intent     register intent (meeting + organiser flag + explicit opt-in + delivery). Needs a verified
 *                                identity (403 identity_unverified otherwise); one claim per (meeting, org, person)
 *   GET  /v1/meetings/status     ?claimId=  role active|standby|none, notesBy, state, gaps, disabled
 *   POST /v1/meetings/withdraw   {claimId}  withdraw the intent (the holder's bot is told to leave via 409 fenced)
 *   POST /v1/meetings/objection  {claimId}  stop and delete everything stored for the meeting
 *   GET  /v1/meetings/packages        pending notes packages for this device's claims (vault delivery)
 *   GET  /v1/meetings/package         ?id=  one package, unsealed (404 when absent, expired or not this device's)
 *   POST /v1/meetings/package/ack     {id}  the package is filed: delete the server copy (idempotent)
 *   POST /v1/meetings/data-rights/export  {}  everything the Operator holds about THIS verified person (claims, deliveries, audit)
 *   POST /v1/meetings/data-rights/erase   {}  withdraw live claims, then delete the person's claims, deliveries and audit rows
 *
 * `displayName` and `isOrganizer` in the intent body are NOT trusted (CAP41-H1 S2): the announced name is derived from
 * the verified address on the server, and the organiser flag is stored as 0 until the server can verify it against calendar
 * organiser data (NEEDS_TONY: calendar link). Both fields stay in the body for older clients and are only shape-checked.
 */
import { z } from 'zod'
import { PackageIdSchema } from '../../../src/shared/meeting-participant/package'
import { resolveIntentKeys } from '../../../src/shared/meeting-participant/meeting-key'
import { json } from '../http'
import { registerIntent, status as claimStatus, type IntentRefusal } from '../meeting-claims'
import { claimRegion, ownedClaim, seatObjection, withdrawClaim } from '../meeting-claims-seat'
import { ackPackage, fetchPackage, listPendingPackages } from '../meeting-delivery'
import { exportPersonalData, erasePersonalData } from '../meeting-data-rights'
import { auditActorFor, displayNameFromIdentity } from '../meeting-identity'
import { readMeetingBotSettings, resolveMeetingPolicy, resolveSeatOrg } from '../meeting-policy'
import { sealText } from '../meeting-seal'
import type { Env } from './admin-ctx'
import type { OperatorStore } from '../store'

export const MEETING_SEAT_PATHS = [
  '/v1/meetings/intent',
  '/v1/meetings/status',
  '/v1/meetings/withdraw',
  '/v1/meetings/objection',
  '/v1/meetings/packages',
  '/v1/meetings/package',
  '/v1/meetings/package/ack',
  '/v1/meetings/data-rights/export',
  '/v1/meetings/data-rights/erase'
] as const

export function isMeetingSeatPath(pathname: string): boolean {
  return (MEETING_SEAT_PATHS as readonly string[]).includes(pathname)
}

const MAX_BODY_CHARS = 8 * 1024
const CLAIM_ID = z.string().regex(/^[A-Za-z0-9-]{8,64}$/)

const IntentBody = z.strictObject({
  joinUrl: z.string().min(1).max(2048),
  iCalUId: z.string().min(1).max(512).optional(),
  recurringInstanceStart: z.union([z.string().min(1).max(64), z.number().int().nonnegative()]).optional(),
  isOrganizer: z.boolean(),
  optIn: z.boolean(),
  delivery: z.enum(['email', 'vault', 'both']),
  displayName: z.string().max(120),
  scheduledStartAt: z.number().int().nonnegative().optional(),
  scheduledEndAt: z.number().int().nonnegative().optional()
})
const ClaimBody = z.strictObject({ claimId: CLAIM_ID })
const AckBody = z.strictObject({ id: PackageIdSchema })
const EmptyBody = z.strictObject({})
const GET_PATHS = new Set(['/v1/meetings/status', '/v1/meetings/packages', '/v1/meetings/package'])

/** Control characters and surrounding whitespace removed; the zod max already bounded the length. */
function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const REFUSAL_STATUS: Record<IntentRefusal, number> = {
  invalid_input: 400,
  invalid_key: 400,
  kill_switch: 403,
  org_disabled: 403,
  not_opted_in: 403,
  quota: 403,
  meeting_objected: 409,
  meeting_ended: 409,
  alias_conflict: 409
}

export interface MeetingSeatCtx {
  request: Request
  url: URL
  bodyText: string
  env: Env
  store: OperatorStore
  deviceId: string
  now: number
}

async function readBody<T extends z.ZodType>(schema: T, bodyText: string): Promise<z.infer<T> | null> {
  if (bodyText.length === 0 || bodyText.length > MAX_BODY_CHARS) return null
  let raw: unknown
  try {
    raw = JSON.parse(bodyText)
  } catch {
    return null
  }
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

const invalid = () => json({ ok: false, error: 'invalid request' }, 400)
const identityUnverified = () => json({ ok: false, reason: 'identity_unverified' }, 403)

/**
 * The seat's verified identity (lower-cased SSO address), or null. Every meeting action needs one: a person is the
 * claimant, not a device, so one person on two Macs is one claim and an unverified seat cannot claim, look at or
 * remove anything.
 */
async function verifiedIdentity(
  store: OperatorStore,
  deviceId: string
): Promise<{ userId: string; orgId: string } | null> {
  const seat = await store.getSeat(deviceId)
  if ((seat?.approval ?? '').trim().toLowerCase() === 'revoked') return null
  const userId = (seat?.sso_verified_email ?? '').trim().toLowerCase()
  if (!userId) return null
  return { userId, orgId: resolveSeatOrg(await readMeetingBotSettings(store), seat) }
}

export async function handleMeetingSeat(ctx: MeetingSeatCtx): Promise<Response> {
  const { url, env, store, deviceId, now } = ctx
  const method = ctx.request.method
  const path = url.pathname
  const expected = GET_PATHS.has(path) ? 'GET' : 'POST'
  if (method !== expected) return json({ ok: false, error: 'method not allowed' }, 405)
  const db = env.DB
  if (!db) return json({ ok: false, error: 'db unbound' }, 503)

  if (path === '/v1/meetings/intent') {
    const body = await readBody(IntentBody, ctx.bodyText)
    // The client's text is only shape-checked; it never reaches a claim, an announcement or a package.
    if (!body || cleanName(body.displayName).length === 0) return invalid()
    if (!body.optIn) return json({ ok: false, reason: 'not_opted_in' }, 403)
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    if (!env.OPERATOR_VAULT_KEY) return json({ ok: false, error: 'sealing unavailable' }, 503)
    const displayName = displayNameFromIdentity(who.userId)
    const keys = await resolveIntentKeys({
      joinUrl: body.joinUrl,
      iCalUId: body.iCalUId ?? null,
      recurringInstanceStart: body.recurringInstanceStart ?? null
    })
    if (!keys.ok || !keys.provider) return json({ ok: false, reason: keys.ok ? 'invalid_url' : keys.reason }, 400)
    const resolved = await resolveMeetingPolicy(store, env, db, now, who.orgId)
    const result = await registerIntent(db, {
      now,
      meetingKey: keys.meetingKey,
      aliasKey: keys.aliasKey,
      provider: keys.provider,
      userId: who.userId,
      deviceId,
      displayName,
      auditActor: await auditActorFor(env.OPERATOR_VAULT_KEY, who.userId),
      // Not client-assertable: no server-side organiser source exists yet, so the flag is never set from the request.
      isOrganizer: false,
      delivery: body.delivery,
      policy: resolved.policy,
      killSwitch: resolved.killSwitch,
      scheduledStartAt: body.scheduledStartAt ?? null,
      scheduledEndAt: body.scheduledEndAt ?? null,
      joinUrlSealed: await sealText(body.joinUrl, env.OPERATOR_VAULT_KEY)
    })
    if (!result.ok) {
      return json(
        { ok: false, reason: result.reason, ...(result.fallbackKey ? { fallbackKey: result.fallbackKey } : {}) },
        REFUSAL_STATUS[result.reason]
      )
    }
    return json({
      ok: true,
      claimId: result.claimId,
      meetingKey: result.meetingKey,
      role: result.role,
      state: result.state,
      created: result.created
    })
  }

  if (path === '/v1/meetings/status') {
    const parsed = CLAIM_ID.safeParse(url.searchParams.get('claimId'))
    if (!parsed.success) return invalid()
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    if (!(await ownedClaim(db, parsed.data, who.userId))) return json({ ok: false, error: 'unknown claim' }, 404)
    const resolved = await resolveMeetingPolicy(store, env, null, now, who.orgId)
    const s = await claimStatus(db, { now, claimId: parsed.data })
    const disabled = resolved.killSwitch ? 'kill_switch' : resolved.settings.enabled ? null : 'org_disabled'
    return json({
      ok: true,
      role: s.role,
      notesBy: s.notesBy,
      state: s.state,
      gaps: s.gaps,
      region: await claimRegion(db, parsed.data),
      disabled
    })
  }

  if (path === '/v1/meetings/packages') {
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    const packages = await listPendingPackages(db, { now, userId: who.userId })
    return json({ ok: true, packages })
  }
  if (path === '/v1/meetings/package') {
    const id = PackageIdSchema.safeParse(url.searchParams.get('id'))
    if (!id.success) return invalid()
    if (!env.OPERATOR_VAULT_KEY) return json({ ok: false, error: 'sealing unavailable' }, 503)
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    const pkg = await fetchPackage(db, {
      now,
      userId: who.userId,
      packageId: id.data,
      vaultKey: env.OPERATOR_VAULT_KEY
    })
    return pkg ? json({ ok: true, package: pkg }) : json({ ok: false, error: 'unknown package' }, 404)
  }
  if (path === '/v1/meetings/package/ack') {
    const ack = await readBody(AckBody, ctx.bodyText)
    if (!ack) return invalid()
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    const r = await ackPackage(db, { now, userId: who.userId, packageId: ack.id })
    return r.ok ? json({ ok: true, alreadyAcked: r.alreadyAcked }) : json({ ok: false, error: r.error }, 404)
  }

  if (path === '/v1/meetings/data-rights/export' || path === '/v1/meetings/data-rights/erase') {
    if (!(await readBody(EmptyBody, ctx.bodyText))) return invalid()
    const who = await verifiedIdentity(store, deviceId)
    if (!who) return identityUnverified()
    const auditActor = await auditActorFor(env.OPERATOR_VAULT_KEY, who.userId)
    if (path === '/v1/meetings/data-rights/export') {
      return json({ ok: true, ...(await exportPersonalData(db, { userId: who.userId, auditActor })) })
    }
    return json({ ok: true, erased: await erasePersonalData(db, { now, userId: who.userId, auditActor }) })
  }

  const body = await readBody(ClaimBody, ctx.bodyText)
  if (!body) return invalid()
  const who = await verifiedIdentity(store, deviceId)
  if (!who) return identityUnverified()
  if (path === '/v1/meetings/withdraw') {
    const r = await withdrawClaim(db, { now, claimId: body.claimId, userId: who.userId })
    if (!r.ok) return json({ ok: false, error: r.error }, r.error === 'unknown_claim' ? 404 : 409)
    return json({ ok: true, wasHolder: r.wasHolder })
  }
  const r = await seatObjection(db, { now, claimId: body.claimId, userId: who.userId })
  if (!r.ok) return json({ ok: false, error: r.error }, 404)
  return json({ ok: true, state: r.state, alreadyDeleted: r.alreadyDeleted })
}
