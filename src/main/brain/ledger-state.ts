/**
 * What an ingest ledger row means. Pure: no disk, no queue.
 *
 * A meeting is `ok` only when a model read it (or it was deliberately skipped). When the model failed or none was
 * configured, the keyword fallback may still fill a draft. That row stays `ok: false`, so it is retried like any
 * failure, and keeps the source receipt: a failed row WITH a receipt is one whose stored facts are unconfirmed.
 */
import type { BrainIndex, MeetingExtraction } from '@shared/brain'
import { redactPathsInError } from './ingest-error-redact'

export type LedgerRecord = BrainIndex['ingested'][string]

export const DRAFT_ERROR = 'Not read by an AI model yet: only a keyword draft exists.'

export const isDraftRecord = (r: LedgerRecord | undefined): boolean => !!r && !r.ok && !!r.sourceDigest

/** The fields a later failure or a queued retry must carry over, so the draft stays marked. */
export function draftReceipt(r: LedgerRecord | undefined): Pick<LedgerRecord, 'sourceDigest' | 'sourceRootId'> {
  return isDraftRecord(r) ? { sourceDigest: r!.sourceDigest, sourceRootId: r!.sourceRootId } : {}
}

/** The row for a meeting that now holds a keyword draft. Retry pacing from earlier failures is kept. */
export function draftRecord(
  previous: LedgerRecord | undefined,
  source: { sourceVersion?: string; sourceDigest: string; sourceRootId: string }
): LedgerRecord {
  return {
    at: Date.now(),
    ok: false,
    error: previous?.error ?? DRAFT_ERROR,
    ...source,
    attempts: previous?.attempts ?? 0,
    ...(previous?.retryAfter ? { retryAfter: previous.retryAfter } : {}),
    ...(previous?.exhausted ? { exhausted: true } : {})
  }
}

const drafts = new WeakSet<MeetingExtraction>()
/** Tags an extraction as the keyword fallback's, so storing it never marks the meeting as read. */
export function asKeywordDraft(x: MeetingExtraction): MeetingExtraction {
  drafts.add(x)
  return x
}
export const isKeywordDraft = (x: MeetingExtraction): boolean => drafts.has(x)

/** At most this many drafts are re-read per unattended pass, so an old store does not call the model in a burst. */
export const DRAFTS_PER_AUTOMATIC_PASS = 20

let providerWasReady: boolean | null = null
/** True once when a usable provider appears after there was none. */
export function providerBecameReady(ready: boolean): boolean {
  const became = ready && providerWasReady === false
  providerWasReady = ready
  return became
}

/** Meetings whose facts must not be presented as settled: confidential ones and unconfirmed drafts. */
export function withUnconfirmed(confidential: ReadonlySet<string>, ledger: BrainIndex['ingested']): Set<string> {
  const out = new Set(confidential)
  for (const [key, record] of Object.entries(ledger)) if (isDraftRecord(record)) out.add(key)
  return out
}

/**
 * MQA-049: is this ok:false record a meeting that hasn't been TRIED yet, rather than one that failed?
 *
 * enqueueIngest deliberately writes a durable ok:false record before extraction starts, so a quit right
 * after Save replays the meeting instead of losing it in RAM. That record is pending, not failed, and it
 * is uniquely shaped: no error, not exhausted, zero attempts, finishJob's failure record always carries
 * an error string and bumps attempts to at least 1. Counting it as a failure put a red "needs attention"
 * banner and a "Failed to index: Unknown error" attention item in front of a meeting that was indexing
 * normally and succeeded seconds later, on the app's single most common workflow.
 *
 * Exported because every failure surface has to agree on the same discriminator: index.ts's brain:status
 * derives `failedFiles` straight from idx.ingested for RecallView's per-meeting dot, and a dot that says
 * "failed" while the banner says "indexing" is the same lie in a different place.
 */
export function isPendingIngestRecord(record: BrainIndex['ingested'][string]): boolean {
  return !record.ok && !record.error && !record.exhausted && (record.attempts ?? 0) === 0
}

/**
 * Durable failure counts computed fresh from idx.ingested, unlike brainBackfillProgress's `failed`
 * above (an EPHEMERAL per-run counter that resets to 0 the moment a new backfill starts), a record with
 * ok:false stays that way until it either succeeds or is deleted, so this never under-reports a failure
 * just because no batch happens to be running right now. No separate storage: every ok:false record that
 * is not still PENDING (isPendingIngestRecord above) IS a currently live, unresolved failure (a fixed
 * source overwrites its record with ok:true), so there is nothing stale to filter by a time window.
 * `failed` and `exhausted` are DISJOINT (a record is one or the other, never both), `failed + exhausted`
 * is the total count of currently-failing sources. `topError` names the most common error string across
 * BOTH, but only once it is shared by at least `minTopErrorCount` records, a one-off error naming itself
 * as "the" provider problem would be misleading noise, not signal.
 */
export function ingestFailureCounts(
  idx: BrainIndex,
  minTopErrorCount = 3
): { failed: number; exhausted: number; topError?: string } {
  let failed = 0
  let exhausted = 0
  const byError = new Map<string, number>()
  for (const record of Object.values(idx.ingested)) {
    if (record.ok || isPendingIngestRecord(record)) continue
    if (record.exhausted) exhausted++
    else failed++
    // A draft-only row is waiting for a model, not a provider fault to name in the failure banner.
    if (record.error && record.error !== DRAFT_ERROR) byError.set(record.error, (byError.get(record.error) ?? 0) + 1)
  }
  let topError: string | undefined
  let topCount = 0
  for (const [error, count] of byError) {
    if (count > topCount) {
      topError = error
      topCount = count
    }
  }
  // MQA-108: topError flows straight into the dashboard's failure banner. record.error can be a raw fs
  // message quoting a full absolute path (Windows username included), the exact leak redactPathsInError
  // (below) exists to prevent for the per-file detail list, silently skipped here. Redact before it ships.
  return {
    failed,
    exhausted,
    ...(topError && topCount >= minTopErrorCount ? { topError: redactPathsInError(topError) } : {})
  }
}

/** Per-file failure detail for up to `limit` currently-failing sources, the file-and-reason counterpart
 *  to ingestFailureCounts' aggregate numbers above. Most-recently-failed first (record.at descending) so
 *  the newest, most actionable failures surface when the ledger holds more than `limit`. Deliberately
 *  bounded: brainStatus is polled every few seconds and must never ship the whole ledger over IPC.
 *  Skips still-pending records for the same reason the counts do (MQA-049), this list is what the
 *  attention rail renders as "Failed to index: <reason>", and a pending record has no reason to give. */
export function ingestFailureDetails(
  idx: BrainIndex,
  limit = 20
): { file: string; error: string; exhausted: boolean }[] {
  return Object.entries(idx.ingested)
    .filter(([, record]) => !record.ok && !isPendingIngestRecord(record))
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, limit)
    .map(([file, record]) => ({
      file,
      error: redactPathsInError(record.error ?? 'Unknown error'),
      exhausted: !!record.exhausted
    }))
}
