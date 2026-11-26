/**
 * Fleet brain policy storage + signing (enterprise plan S4). One row, `id = 'fleet'`: the owner decides what the
 * second brain may keep (see src/shared/brain-policy.ts for the document and for what is deliberately NOT a setting),
 * and every Métis app fetches and verifies the document before applying it. Mirrors model-policy.ts: `version` is the
 * row's own `updated_at`, signing reuses the device-authentication secret the request just proved it holds, and a
 * corrupt row reads as "not managed" rather than a 500.
 *
 * Only the content-free retention-filter counts the desktop reports (events of kind `brain_filter`) are aggregated
 * here: category totals and skipped-meeting reasons, never a transcript, a quote or a name.
 */
import type { D1DatabaseLike } from './d1'
import type { OperatorStore } from './store'
import {
  BrainPolicyDocumentSchema,
  canonicalBrainPolicyPayload,
  canonicalUnmanagedBrainPolicyPayload,
  parseBrainPolicyBody,
  signBrainPolicyPayload,
  verifyBrainPolicyPayload,
  type BrainPolicyDocument
} from '../../src/shared/brain-policy'
import {
  BRAIN_FILTER_COUNT_KEYS,
  BRAIN_SKIP_REASONS,
  parseFilterEventDetail,
  type BrainFilterCountKey,
  type BrainSkipReason
} from '../../src/shared/brain-filter-event'

/** Appended verbatim to `schema-alter.sql` (the documented "wholly new table" exception, as for model_policy). */
export const BRAIN_POLICY_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS brain_policy (
  id TEXT PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS brain_policy_history (
  version INTEGER PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_by TEXT NOT NULL
);`
]

const FLEET_POLICY_ID = 'fleet'

interface BrainPolicyRow {
  policy_json: string
  updated_at: number
  updated_by: string
}

/** The current policy, or `null` when none was ever set ("not managed": the plan defaults apply on every seat). */
export async function readBrainPolicy(db: D1DatabaseLike | undefined): Promise<BrainPolicyDocument | null> {
  if (!db) return null
  let row: BrainPolicyRow | null
  try {
    row = await db
      .prepare('SELECT policy_json, updated_at, updated_by FROM brain_policy WHERE id = ?')
      .bind(FLEET_POLICY_ID)
      .first<BrainPolicyRow>()
  } catch {
    return null
  }
  if (!row) return null
  try {
    const parsed = BrainPolicyDocumentSchema.safeParse(JSON.parse(row.policy_json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export type BrainPolicyWriteResult = { ok: true; policy: BrainPolicyDocument } | { ok: false; error: string }

/** Validate and write a whole new document. A loosening value (retention above the cap, a confidential override) is
 *  refused with the field name, never silently clamped, so what the admin sees saved is exactly what devices get. */
export async function writeBrainPolicy(
  db: D1DatabaseLike | undefined,
  body: unknown,
  actor: string,
  now: number
): Promise<BrainPolicyWriteResult> {
  if (!db) return { ok: false, error: 'db unbound' }
  const parsed = parseBrainPolicyBody(body)
  if (!parsed.ok) return parsed
  // A same-millisecond save must still move the version forward, or a device that holds the older one would not update.
  const previous = await readBrainPolicy(db)
  const version = previous && previous.version >= now ? previous.version + 1 : now
  const policy: BrainPolicyDocument = { ...parsed.body, version, updatedAt: now, updatedBy: actor }
  await db
    .prepare(
      `INSERT INTO brain_policy (id, policy_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET policy_json = excluded.policy_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    )
    .bind(FLEET_POLICY_ID, JSON.stringify(policy), version, actor)
    .run()
  await db
    .prepare('INSERT OR IGNORE INTO brain_policy_history (version, policy_json, updated_by) VALUES (?, ?, ?)')
    .bind(version, JSON.stringify(policy), actor)
    .run()
  return { ok: true, policy }
}

export const signBrainPolicy = (secret: string, policy: BrainPolicyDocument): Promise<string> =>
  signBrainPolicyPayload(secret, canonicalBrainPolicyPayload(policy))

export const signUnmanagedBrainPolicy = (secret: string, issuedAt: number): Promise<string> =>
  signBrainPolicyPayload(secret, canonicalUnmanagedBrainPolicyPayload(issuedAt))

export const verifyBrainPolicySignature = (
  secret: string,
  policy: BrainPolicyDocument,
  signature: string
): Promise<boolean> => verifyBrainPolicyPayload(secret, canonicalBrainPolicyPayload(policy), signature)

export interface BrainFilterReport {
  windowDays: number
  /** Meetings that went through the filter, and meetings that were skipped before extraction. */
  filtered: number
  skipped: number
  /** Items removed per category, summed over every filtered meeting. */
  categories: Record<BrainFilterCountKey, number>
  /** Skipped meetings by reason. */
  skippedByReason: Record<BrainSkipReason, number>
}

/** Aggregate the content-free retention-filter events of the last `windowDays` days (bounded to 50 pages of 500). */
export async function readBrainFilterReport(
  store: Pick<OperatorStore, 'listEvents'>,
  now: number,
  windowDays = 30
): Promise<BrainFilterReport> {
  const report: BrainFilterReport = {
    windowDays,
    filtered: 0,
    skipped: 0,
    categories: Object.fromEntries(BRAIN_FILTER_COUNT_KEYS.map((k) => [k, 0])) as BrainFilterReport['categories'],
    skippedByReason: Object.fromEntries(BRAIN_SKIP_REASONS.map((k) => [k, 0])) as BrainFilterReport['skippedByReason']
  }
  let cursor: string | undefined
  for (let page = 0; page < 50; page += 1) {
    const result = await store.listEvents(500, {
      kinds: ['brain_filter'],
      since: now - windowDays * 86_400_000,
      until: now,
      ...(cursor ? { cursor } : {})
    })
    for (const row of result.rows) {
      const e = parseFilterEventDetail(row.detail)
      if (!e) continue
      if (e.kind === 'skipped') {
        report.skipped += 1
        report.skippedByReason[e.reason] += 1
      } else {
        report.filtered += 1
        for (const k of BRAIN_FILTER_COUNT_KEYS) report.categories[k] += e.counts[k]
      }
    }
    if (!result.nextCursor) break
    cursor = result.nextCursor
  }
  return report
}
