/**
 * CAP-41 one-active-bot claim/lease protocol (design section 4): intent, acquisition with fencing, heartbeat,
 * transcript append, in-meeting signal, gap close, and the stand-down status. Tick, end, objection and retention are in
 * `meeting-claims-lifecycle.ts`; schema and shared helpers in `meeting-claims-core.ts`. This is a pure module over a
 * D1 handle: no routes, no clock, no crypto (the join URL and transcript text arrive sealed).
 */
import type { D1DatabaseLike } from './d1'
import {
  CLAIM_STALE_MS,
  DEFAULT_RETENTION_DAYS,
  LEASE_TTL_MS,
  MAX_CHUNK_BYTES,
  OBJECTION_COOLDOWN_MS,
  RANK_ORDER,
  auditStmt,
  fenceGuard,
  getSession,
  guardedAuditStmt,
  isFenced,
  publicMeetingKey,
  purgeStatements,
  reapExpired,
  runBatch,
  sessionKey,
  topLiveClaim,
  type ClaimStatus,
  type DeliveryPreference,
  type MeetingProviderName,
  type OrgPolicy,
  type SessionState,
  type Stmt
} from './meeting-claims-core'

export * from './meeting-claims-core'
export * from './meeting-claims-lifecycle'

const MEETING_KEY_SHAPE = /^m1:[A-Za-z0-9_-]{43}$/
const PROVIDERS = new Set(['meet', 'teams', 'zoom'])
const DELIVERIES = new Set(['email', 'vault', 'both', 'none'])

export type IntentRefusal =
  | 'invalid_input'
  | 'invalid_key'
  | 'kill_switch'
  | 'org_disabled'
  | 'not_opted_in'
  | 'quota'
  | 'meeting_objected'
  | 'meeting_ended'
  | 'alias_conflict'

export interface RegisterIntentInput {
  now: number
  /** Session key: the iCalUId key when the intent has one, otherwise the URL key. */
  meetingKey: string
  /** The URL key when `meetingKey` is the iCalUId key; stored as an alias of the session. */
  aliasKey?: string | null
  provider: MeetingProviderName
  userId: string
  deviceId: string
  displayName: string
  isOrganizer: boolean
  delivery: DeliveryPreference
  policy: OrgPolicy
  /** Global kill switch `MEETING_BOT_DISABLED`. */
  killSwitch: boolean
  scheduledStartAt?: number | null
  scheduledEndAt?: number | null
  /** Join URL sealed by the caller under the Operator key. Never plaintext. */
  joinUrlSealed?: Uint8Array | null
  /** Test seam; defaults to a random UUID. An existing claim keeps its id. */
  claimId?: string
  /**
   * Audit actor for this person (`user:<keyed hash>`, see `meeting-identity.ts`). Audit rows never hold an address; when
   * absent, rows written after the claim exists use `user:<claim id>` and refusals use `user:refused`.
   */
  auditActor?: string
}

export type RegisterIntentResult =
  | {
      ok: true
      claimId: string
      /** The public meeting key of the session actually used (an alias is resolved to its session). */
      meetingKey: string
      created: boolean
      role: 'active' | 'standby'
      state: SessionState
    }
  | { ok: false; reason: IntentRefusal; quota?: 'minutes'; fallbackKey?: string }

function validText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max
}

function validTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

/** End of the post-objection refusal window: scheduled end + 1 h, never earlier than the objection itself + 1 h. */
export function objectionWindowEnd(session: { scheduled_end_at: number | null; objected_at: number | null }): number {
  return Math.max(session.scheduled_end_at ?? 0, session.objected_at ?? 0) + OBJECTION_COOLDOWN_MS
}

export async function registerIntent(db: D1DatabaseLike, input: RegisterIntentInput): Promise<RegisterIntentResult> {
  const { now, policy } = input
  if (
    !validTime(now) ||
    !validText(input.userId, 200) ||
    !validText(input.deviceId, 200) ||
    !validText(input.displayName, 120) ||
    !validText(policy?.orgId, 200) ||
    !PROVIDERS.has(input.provider) ||
    !DELIVERIES.has(input.delivery) ||
    (policy.region !== 'eu' && policy.region !== 'us') ||
    (input.scheduledStartAt != null && !validTime(input.scheduledStartAt)) ||
    (input.scheduledEndAt != null && !validTime(input.scheduledEndAt))
  ) {
    return { ok: false, reason: 'invalid_input' }
  }
  if (
    !MEETING_KEY_SHAPE.test(input.meetingKey) ||
    (input.aliasKey != null && !MEETING_KEY_SHAPE.test(input.aliasKey))
  ) {
    return { ok: false, reason: 'invalid_key' }
  }
  const org = policy.orgId
  const actorOf = (claimId?: string): string => input.auditActor ?? (claimId ? `user:${claimId}` : 'user:refused')
  const actor = actorOf()
  const refuse = async (
    key: string,
    reason: IntentRefusal,
    extra?: { quota?: 'minutes'; fallbackKey?: string }
  ): Promise<RegisterIntentResult> => {
    await auditStmt(db, sessionKey(key, org), now, actor, 'intent_refused', { reason }).run()
    return { ok: false, reason, ...extra }
  }

  // Global switches first, then the org switch, then consent and quota. None of these need the session.
  if (input.killSwitch) return refuse(input.meetingKey, 'kill_switch')
  if (!policy.meetingBotEnabled) return refuse(input.meetingKey, 'org_disabled')
  if (input.delivery === 'none') return refuse(input.meetingKey, 'not_opted_in')
  if (policy.monthlyBotMinutes != null && (policy.botMinutesUsed ?? 0) >= policy.monthlyBotMinutes) {
    return refuse(input.meetingKey, 'quota', { quota: 'minutes' })
  }

  // Alias resolution inside this organisation: first writer wins, a conflicting alias is refused and audited, never
  // merged silently. Another organisation's aliases and sessions are invisible here.
  const aliasOf = (k: string) =>
    db
      .prepare('SELECT meeting_key FROM meeting_aliases WHERE alias_key = ? AND org_id = ?')
      .bind(k, org)
      .first<{ meeting_key: string }>()
  const meetingKey = (await aliasOf(input.meetingKey))?.meeting_key ?? sessionKey(input.meetingKey, org)
  let addAlias = false
  if (input.aliasKey && sessionKey(input.aliasKey, org) !== meetingKey) {
    const existing = await aliasOf(input.aliasKey)
    if (existing) {
      if (existing.meeting_key !== meetingKey) {
        await auditStmt(db, meetingKey, now, actor, 'alias_conflict').run()
        return { ok: false, reason: 'alias_conflict', fallbackKey: publicMeetingKey(existing.meeting_key) }
      }
    } else if (await getSession(db, sessionKey(input.aliasKey, org))) {
      await auditStmt(db, meetingKey, now, actor, 'alias_conflict').run()
      return { ok: false, reason: 'alias_conflict', fallbackKey: input.aliasKey }
    } else {
      // One meeting has one join link: a second, different URL for the same calendar identity is a conflict too.
      const held = await db
        .prepare('SELECT alias_key FROM meeting_aliases WHERE meeting_key = ? LIMIT 1')
        .bind(meetingKey)
        .first<{ alias_key: string }>()
      if (held) {
        await auditStmt(db, meetingKey, now, actor, 'alias_conflict').run()
        return { ok: false, reason: 'alias_conflict', fallbackKey: publicMeetingKey(meetingKey) }
      }
      addAlias = true
    }
  }

  let session = await getSession(db, meetingKey)
  if (session?.state === 'deleted') {
    if (now < objectionWindowEnd(session)) return refuse(meetingKey, 'meeting_objected')
    await runBatch(db, purgeStatements(db, meetingKey, now))
    session = null
  }
  if (session?.state === 'ended') return refuse(meetingKey, 'meeting_ended')

  const existingClaim = await db
    .prepare('SELECT claim_id FROM meeting_claims WHERE meeting_key = ? AND user_id = ?')
    .bind(meetingKey, input.userId)
    .first<{ claim_id: string }>()
  const claimId = existingClaim?.claim_id ?? input.claimId ?? crypto.randomUUID()
  const retentionDays =
    policy.retentionDays && policy.retentionDays > 0 ? Math.floor(policy.retentionDays) : DEFAULT_RETENTION_DAYS

  const statements: Stmt[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO meeting_sessions
           (meeting_key, provider, org_id, region, state, lease_epoch, lease_expires_at, scheduled_start_at, scheduled_end_at,
            retention_days, join_url_sealed, created_at)
         VALUES (?, ?, ?, ?, 'scheduled', 0, 0, ?, ?, ?, ?, ?)`
      )
      .bind(
        meetingKey,
        input.provider,
        policy.orgId,
        policy.region,
        input.scheduledStartAt ?? null,
        input.scheduledEndAt ?? null,
        retentionDays,
        input.joinUrlSealed ?? null,
        now
      ),
    db
      .prepare(
        `UPDATE meeting_sessions SET scheduled_start_at = COALESCE(scheduled_start_at, ?), scheduled_end_at = COALESCE(scheduled_end_at, ?),
                join_url_sealed = COALESCE(join_url_sealed, ?) WHERE meeting_key = ? AND state IN ('scheduled','active')`
      )
      .bind(input.scheduledStartAt ?? null, input.scheduledEndAt ?? null, input.joinUrlSealed ?? null, meetingKey),
    db
      .prepare(
        `INSERT INTO meeting_claims (claim_id, meeting_key, org_id, user_id, device_id, display_name, is_organizer, intent_at, last_seen_at, status, delivery)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'standby', ?)
         ON CONFLICT (meeting_key, org_id, user_id) DO UPDATE SET
           device_id = excluded.device_id, display_name = excluded.display_name, is_organizer = excluded.is_organizer,
           last_seen_at = excluded.last_seen_at, delivery = excluded.delivery,
           intent_at = CASE WHEN meeting_claims.status IN ('lost','released') THEN excluded.intent_at ELSE meeting_claims.intent_at END,
           withdrawn_at = CASE WHEN meeting_claims.status IN ('lost','released') THEN NULL ELSE meeting_claims.withdrawn_at END,
           status = CASE WHEN meeting_claims.status IN ('lost','released') THEN 'standby' ELSE meeting_claims.status END`
      )
      .bind(
        claimId,
        meetingKey,
        org,
        input.userId,
        input.deviceId,
        input.displayName,
        input.isOrganizer ? 1 : 0,
        now,
        now,
        input.delivery
      )
  ]
  if (addAlias && input.aliasKey) {
    statements.push(
      db
        .prepare(
          'INSERT OR IGNORE INTO meeting_aliases (alias_key, org_id, meeting_key, created_at) VALUES (?, ?, ?, ?)'
        )
        .bind(input.aliasKey, org, meetingKey, now),
      auditStmt(db, meetingKey, now, actorOf(claimId), 'alias')
    )
  }
  statements.push(
    auditStmt(db, meetingKey, now, actorOf(claimId), 'intent', {
      created: !session,
      organizer: input.isOrganizer,
      delivery: input.delivery
    })
  )
  await runBatch(db, statements)

  const after = await getSession(db, meetingKey)
  const claim = await db
    .prepare('SELECT claim_id, status FROM meeting_claims WHERE meeting_key = ? AND user_id = ?')
    .bind(meetingKey, input.userId)
    .first<{ claim_id: string; status: ClaimStatus }>()
  return {
    ok: true,
    claimId: claim?.claim_id ?? claimId,
    meetingKey: publicMeetingKey(meetingKey),
    created: !session,
    role: after?.active_claim_id && after.active_claim_id === (claim?.claim_id ?? claimId) ? 'active' : 'standby',
    state: after?.state ?? 'scheduled'
  }
}

export type AcquireRefusal =
  | 'unknown_claim'
  | 'claim_inactive'
  | 'kill_switch'
  | 'org_disabled'
  | 'quota'
  | 'not_top_ranked'
  | 'lease_held'
  | 'session_closed'
  | 'meeting_objected'
  | 'region_mismatch'
  | 'raced'

export interface AcquireInput {
  now: number
  claimId: string
  /** The region of the pod asking (EU/US). When given and different from the session's region the acquire is refused. */
  podRegion?: 'eu' | 'us'
  killSwitch?: boolean
  /** Org switches and quotas as known at dispatch time. Omit to skip those checks. */
  policy?: Pick<OrgPolicy, 'meetingBotEnabled' | 'maxConcurrentBots' | 'monthlyBotMinutes' | 'botMinutesUsed'>
}

export type AcquireResult =
  | { acquired: true; epoch: number; leaseExpiresAt: number }
  | { acquired: false; reason: AcquireRefusal }

/**
 * Section 4.3: one conditional UPDATE decides. It succeeds only for the top-ranked live claim, and only when the lease is
 * free, expired, already its own, or the holder has not yet reached `in_meeting` (the stability rule: a later organiser
 * never preempts a bot that is in the meeting). `RETURNING` hands back the new epoch, the fencing token, atomically.
 */
export async function acquire(db: D1DatabaseLike, input: AcquireInput): Promise<AcquireResult> {
  const { now, claimId, policy } = input
  const claim = await db
    .prepare('SELECT meeting_key, status FROM meeting_claims WHERE claim_id = ?')
    .bind(claimId)
    .first<{ meeting_key: string; status: ClaimStatus }>()
  if (!claim) return { acquired: false, reason: 'unknown_claim' }
  if (claim.status !== 'standby' && claim.status !== 'active') return { acquired: false, reason: 'claim_inactive' }
  const key = claim.meeting_key
  if (input.killSwitch) return { acquired: false, reason: 'kill_switch' }
  if (policy && !policy.meetingBotEnabled) return { acquired: false, reason: 'org_disabled' }
  if (policy?.monthlyBotMinutes != null && (policy.botMinutesUsed ?? 0) >= policy.monthlyBotMinutes) {
    return { acquired: false, reason: 'quota' }
  }

  if (input.podRegion) {
    const sessionRegion = await db
      .prepare('SELECT region FROM meeting_sessions WHERE meeting_key = ?')
      .bind(key)
      .first<{ region: string }>()
    if (sessionRegion && sessionRegion.region !== input.podRegion) return { acquired: false, reason: 'region_mismatch' }
  }

  // A bot that is asking is alive: refresh the claim, then settle any expired holder so the gap is recorded.
  await db.prepare('UPDATE meeting_claims SET last_seen_at = ? WHERE claim_id = ?').bind(now, claimId).run()
  await reapExpired(db, key, now)

  const maxBots = policy?.maxConcurrentBots ?? null
  const won = await db
    .prepare(
      `UPDATE meeting_sessions
          SET active_claim_id = ?, last_claim_id = ?, lease_epoch = lease_epoch + 1, lease_expires_at = ?,
              in_meeting_at = CASE WHEN active_claim_id = ? THEN in_meeting_at ELSE NULL END, state = 'active'
        WHERE meeting_key = ?
          AND state IN ('scheduled','active')
          AND (active_claim_id IS NULL OR lease_expires_at < ? OR active_claim_id = ? OR in_meeting_at IS NULL)
          AND ? = (SELECT claim_id FROM meeting_claims WHERE meeting_key = ? AND status IN ('standby','active') AND last_seen_at >= ? ${RANK_ORDER} LIMIT 1)
          AND (? IS NULL OR active_claim_id = ?
               OR (SELECT COUNT(*) FROM meeting_sessions o WHERE o.org_id = meeting_sessions.org_id AND o.meeting_key <> meeting_sessions.meeting_key
                      AND o.active_claim_id IS NOT NULL AND o.lease_expires_at >= ?) < ?)
      RETURNING lease_epoch, lease_expires_at`
    )
    .bind(
      claimId,
      claimId,
      now + LEASE_TTL_MS,
      claimId,
      key,
      now,
      claimId,
      claimId,
      key,
      now - CLAIM_STALE_MS,
      maxBots,
      claimId,
      now,
      maxBots
    )
    .all<{ lease_epoch: number; lease_expires_at: number }>()
  const row = won.results?.[0]
  if (row) {
    // Cosmetic and self-healing: the holder is 'active', every other live claim 'standby'.
    await db
      .prepare(
        `UPDATE meeting_claims SET status = CASE WHEN claim_id = ? THEN 'active' ELSE 'standby' END
          WHERE meeting_key = ? AND status IN ('standby','active')`
      )
      .bind(claimId, key)
      .run()
    await auditStmt(db, key, now, `bot:${claimId}`, 'acquire', { epoch: row.lease_epoch }).run()
    return { acquired: true, epoch: row.lease_epoch, leaseExpiresAt: row.lease_expires_at }
  }

  const session = await getSession(db, key)
  if (!session) return { acquired: false, reason: 'session_closed' }
  if (session.state === 'deleted') return { acquired: false, reason: 'meeting_objected' }
  if (session.state === 'ended') return { acquired: false, reason: 'session_closed' }
  const top = await topLiveClaim(db, key, now)
  if (!top || top.claim_id !== claimId) return { acquired: false, reason: 'not_top_ranked' }
  if (
    session.active_claim_id &&
    session.active_claim_id !== claimId &&
    session.lease_expires_at >= now &&
    session.in_meeting_at != null
  ) {
    return { acquired: false, reason: 'lease_held' }
  }
  if (maxBots != null) return { acquired: false, reason: 'quota' }
  return { acquired: false, reason: 'raced' }
}

export type HeartbeatResult =
  | { ok: true; leaseExpiresAt: number; leave: null | 'kill_switch' | 'org_disabled' }
  | { ok: false; error: 'fenced'; sessionState: SessionState | null }

export interface FencedInput {
  now: number
  claimId: string
  epoch: number
}

/** Fenced lease renewal. The answer tells the bot to leave when the kill switch or the org switch is off. */
export async function heartbeat(
  db: D1DatabaseLike,
  input: FencedInput & { killSwitch?: boolean; orgEnabled?: boolean }
): Promise<HeartbeatResult> {
  const r = await db
    .prepare(
      `UPDATE meeting_sessions SET lease_expires_at = ?
        WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active' RETURNING lease_expires_at, meeting_key`
    )
    .bind(input.now + LEASE_TTL_MS, input.claimId, input.epoch)
    .all<{ lease_expires_at: number; meeting_key: string }>()
  const row = r.results?.[0]
  if (!row) return { ok: false, error: 'fenced', sessionState: await sessionStateOf(db, input.claimId) }
  await db.prepare('UPDATE meeting_claims SET last_seen_at = ? WHERE claim_id = ?').bind(input.now, input.claimId).run()
  const leave = input.killSwitch ? 'kill_switch' : input.orgEnabled === false ? 'org_disabled' : null
  return { ok: true, leaseExpiresAt: row.lease_expires_at, leave }
}

async function sessionStateOf(db: D1DatabaseLike, claimId: string): Promise<SessionState | null> {
  const row = await db
    .prepare(
      'SELECT s.state AS state FROM meeting_claims c JOIN meeting_sessions s ON s.meeting_key = c.meeting_key WHERE c.claim_id = ?'
    )
    .bind(claimId)
    .first<{ state: SessionState }>()
  return row?.state ?? null
}

export interface SealerPort {
  /** Seals one chunk of transcript text (AES-GCM under the Operator key in production). */
  seal(plaintext: string, context: { meetingKey: string; epoch: number; seq: number }): Promise<Uint8Array>
}

export interface AppendChunkInput extends FencedInput {
  seq: number
  speaker?: string | null
  startMs: number
  endMs: number
  /** Already sealed; this module never sees transcript text. */
  textSealed: Uint8Array
}

export type AppendChunkResult = { ok: true; duplicate: boolean } | { ok: false; error: 'fenced' | 'invalid_chunk' }

export async function appendTranscriptChunk(db: D1DatabaseLike, input: AppendChunkInput): Promise<AppendChunkResult> {
  const { seq, startMs, endMs, textSealed } = input
  if (
    !Number.isInteger(seq) ||
    seq < 0 ||
    !Number.isInteger(startMs) ||
    startMs < 0 ||
    !Number.isInteger(endMs) ||
    endMs < startMs ||
    !(textSealed instanceof Uint8Array) ||
    textSealed.byteLength === 0 ||
    textSealed.byteLength > MAX_CHUNK_BYTES ||
    (input.speaker != null && input.speaker.length > 128)
  ) {
    return { ok: false, error: 'invalid_chunk' }
  }
  const r = await db
    .prepare(
      `INSERT INTO meeting_transcript_chunks (meeting_key, org_id, lease_epoch, seq, speaker, start_ms, end_ms, text_sealed)
         SELECT meeting_key, org_id, lease_epoch, ?, ?, ?, ?, ? FROM meeting_sessions
          WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'
       ON CONFLICT (meeting_key, org_id, lease_epoch, seq) DO NOTHING RETURNING seq`
    )
    .bind(seq, input.speaker ?? null, startMs, endMs, textSealed, input.claimId, input.epoch)
    .all<{ seq: number }>()
  if (r.results?.length) return { ok: true, duplicate: false }
  // Nothing inserted: either the fence failed or this (epoch, seq) is already stored (a retried upload).
  return (await isFenced(db, input.claimId, input.epoch))
    ? { ok: false, error: 'fenced' }
    : { ok: true, duplicate: true }
}

/** Seal then append, for callers that hold the text. The sealer is a port; no crypto lives in this module. */
export async function sealAndAppend(
  db: D1DatabaseLike,
  sealer: SealerPort,
  input: Omit<AppendChunkInput, 'textSealed'> & { text: string }
): Promise<AppendChunkResult> {
  const session = await db
    .prepare(
      `SELECT meeting_key FROM meeting_sessions WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'`
    )
    .bind(input.claimId, input.epoch)
    .first<{ meeting_key: string }>()
  if (!session) return { ok: false, error: 'fenced' }
  const { text, ...rest } = input
  const textSealed = await sealer.seal(text, { meetingKey: session.meeting_key, epoch: input.epoch, seq: input.seq })
  return appendTranscriptChunk(db, { ...rest, textSealed })
}

export type GapResult = { ok: true; closed: number } | { ok: false; error: 'fenced' }

/** Closes every open gap of the session (fenced). */
export async function closeGap(db: D1DatabaseLike, input: FencedInput): Promise<GapResult> {
  const r = await db
    .prepare(
      `UPDATE meeting_gaps SET to_at = ? WHERE to_at IS NULL
          AND meeting_key = (SELECT meeting_key FROM meeting_sessions WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active')
       RETURNING from_at`
    )
    .bind(input.now, input.claimId, input.epoch)
    .all<{ from_at: number }>()
  if (r.results?.length) return { ok: true, closed: r.results.length }
  return (await isFenced(db, input.claimId, input.epoch)) ? { ok: false, error: 'fenced' } : { ok: true, closed: 0 }
}

/**
 * The bot reached `in_meeting` (fenced): records the time, closes the open gap and audits `join`. From here a
 * later-enrolling organiser can no longer preempt this holder.
 */
export async function markInMeeting(db: D1DatabaseLike, input: FencedInput): Promise<GapResult> {
  const guard = fenceGuard(input.claimId, input.epoch)
  await runBatch(db, [
    db
      .prepare(`UPDATE meeting_gaps SET to_at = ? WHERE to_at IS NULL AND meeting_key = (${guard.sql})`)
      .bind(input.now, ...guard.params),
    guardedAuditStmt(db, guard, input.now, `bot:${input.claimId}`, 'join', { epoch: input.epoch }),
    db
      .prepare(
        `UPDATE meeting_sessions SET in_meeting_at = COALESCE(in_meeting_at, ?), started_at = COALESCE(started_at, ?)
          WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'`
      )
      .bind(input.now, input.now, input.claimId, input.epoch)
  ])
  return (await isFenced(db, input.claimId, input.epoch)) ? { ok: false, error: 'fenced' } : { ok: true, closed: 0 }
}

export interface MeetingStatus {
  role: 'active' | 'standby' | 'none'
  /** Display name of the user whose bot is taking notes. Never any other user's settings. */
  notesBy: string | null
  state: SessionState | null
  gaps: number
}

/**
 * Stand-down contract (section 4.5). The desktop polls with its own claim; the poll doubles as its liveness signal
 * (`touch`, default on). The answer carries the active user's display name only.
 */
export async function status(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; touch?: boolean }
): Promise<MeetingStatus> {
  const none: MeetingStatus = { role: 'none', notesBy: null, state: null, gaps: 0 }
  const claim = await db
    .prepare('SELECT meeting_key, status FROM meeting_claims WHERE claim_id = ?')
    .bind(input.claimId)
    .first<{ meeting_key: string; status: ClaimStatus }>()
  if (!claim) return none
  const session = await getSession(db, claim.meeting_key)
  if (!session) return none
  const gaps = await db
    .prepare('SELECT COUNT(*) AS n FROM meeting_gaps WHERE meeting_key = ?')
    .bind(claim.meeting_key)
    .first<{ n: number }>()
  const live = claim.status === 'standby' || claim.status === 'active'
  if (live && input.touch !== false) {
    await db
      .prepare('UPDATE meeting_claims SET last_seen_at = ? WHERE claim_id = ?')
      .bind(input.now, input.claimId)
      .run()
  }
  const holder = session.active_claim_id
    ? await db
        .prepare('SELECT display_name FROM meeting_claims WHERE claim_id = ?')
        .bind(session.active_claim_id)
        .first<{ display_name: string }>()
    : null
  const sessionOpen = session.state === 'scheduled' || session.state === 'active'
  const role = !live || !sessionOpen ? 'none' : session.active_claim_id === input.claimId ? 'active' : 'standby'
  return {
    role,
    notesBy: sessionOpen ? (holder?.display_name ?? null) : null,
    state: session.state,
    gaps: gaps?.n ?? 0
  }
}
