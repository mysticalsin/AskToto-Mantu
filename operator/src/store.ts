import { type CrmSendRow } from './crm'
import { mergeSeatLicenseLabel } from './fleet'
import { projectEventTelemetry } from './privacy'
import { applyPulse, isSessionStale, type PulseKind, type SessionRow as SessionState } from './sessions'

export interface IssuedLicenseRow {
  jti: string
  last4: string
  key_hash: string
  days: number
  iat: number
  exp: number
  revoked: number
  created_at: number
  created_by: string | null
  /** Group/tier issuance (section 9c). null on every license minted before Groups shipped. */
  group_id?: string | null
  tier?: string | null
  /** Who it was issued to: an email or a device id, set by the Groups license-generate flow. */
  member?: string | null
  activated_device?: string | null
  activated_at?: number | null
  /** Zero-config enrolment (O02). null/undefined = admin-issued (every row minted before enrolment shipped);
   *  'sso-enroll' | 'token-enroll' = minted by `POST /v1/enroll`. */
  origin?: string | null
  /** jti this licence replaces. Revoked only once this one binds to the device through a heartbeat. */
  supersedes?: string | null
}

export interface SeatRow {
  device_id: string
  seat_hash: string
  os: string
  app_version: string
  first_seen: number
  last_seen: number
  country: string | null
  city: string | null
  region?: string | null
  lat: number | null
  lon: number | null
  last_index_at: number | null
  hostname: string | null
  sso_email: string | null
  license: string | null
  approval?: string | null
  license_jti?: string | null
  /** 'sso' | 'token' when the seat's active licence came from `POST /v1/enroll`; null for admin seats. */
  enroll_method?: string | null
  /** The e-mail the Worker itself verified from an Entra ID token. Never the device-claimed `sso_email`. */
  sso_verified_email?: string | null
}

/** Enrolment tokens (O03). Only `secret_hash` is stored. */
export interface EnrollTokenRow {
  kid: string
  secret_hash: string
  label: string
  /** 'release' | 'qa' | 'staging' */
  channel: string
  tier: string
  license_days: number
  max_devices: number
  daily_cap: number
  enrolled_count: number
  created_at: number
  created_by: string
  expires_at: number
  revoked_at: number | null
  revoked_by: string | null
  revoke_reason: string | null
}

export type EnrollMethod = 'sso' | 'token' | 'renew'

export interface EnrollmentRow {
  id: string
  device_id: string
  method: EnrollMethod
  token_kid: string | null
  sso_oid_hash: string | null
  sso_email: string | null
  license_jti: string
  supersedes: string | null
  created_at: number
  app_version: string | null
  os: string | null
}

export type EnrollSlotResult = 'ok' | 'missing' | 'revoked' | 'expired' | 'cap-devices' | 'cap-daily'

export interface EnrollmentQuery {
  deviceId?: string
  tokenKid?: string
  since?: number
  /** Only rows that replaced an earlier licence (re-enrolments and renewals). */
  supersedingOnly?: boolean
  limit?: number
}

export interface EventRow {
  id: string
  ts: number
  kind: string
  actor: string | null
  device_id: string | null
  country: string | null
  detail: string | null
  /** Lets a plain EventRow[] be handed to a generic Record<string, unknown>[] consumer (CSV export). */
  [key: string]: unknown
}

/** Extra filters resolved against the seat joined by device_id, not stored on the event itself. */
export interface EventsQueryOpts {
  since?: number
  until?: number
  kinds?: string[]
  deviceId?: string
  country?: string
  os?: string
  version?: string
  q?: string
  cursor?: string
  limit?: number
}

export interface EventsPage {
  rows: EventRow[]
  nextCursor: string | null
}

export interface VaultKeyMeta {
  id: string
  provider: string
  label: string
  last4: string
  status: string
  createdAt: number
  rotatedAt: number | null
  revokedAt: number | null
}

export interface VaultKeyRow {
  id: string
  provider: string
  label: string
  last4: string
  cipher: string
  iv: string
  status: string
  created_at: number
  created_by: string
  rotated_at: number | null
  revoked_at: number | null
}

/** The one audit row a `putVaultKeys` call records — exactly one per call, covering every row it
 *  writes, never one per row. `action` is always `'vault-write'`; there is no ask and no request/route. */
export interface VaultWriteAudit {
  id: string
  ts: number
  actor: string
  detail: string
}

export interface AskRow {
  id: string
  device_id: string
  ts: number
  mode: string | null
  skill_id: string | null
  skill_version: string | null
  provider: string | null
  model: string | null
  ttft_ms: number | null
  total_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read: number | null
  cache_write: number | null
  cache_uncached: number | null
  cache_status: string | null
  cache_ttl: string | null
  outcome: string | null
  rating: string | null
  prompt_cipher: string | null
  prompt_iv: string | null
  preview: string | null
  /**
   * Closed-taxonomy label from src/shared/question-type.ts, normalized on ingest. null = the seat
   * never sent one (pre-type build or the D1 column is not migrated yet), never free text.
   */
  question_type: string | null
  /** Portal path tag (FRAME G9). Optional so a D1 one migration behind still reads. */
  path_tag?: string | null
}

function isDeliveredAsk(row: AskRow): boolean {
  return row.outcome === 'answered' || row.outcome === 'thumbs-down'
}

/** Worker metering and seat metadata can arrive in either order under the same owned Ask id.
 *  Keep complementary fields, but never blend a failed provider attempt into the delivered failover. */
export function mergeOwnedAsk(previous: AskRow, incoming: AskRow): AskRow {
  const delivered =
    isDeliveredAsk(previous) && incoming.outcome === 'error'
      ? previous
      : isDeliveredAsk(incoming) && previous.outcome === 'error'
        ? incoming
        : null
  if (delivered) {
    const rating = incoming.rating ?? previous.rating
    return {
      ...delivered,
      id: previous.id,
      device_id: previous.device_id,
      ts: Math.min(previous.ts, incoming.ts),
      rating,
      outcome: rating === 'down' ? 'thumbs-down' : delivered.outcome
    }
  }

  const merged = { ...previous } as Record<string, unknown>
  for (const [key, value] of Object.entries(incoming)) {
    if (key !== 'id' && key !== 'device_id' && value !== null && value !== undefined) merged[key] = value
  }
  merged.ts = Math.min(previous.ts, incoming.ts)
  merged.mode =
    incoming.mode && incoming.mode !== 'operator'
      ? incoming.mode
      : previous.mode && previous.mode !== 'operator'
        ? previous.mode
        : (incoming.mode ?? previous.mode)
  if (incoming.mode === 'operator' && previous.mode && previous.mode !== 'operator') {
    merged.preview = previous.preview ?? incoming.preview
  }
  if (merged.rating === 'down') merged.outcome = 'thumbs-down'
  return merged as unknown as AskRow
}

export interface PulseRow {
  id: string
  device_id: string
  ts: number
  kind: 'heartbeat' | 'ask'
  country: string | null
  city: string | null
  region?: string | null
}

export interface ProposalRow {
  id: string
  skill_id: string
  from_version: string
  evidence_json: string
  diff: string
  rationale: string
  status: string
  created_by: string
  created_at: number
  decided_at: number | null
  reject_reason: string | null
}

export interface PackRow {
  id: string
  skill_id: string
  version: string
  sha256: string
  body: string
  signed: string
  pushed_at: number
  pushed_by: string
}

/** packs without the (potentially large) signed body, for bounded dashboard reads. */
export type PackMeta = Omit<PackRow, 'body'>

export interface AuditRow {
  ts: number
  actor: string
  action: string
  ask_id: string | null
  detail: string
  request_id: string | null
  route: string | null
  /** Lets a plain AuditRow[] be handed to a generic Record<string, unknown>[] consumer (CSV export). */
  [key: string]: unknown
}

export interface AuditQueryOpts {
  since?: number
  actor?: string
  action?: string
}

export type { SessionState as SessionRow }

export interface SessionsQueryOpts {
  since?: number
  until?: number
  deviceId?: string
  cursor?: string
  limit: number
}

export interface SessionsPage {
  rows: SessionState[]
  nextCursor: string | null
}

export interface SessionDetail {
  session: SessionState
  pulses: PulseRow[]
}

export interface GroupRow {
  id: string
  name: string
  tier: string
  notes: string | null
  created_at: number
  created_by: string | null
}

export type GroupMemberKind = 'email' | 'device'

export interface GroupMemberRow {
  group_id: string
  member: string
  kind: GroupMemberKind
  added_at: number
  added_by: string | null
}

export interface TierRow {
  id: string
  label: string
  entitlements_json: string
  updated_at: number
}

/** Métis / Métis Light defaults (section 9c), editable afterward in Settings -> Tiers. */
export const DEFAULT_TIER_ENTITLEMENTS: Record<string, string[]> = {
  metis: ['ask', 'listen', 'recap', 'crm_push', 'operator_keys', 'intelligence', 'integrations'],
  'metis-light': ['ask', 'intelligence'],
  /** Zero-config reporting seats (O02): they report usage and health, and are entitled to nothing else. */
  reporting: []
}

/** Tiers an admin can assign and edit. `reporting` is deliberately not seeded: it is the code-defined floor
 *  of an auto-enrolled seat (no entitlements), resolved from `DEFAULT_TIER_ENTITLEMENTS` when no row exists. */
export const SEEDED_TIER_IDS = ['metis', 'metis-light'] as const

export function defaultTiers(now: number): TierRow[] {
  return SEEDED_TIER_IDS.map((id) => ({
    id,
    label: id === 'metis' ? 'Métis' : 'Métis Light',
    entitlements_json: JSON.stringify(DEFAULT_TIER_ENTITLEMENTS[id]),
    updated_at: now
  }))
}

export interface IntegrationRow {
  id: string
  kind: string
  label: string
  base_url: string | null
  cipher: string | null
  iv: string | null
  last4: string | null
  scope_json: string
  status: string
  created_at: number
  created_by: string | null
  rotated_at: number | null
  revoked_at: number | null
  last_used_at: number | null
  uses: number
}

export type IntegrationMeta = Omit<IntegrationRow, 'cipher' | 'iv'>

export function toIntegrationMeta(row: IntegrationRow): IntegrationMeta {
  const { cipher: _cipher, iv: _iv, ...meta } = row
  return meta
}

export interface IntegrationGrantRow {
  id: string
  integration_id: string
  device_id: string
  ts: number
}

export interface AskSummaryBucketRow {
  day_ts: number
  provider: string
  model: string
  device_id: string
  asks: number
  answered: number
  errors: number
  rated: number
  thumbs_up: number
  input_tokens: number
  output_tokens: number
  cache_read: number
  cache_write: number
  cache_uncached: number
  with_tokens: number
  missing_tokens: number
}

export interface UncappedAsksResult {
  rows: AskRow[]
  totalCount: number
  truncated: boolean
}

export interface OperatorStore {
  takeNonce(nonce: string, ts: number): Promise<boolean>
  hitRate(deviceId: string, now: number, windowMs: number, max: number): Promise<boolean>
  /** In-memory stores only. D1 ages `rate_limits` out through retention instead of exposing a count. */
  rateBucketCount?(): number
  upsertSeat(row: SeatRow): Promise<void>
  updateSeatApproval(deviceId: string, approval: string): Promise<boolean>
  deleteSeat?(deviceId: string): Promise<boolean>
  getSeat(deviceId: string): Promise<SeatRow | null>
  /** True only when this device inserted or updated its own Ask id. */
  insertAsk(row: AskRow): Promise<boolean>
  updateAskRating(id: string, rating: string): Promise<void>
  listAsks(limit: number, since?: number): Promise<AskRow[]>
  /** Exact count of asks in store (optional since floor) so analytics can disclose coverage honestly. */
  countAsks?(since?: number): Promise<number>
  /** Paginated, zero-prompt-content Ask read with exact total count and explicit truncation flag (E3). */
  listAsksUncapped?(since?: number, maxRows?: number): Promise<UncappedAsksResult>
  /** SQL GROUP BY daily/provider/model/device rollup for large fleets (E3). */
  summarizeAsksInWindow?(since?: number): Promise<AskSummaryBucketRow[]>
  /** Input plus output tokens of one device's Portal-proxied asks (`portal-cf` / `portal-direct`) at or after `since`. */
  sumSeatManagedTokensSince(deviceId: string, since: number): Promise<number | null>
  getAsk(id: string): Promise<AskRow | null>
  listSeats(): Promise<SeatRow[]>
  /** True only when this pulse id was newly inserted; Ask retries use it to avoid double-counting sessions. */
  insertPulse(row: PulseRow): Promise<boolean>
  /** Commit the pulse and its session aggregate together; false means this pulse id was already recorded. */
  recordPulseSession(row: PulseRow, seatMeta: { os: string | null; app_version: string | null }): Promise<boolean>
  listPulses(since: number): Promise<PulseRow[]>
  listProposals(limit?: number): Promise<ProposalRow[]>
  getProposal(id: string): Promise<ProposalRow | null>
  putProposal(row: ProposalRow): Promise<void>
  listPacks(): Promise<PackMeta[]>
  latestPacks(): Promise<PackMeta[]>
  putPack(row: PackRow): Promise<void>
  upsertCrm(row: CrmSendRow): Promise<void>
  getCrm(id: string): Promise<CrmSendRow | null>
  listCrm(limit: number): Promise<CrmSendRow[]>
  listCrmRetries(deviceId: string): Promise<CrmSendRow[]>
  audit(
    id: string,
    ts: number,
    actor: string,
    action: string,
    askId: string | null,
    detail: string,
    meta?: { requestId?: string; route?: string }
  ): Promise<void>
  listAudit(limit: number, opts?: AuditQueryOpts): Promise<AuditRow[]>
  insertEvent(row: EventRow): Promise<void>
  listEvents(limit: number): Promise<EventRow[]>
  listEvents(limit: number, opts: EventsQueryOpts): Promise<EventsPage>
  countEventsByKind(since: number, until: number): Promise<Record<string, number>>
  listVaultMeta(): Promise<VaultKeyMeta[]>
  listVaultRows(): Promise<VaultKeyRow[]>
  getVaultKey(id: string): Promise<VaultKeyRow | null>
  putVaultKey(row: VaultKeyRow): Promise<void>
  /** Persists every row, supersedes its own provider's other active rows, and records exactly one
   *  'vault-write' audit row and one 'vault' event for the whole call — all as a single
   *  transaction. Cloudflare provisioning writes a gateway row and an account row together; a
   *  partial failure must never leave one committed without the other, or either row without its
   *  audit/event, or the audit/event without its rows. */
  putVaultKeys(rows: VaultKeyRow[], audit: VaultWriteAudit, event: EventRow): Promise<void>
  clearVaultSecret(id: string): Promise<void>
  putIssuedLicense(row: IssuedLicenseRow): Promise<void>
  getIssuedLicense(jti: string): Promise<IssuedLicenseRow | null>
  listIssuedLicenses(limit?: number): Promise<IssuedLicenseRow[]>
  updateIssuedLicense(jti: string, patch: Partial<IssuedLicenseRow>): Promise<boolean>
  /** Atomically bind an active verified licence to one device, preserving admin revocation. */
  bindIssuedLicense(jti: string, keyHash: string, deviceId: string, now: number): Promise<boolean>
  revokeIssuedLicense(jti: string, now: number): Promise<boolean>
  deleteIssuedLicense?(jti: string): Promise<boolean>

  // Sessions (operator/src/sessions.ts owns the pure 2-minute-gap math this wraps with I/O).
  touchSession(
    deviceId: string,
    ts: number,
    kind: PulseKind,
    geo: { country: string | null; city: string | null },
    seatMeta: { os: string | null; app_version: string | null }
  ): Promise<SessionState>
  listSessions(opts: SessionsQueryOpts): Promise<SessionsPage>
  getSession(id: string): Promise<SessionDetail | null>
  closeStaleSessions(now: number): Promise<number>

  // Groups and tiers (section 9c).
  listGroups(): Promise<GroupRow[]>
  getGroup(id: string): Promise<GroupRow | null>
  putGroup(row: GroupRow): Promise<void>
  deleteGroup(id: string): Promise<void>
  listGroupMembers(groupId: string): Promise<GroupMemberRow[]>
  /** Single-query read of every group membership row (avoids N+1 on dashboard/impact loads). */
  listAllGroupMembers?(): Promise<GroupMemberRow[]>
  putGroupMember(row: GroupMemberRow): Promise<void>
  deleteGroupMember(groupId: string, member: string): Promise<void>
  listTiers(): Promise<TierRow[]>
  putTier(row: TierRow): Promise<void>

  // Integrations hub (section 9c).
  listIntegrationsMeta(): Promise<IntegrationMeta[]>
  listIntegrationRows(): Promise<IntegrationRow[]>
  getIntegration(id: string): Promise<IntegrationRow | null>
  putIntegration(row: IntegrationRow): Promise<void>
  insertIntegrationGrant(row: IntegrationGrantRow): Promise<void>
  listIntegrationGrants(integrationId: string, limit: number): Promise<IntegrationGrantRow[]>
  bumpIntegrationUse(id: string, now: number): Promise<void>

  // Zero-config reporting enrolment (O02/O03/O04).
  putEnrollToken(row: EnrollTokenRow): Promise<void>
  getEnrollToken(kid: string): Promise<EnrollTokenRow | null>
  listEnrollTokens(): Promise<EnrollTokenRow[]>
  /** True only when the token existed and was still active; a second revoke changes nothing. */
  revokeEnrollToken(kid: string, by: string, reason: string, now: number): Promise<boolean>
  /** Checks the token is usable and, for a device not yet enrolled by it, takes one `max_devices` slot
   *  atomically (a conditional UPDATE, so two parallel requests cannot both take the last slot). */
  claimEnrollTokenSlot(kid: string, now: number, dayStart: number, newDevice: boolean): Promise<EnrollSlotResult>
  putEnrollment(row: EnrollmentRow): Promise<void>
  /** Newest first. */
  listEnrollments(opts: EnrollmentQuery): Promise<EnrollmentRow[]>
  countEnrollments(opts: EnrollmentQuery): Promise<number>
  /** Distinct devices that hold an active (unrevoked, unexpired) SSO-enrolled licence for this directory object. */
  listActiveSsoDevices(oidHash: string, nowMs: number): Promise<string[]>
  /** Cascade for a revoked token: revokes every licence it minted. Returns how many were newly revoked. */
  revokeLicensesEnrolledByToken(kid: string, now: number): Promise<number>
  /** Records which enrolment path the seat's active licence came from (null clears it). No-op without a seat row. */
  setSeatEnrollment(deviceId: string, method: string | null, verifiedEmail: string | null): Promise<void>
  /** Small admin-editable settings on `operator_settings` (the raw JSON text, or null when unset). */
  getSetting(key: string): Promise<string | null>
  putSetting(key: string, valueJson: string, actor: string, now: number): Promise<void>
  /** Retention: enrolment rows older than `before` whose licence has expired (or no longer exists). */
  pruneEnrollments(before: number, nowMs: number, cap: number): Promise<number>

  // Retention (operator/src/retention.ts calls this per table it prunes).
  pruneTable(
    table: 'events' | 'audit' | 'asks' | 'crm_sends' | 'rate_limits',
    before: number,
    cap: number
  ): Promise<number>
}

const PULSE_TTL_MS = 8 * 24 * 60 * 60 * 1000
const SESSION_GAP_MS = 2 * 60 * 1000

/** Workers-safe base64url (no node:buffer): btoa/atob are in both the WebWorker and Node globals. */
function toBase64Url(raw: string): string {
  const bytes = new TextEncoder().encode(raw)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const pad = (4 - (padded.length % 4)) % 4
  const bin = atob(padded + '='.repeat(pad))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function encodeCursor(ts: number, id: string): string {
  return toBase64Url(`${ts}:${id}`)
}

function decodeCursor(cursor: string | undefined): { ts: number; id: string } | null {
  if (!cursor) return null
  try {
    const raw = fromBase64Url(cursor)
    // The timestamp has no colon; event IDs can (for example `ask:<id>`).
    const i = raw.indexOf(':')
    if (i < 0) return null
    const ts = Number(raw.slice(0, i))
    const id = raw.slice(i + 1)
    if (!Number.isFinite(ts) || !id) return null
    return { ts, id }
  } catch {
    return null
  }
}

function eventMatchesSeat(
  e: EventRow,
  seat: SeatRow | undefined,
  opts: Pick<EventsQueryOpts, 'os' | 'version' | 'country' | 'q'>
): boolean {
  if (opts.os && (seat?.os || '').toLowerCase() !== opts.os.toLowerCase()) return false
  if (opts.version && (seat?.app_version || '') !== opts.version) return false
  if (opts.country && (e.country || seat?.country || '').toUpperCase() !== opts.country.toUpperCase()) return false
  if (opts.q) {
    const q = opts.q.toLowerCase()
    const haystack = [
      e.kind,
      e.device_id,
      e.country,
      projectEventTelemetry(e).detail,
      seat?.hostname,
      seat?.sso_email,
      seat?.os,
      seat?.app_version
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    if (!haystack.includes(q)) return false
  }
  return true
}

function filterAndPageEvents(all: EventRow[], seatsById: Map<string, SeatRow>, opts: EventsQueryOpts): EventsPage {
  const limit = opts.limit && opts.limit > 0 ? opts.limit : 50
  const cursor = decodeCursor(opts.cursor)
  let rows = all.filter((e) => {
    if (opts.since != null && e.ts < opts.since) return false
    if (opts.until != null && e.ts > opts.until) return false
    if (opts.kinds && opts.kinds.length && !opts.kinds.includes(e.kind)) return false
    if (opts.deviceId && e.device_id !== opts.deviceId) return false
    const seat = e.device_id ? seatsById.get(e.device_id) : undefined
    return eventMatchesSeat(e, seat, opts)
  })
  rows = rows.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id))
  if (cursor) {
    rows = rows.filter((e) => e.ts < cursor.ts || (e.ts === cursor.ts && e.id < cursor.id))
  }
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const nextCursor = page.length === limit && last ? encodeCursor(last.ts, last.id) : null
  return { rows: page, nextCursor }
}

function filterEnrollments(rows: EnrollmentRow[], opts: EnrollmentQuery): EnrollmentRow[] {
  return rows.filter(
    (e) =>
      (opts.deviceId === undefined || e.device_id === opts.deviceId) &&
      (opts.tokenKid === undefined || e.token_kid === opts.tokenKid) &&
      (opts.since === undefined || e.created_at >= opts.since) &&
      (!opts.supersedingOnly || e.supersedes !== null)
  )
}

export function memoryStore(): OperatorStore {
  const nonces = new Set<string>()
  const rates = new Map<string, { window_start: number; count: number }>()
  const seats = new Map<string, SeatRow>()
  const asks = new Map<string, AskRow>()
  const pulses: PulseRow[] = []
  const proposals = new Map<string, ProposalRow>()
  const packs = new Map<string, PackRow>()
  const crm = new Map<string, CrmSendRow>()
  const audits: AuditRow[] = []
  const events = new Map<string, EventRow>()
  const vault = new Map<string, VaultKeyRow>()
  const issued = new Map<string, IssuedLicenseRow>()
  const sessions = new Map<string, SessionState>()
  const groups = new Map<string, GroupRow>()
  const groupMembers = new Map<string, GroupMemberRow>()
  const tiers = new Map<string, TierRow>()
  const integrations = new Map<string, IntegrationRow>()
  const integrationGrants: IntegrationGrantRow[] = []
  const enrollTokens = new Map<string, EnrollTokenRow>()
  const enrollments: EnrollmentRow[] = []
  const settingsKv = new Map<string, string>()
  let idSeq = 0
  const nextId = (): string => `mem-${++idSeq}`

  function openSessionFor(deviceId: string): SessionState | null {
    let best: SessionState | null = null
    for (const s of sessions.values()) {
      if (s.device_id !== deviceId) continue
      if (!best || s.started_at > best.started_at) best = s
    }
    return best
  }

  function listEventsOverload(limit: number): Promise<EventRow[]>
  function listEventsOverload(limit: number, opts: EventsQueryOpts): Promise<EventsPage>
  async function listEventsOverload(limit: number, opts?: EventsQueryOpts): Promise<EventRow[] | EventsPage> {
    if (opts) return filterAndPageEvents([...events.values()], seats, { ...opts, limit: opts.limit ?? limit })
    return [...events.values()].sort((a, b) => b.ts - a.ts).slice(0, limit)
  }

  return {
    async takeNonce(nonce) {
      if (nonces.has(nonce)) return true
      nonces.add(nonce)
      return false
    },
    async hitRate(deviceId, now, windowMs, max) {
      const cur = rates.get(deviceId)
      let limited = false
      if (!cur || now - cur.window_start > windowMs) {
        rates.set(deviceId, { window_start: now, count: 1 })
      } else {
        cur.count++
        limited = cur.count > max
      }
      // Drop expired keys once the map is large, so distinct devices cannot grow it without limit.
      // A key just written has window_start === now, so this sweep keeps it.
      if (rates.size > 10_000) {
        for (const [k, v] of rates) if (now - v.window_start > windowMs) rates.delete(k)
      }
      return limited
    },
    rateBucketCount() {
      return rates.size
    },
    async upsertSeat(row) {
      const prev = seats.get(row.device_id)
      seats.set(row.device_id, {
        ...row,
        os: row.os && row.os !== 'unknown' ? row.os : (prev?.os ?? row.os),
        app_version: row.app_version || prev?.app_version || '',
        first_seen: prev?.first_seen ?? row.first_seen,
        country: row.country ?? prev?.country ?? null,
        city: row.city ?? prev?.city ?? null,
        region: row.region ?? prev?.region ?? null,
        lat: row.lat ?? prev?.lat ?? null,
        lon: row.lon ?? prev?.lon ?? null,
        last_index_at: row.last_index_at ?? prev?.last_index_at ?? null,
        hostname: row.hostname ?? prev?.hostname ?? null,
        sso_email: row.sso_email ?? prev?.sso_email ?? null,
        license: mergeSeatLicenseLabel(row.license, prev?.license, row.license_jti ?? prev?.license_jti),
        license_jti: row.license_jti ?? prev?.license_jti ?? null,
        enroll_method: row.enroll_method ?? prev?.enroll_method ?? null,
        sso_verified_email: row.sso_verified_email ?? prev?.sso_verified_email ?? null,
        approval:
          prev?.approval ??
          row.approval ??
          ((prev?.license || '').toLowerCase() === 'approved' ? 'approved' : 'pending')
      })
    },
    async updateSeatApproval(deviceId, approval) {
      const prev = seats.get(deviceId)
      if (!prev) return false
      seats.set(deviceId, { ...prev, approval })
      return true
    },
    async deleteSeat(deviceId) {
      if (!seats.has(deviceId)) return false
      seats.delete(deviceId)
      for (const [id, s] of sessions) if (s.device_id === deviceId) sessions.delete(id)
      for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].device_id === deviceId) pulses.splice(i, 1)
      return true
    },
    async getSeat(deviceId) {
      return seats.get(deviceId) ?? null
    },
    async insertAsk(row) {
      const previous = asks.get(row.id)
      if (previous && previous.device_id !== row.device_id) return false
      asks.set(row.id, previous ? mergeOwnedAsk(previous, row) : row)
      return true
    },
    async updateAskRating(id, rating) {
      const row = asks.get(id)
      if (row) {
        row.rating = rating
        if (rating === 'down') row.outcome = 'thumbs-down'
      }
    },
    async listAsks(limit, since) {
      let rows = [...asks.values()]
      if (since != null) rows = rows.filter((a) => a.ts >= since)
      return rows.sort((a, b) => b.ts - a.ts).slice(0, limit)
    },
    async countAsks(since) {
      if (since == null) return asks.size
      let n = 0
      for (const a of asks.values()) if (a.ts >= since) n++
      return n
    },
    async listAsksUncapped(since, maxRows = 50_000) {
      let rows = [...asks.values()]
      if (since != null) rows = rows.filter((a) => a.ts >= since)
      const totalCount = rows.length
      rows.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id))
      const capped = rows.slice(0, maxRows)
      return { rows: capped, totalCount, truncated: totalCount > capped.length }
    },
    async summarizeAsksInWindow(since) {
      const map = new Map<string, AskSummaryBucketRow>()
      for (const a of asks.values()) {
        if (since != null && a.ts < since) continue
        const dayTs = Math.floor(a.ts / 86_400_000) * 86_400_000
        const provider = a.provider || 'unknown'
        const model = a.model || 'unknown'
        const key = `${dayTs}\0${provider}\0${model}\0${a.device_id}`
        const cur = map.get(key) ?? {
          day_ts: dayTs,
          provider,
          model,
          device_id: a.device_id,
          asks: 0,
          answered: 0,
          errors: 0,
          rated: 0,
          thumbs_up: 0,
          input_tokens: 0,
          output_tokens: 0,
          cache_read: 0,
          cache_write: 0,
          cache_uncached: 0,
          with_tokens: 0,
          missing_tokens: 0
        }
        cur.asks++
        if (a.outcome === 'answered') cur.answered++
        if (a.outcome === 'error') cur.errors++
        if (a.rating === 'up' || a.rating === 'down') {
          cur.rated++
          if (a.rating === 'up') cur.thumbs_up++
        }
        const hasTok =
          a.input_tokens != null ||
          a.output_tokens != null ||
          a.cache_read != null ||
          a.cache_write != null ||
          a.cache_uncached != null
        if (hasTok) cur.with_tokens++
        else cur.missing_tokens++
        cur.input_tokens += a.input_tokens ?? 0
        cur.output_tokens += a.output_tokens ?? 0
        cur.cache_read += a.cache_read ?? 0
        cur.cache_write += a.cache_write ?? 0
        cur.cache_uncached += a.cache_uncached ?? 0
        map.set(key, cur)
      }
      return [...map.values()]
    },
    async sumSeatManagedTokensSince(deviceId, since) {
      let sum = 0
      for (const a of asks.values()) {
        if (a.device_id !== deviceId || a.ts < since) continue
        if (a.path_tag !== 'portal-cf' && a.path_tag !== 'portal-direct') continue
        sum += (a.input_tokens ?? 0) + (a.output_tokens ?? 0)
      }
      return sum
    },
    async getAsk(id) {
      return asks.get(id) ?? null
    },
    async listSeats() {
      return [...seats.values()]
    },
    async insertPulse(row) {
      if (pulses.some((p) => p.id === row.id)) return false
      pulses.push(row)
      const cut = row.ts - PULSE_TTL_MS
      for (let i = pulses.length - 1; i >= 0; i--) {
        if (pulses[i].ts < cut) pulses.splice(i, 1)
      }
      return true
    },
    async recordPulseSession(row, seatMeta) {
      if (!(await this.insertPulse(row))) return false
      await this.touchSession(row.device_id, row.ts, row.kind, row, seatMeta)
      return true
    },
    async listPulses(since) {
      return pulses.filter((p) => p.ts >= since)
    },
    async listProposals(limit) {
      const rows = [...proposals.values()].sort((a, b) => b.created_at - a.created_at)
      return limit != null ? rows.slice(0, limit) : rows
    },
    async getProposal(id) {
      return proposals.get(id) ?? null
    },
    async putProposal(row) {
      proposals.set(row.id, row)
    },
    async listPacks() {
      return [...packs.values()].map(({ body: _body, ...meta }) => meta)
    },
    async latestPacks() {
      const by = new Map<string, PackRow>()
      for (const p of packs.values()) {
        const cur = by.get(p.skill_id)
        if (!cur || p.pushed_at > cur.pushed_at) by.set(p.skill_id, p)
      }
      return [...by.values()].map(({ body: _body, ...meta }) => meta)
    },
    async putPack(row) {
      packs.set(row.id, row)
    },
    async upsertCrm(row) {
      crm.set(row.id, row)
    },
    async getCrm(id) {
      return crm.get(id) ?? null
    },
    async listCrm(limit) {
      return [...crm.values()].sort((a, b) => b.ts - a.ts).slice(0, limit)
    },
    async listCrmRetries(deviceId) {
      return [...crm.values()].filter(
        (r) =>
          r.device_id === deviceId &&
          r.retry_requested === 1 &&
          (r.status === 'pending' || r.status === 'failed' || r.status === 'expired')
      )
    },
    async audit(_id, ts, actor, action, askId, detail, meta) {
      audits.push({
        ts,
        actor,
        action,
        ask_id: askId,
        detail,
        request_id: meta?.requestId ?? null,
        route: meta?.route ?? null
      })
    },
    async listAudit(limit, opts) {
      let rows = audits.slice().reverse()
      if (opts?.since != null) rows = rows.filter((a) => a.ts >= opts.since!)
      if (opts?.actor) rows = rows.filter((a) => a.actor === opts.actor)
      if (opts?.action) rows = rows.filter((a) => a.action === opts.action)
      return rows.slice(0, limit)
    },
    async insertEvent(row) {
      events.set(row.id, row)
    },
    listEvents: listEventsOverload,
    async countEventsByKind(since, until) {
      const out: Record<string, number> = {}
      for (const e of events.values()) {
        if (e.ts < since || e.ts > until) continue
        out[e.kind] = (out[e.kind] ?? 0) + 1
      }
      return out
    },
    async listVaultMeta() {
      return [...vault.values()].sort((a, b) => b.created_at - a.created_at).map(toVaultMeta)
    },
    async listVaultRows() {
      return [...vault.values()].sort((a, b) => b.created_at - a.created_at)
    },
    async getVaultKey(id) {
      return vault.get(id) ?? null
    },
    async putVaultKey(row) {
      vault.set(row.id, row)
    },
    async putVaultKeys(rows, audit, event) {
      if (rows.length === 0) return
      for (const row of rows) {
        vault.set(row.id, row)
        for (const other of vault.values()) {
          if (other.provider !== row.provider || other.id === row.id || other.status !== 'active') continue
          vault.set(other.id, { ...other, status: 'superseded', cipher: '', iv: '', rotated_at: row.created_at })
        }
      }
      audits.push({
        ts: audit.ts,
        actor: audit.actor,
        action: 'vault-write',
        ask_id: null,
        detail: audit.detail,
        request_id: null,
        route: null
      })
      events.set(event.id, event)
    },
    async clearVaultSecret(id) {
      const row = vault.get(id)
      if (row) vault.set(id, { ...row, cipher: '', iv: '' })
    },
    async putIssuedLicense(row) {
      issued.set(row.jti, row)
    },
    async getIssuedLicense(jti) {
      return issued.get(jti) ?? null
    },
    async listIssuedLicenses(limit) {
      const rows = [...issued.values()].sort((a, b) => b.created_at - a.created_at)
      return limit != null ? rows.slice(0, limit) : rows
    },
    async updateIssuedLicense(jti, patch) {
      const row = issued.get(jti)
      if (!row) return false
      issued.set(jti, { ...row, ...patch })
      return true
    },
    async bindIssuedLicense(jti, keyHash, deviceId, now) {
      const row = issued.get(jti)
      if (!row || row.key_hash !== keyHash || row.revoked || row.exp * 1000 <= now) return false
      if (row.activated_device && row.activated_device !== deviceId) return false
      if ((seats.get(deviceId)?.approval || '').trim().toLowerCase() === 'revoked') return false
      issued.set(jti, { ...row, activated_device: deviceId, activated_at: row.activated_at ?? now })
      return true
    },
    async revokeIssuedLicense(jti, now) {
      const row = issued.get(jti)
      if (!row) return false
      issued.set(jti, { ...row, revoked: 1, activated_at: row.activated_at ?? now })
      return true
    },
    async deleteIssuedLicense(jti) {
      if (!issued.has(jti)) return false
      issued.delete(jti)
      for (const [id, seat] of seats) {
        if (seat.license_jti === jti) seats.set(id, { ...seat, license_jti: null })
      }
      return true
    },
    async touchSession(deviceId, ts, kind, geo, seatMeta) {
      const existing = openSessionFor(deviceId)
      const { session, closed } = applyPulse(
        existing,
        { deviceId, ts, kind, country: geo.country, city: geo.city, os: seatMeta.os, appVersion: seatMeta.app_version },
        nextId
      )
      if (closed) sessions.set(closed.id, closed)
      sessions.set(session.id, session)
      return session
    },
    async listSessions(opts) {
      let rows = [...sessions.values()]
      if (opts.since != null) rows = rows.filter((s) => s.started_at >= opts.since!)
      if (opts.until != null) rows = rows.filter((s) => s.started_at <= opts.until!)
      if (opts.deviceId) rows = rows.filter((s) => s.device_id === opts.deviceId)
      rows = rows.sort((a, b) => b.started_at - a.started_at || b.id.localeCompare(a.id))
      const cursor = decodeCursor(opts.cursor)
      if (cursor)
        rows = rows.filter((s) => s.started_at < cursor.ts || (s.started_at === cursor.ts && s.id < cursor.id))
      const limit = opts.limit > 0 ? opts.limit : 50
      const page = rows.slice(0, limit)
      const last = page.at(-1)
      const nextCursor = page.length === limit && last ? encodeCursor(last.started_at, last.id) : null
      return { rows: page, nextCursor }
    },
    async getSession(id) {
      const session = sessions.get(id)
      if (!session) return null
      const end = session.ended_at ?? session.last_pulse_at
      const rows = pulses.filter((p) => p.device_id === session.device_id && p.ts >= session.started_at && p.ts <= end)
      return { session, pulses: rows }
    },
    async closeStaleSessions(now) {
      let n = 0
      for (const s of sessions.values()) {
        if (isSessionStale(s, now, SESSION_GAP_MS)) {
          sessions.set(s.id, { ...s, ended_at: s.last_pulse_at })
          n++
        }
      }
      return n
    },
    async listGroups() {
      return [...groups.values()].sort((a, b) => b.created_at - a.created_at)
    },
    async getGroup(id) {
      return groups.get(id) ?? null
    },
    async putGroup(row) {
      groups.set(row.id, row)
    },
    async deleteGroup(id) {
      groups.delete(id)
      for (const key of [...groupMembers.keys()]) {
        if (groupMembers.get(key)?.group_id === id) groupMembers.delete(key)
      }
    },
    async listGroupMembers(groupId) {
      return [...groupMembers.values()].filter((m) => m.group_id === groupId).sort((a, b) => a.added_at - b.added_at)
    },
    async listAllGroupMembers() {
      return [...groupMembers.values()].sort((a, b) => a.added_at - b.added_at)
    },
    async putGroupMember(row) {
      groupMembers.set(`${row.group_id}\0${row.member}`, row)
    },
    async deleteGroupMember(groupId, member) {
      groupMembers.delete(`${groupId}\0${member}`)
    },
    async listTiers() {
      return [...tiers.values()].sort((a, b) => a.id.localeCompare(b.id))
    },
    async putTier(row) {
      tiers.set(row.id, row)
    },
    async listIntegrationsMeta() {
      return [...integrations.values()].sort((a, b) => b.created_at - a.created_at).map(toIntegrationMeta)
    },
    async listIntegrationRows() {
      return [...integrations.values()].sort((a, b) => b.created_at - a.created_at)
    },
    async getIntegration(id) {
      return integrations.get(id) ?? null
    },
    async putIntegration(row) {
      integrations.set(row.id, row)
    },
    async insertIntegrationGrant(row) {
      integrationGrants.push(row)
    },
    async listIntegrationGrants(integrationId, limit) {
      return integrationGrants
        .filter((g) => g.integration_id === integrationId)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, limit)
    },
    async bumpIntegrationUse(id, now) {
      const row = integrations.get(id)
      if (row) integrations.set(id, { ...row, uses: row.uses + 1, last_used_at: now })
    },
    async putEnrollToken(row) {
      enrollTokens.set(row.kid, { ...row })
    },
    async getEnrollToken(kid) {
      const row = enrollTokens.get(kid)
      return row ? { ...row } : null
    },
    async listEnrollTokens() {
      return [...enrollTokens.values()].sort((a, b) => b.created_at - a.created_at).map((r) => ({ ...r }))
    },
    async revokeEnrollToken(kid, by, reason, now) {
      const row = enrollTokens.get(kid)
      if (!row || row.revoked_at !== null) return false
      enrollTokens.set(kid, { ...row, revoked_at: now, revoked_by: by, revoke_reason: reason })
      return true
    },
    async claimEnrollTokenSlot(kid, now, dayStart, newDevice) {
      const row = enrollTokens.get(kid)
      if (!row) return 'missing'
      if (row.revoked_at !== null) return 'revoked'
      if (row.expires_at <= now) return 'expired'
      const today = enrollments.filter((e) => e.token_kid === kid && e.created_at >= dayStart).length
      if (today >= row.daily_cap) return 'cap-daily'
      if (newDevice) {
        if (row.enrolled_count >= row.max_devices) return 'cap-devices'
        enrollTokens.set(kid, { ...row, enrolled_count: row.enrolled_count + 1 })
      }
      return 'ok'
    },
    async putEnrollment(row) {
      enrollments.push({ ...row })
    },
    async listEnrollments(opts) {
      // Newest first; rows written in the same millisecond list the later insert first.
      return filterEnrollments(enrollments, opts)
        .reverse()
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, opts.limit ?? Number.MAX_SAFE_INTEGER)
        .map((r) => ({ ...r }))
    },
    async countEnrollments(opts) {
      return filterEnrollments(enrollments, opts).length
    },
    async listActiveSsoDevices(oidHash, nowMs) {
      const devices = new Set<string>()
      for (const e of enrollments) {
        if (e.sso_oid_hash !== oidHash) continue
        const lic = issued.get(e.license_jti)
        if (lic && !lic.revoked && lic.exp * 1000 > nowMs) devices.add(e.device_id)
      }
      return [...devices]
    },
    async revokeLicensesEnrolledByToken(kid, now) {
      let n = 0
      for (const e of enrollments) {
        if (e.token_kid !== kid) continue
        const lic = issued.get(e.license_jti)
        if (!lic || lic.revoked) continue
        issued.set(lic.jti, { ...lic, revoked: 1, activated_at: lic.activated_at ?? now })
        n++
      }
      return n
    },
    async setSeatEnrollment(deviceId, method, verifiedEmail) {
      const prev = seats.get(deviceId)
      if (prev) seats.set(deviceId, { ...prev, enroll_method: method, sso_verified_email: verifiedEmail })
    },
    async getSetting(key) {
      return settingsKv.get(key) ?? null
    },
    async putSetting(key, valueJson) {
      settingsKv.set(key, valueJson)
    },
    async pruneEnrollments(before, nowMs, cap) {
      let n = 0
      for (let i = 0; i < enrollments.length && n < cap; ) {
        const e = enrollments[i]
        const lic = issued.get(e.license_jti)
        if (e.created_at < before && (!lic || lic.exp * 1000 < nowMs)) {
          enrollments.splice(i, 1)
          n++
        } else {
          i++
        }
      }
      return n
    },
    async pruneTable(table, before, cap) {
      let n = 0
      if (table === 'events') {
        for (const [id, e] of [...events.entries()]) {
          if (n >= cap) break
          if (e.ts < before) {
            events.delete(id)
            n++
          }
        }
      } else if (table === 'audit') {
        for (let i = 0; i < audits.length && n < cap; ) {
          if (audits[i].ts < before) {
            audits.splice(i, 1)
            n++
          } else {
            i++
          }
        }
      } else if (table === 'asks') {
        for (const [id, a] of [...asks.entries()]) {
          if (n >= cap) break
          if (a.ts < before) {
            asks.delete(id)
            n++
          }
        }
      } else if (table === 'crm_sends') {
        for (const [id, r] of [...crm.entries()]) {
          if (n >= cap) break
          if (r.ts < before) {
            crm.delete(id)
            n++
          }
        }
      } else if (table === 'rate_limits') {
        for (const [id, r] of [...rates.entries()]) {
          if (n >= cap) break
          if (r.window_start < before) {
            rates.delete(id)
            n++
          }
        }
      }
      return n
    }
  }
}

export function toVaultMeta(row: VaultKeyRow): VaultKeyMeta {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    last4: row.last4,
    status: row.status,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
    revokedAt: row.revoked_at
  }
}
