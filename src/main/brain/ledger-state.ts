/**
 * What an ingest ledger row means. Pure: no disk, no queue.
 *
 * A meeting is `ok` only when a model read it (or it was deliberately skipped). Until then the row holds its state and
 * nothing else about the meeting is stored: no keyword guess reaches an entity, the wiki, Ask or the dashboard.
 */
import type { BrainIndex } from '@shared/brain'
import { redactPathsInError } from './ingest-error-redact'

export type LedgerRecord = BrainIndex['ingested'][string]

/** The row of a meeting waiting for a model to read it. Not a failure (see isPendingIngestRecord). */
export const waitingRecord = (sourceVersion?: string): LedgerRecord => ({
  at: Date.now(),
  ok: false,
  ...(sourceVersion ? { sourceVersion } : {}),
  attempts: 0
})

const NO_AI_OR_NETWORK =
  /no configured ai|no .*provider|api key|sign(ed)?[ -]?in|unauthorized|authentication|\b40[13]\b|network|fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|offline|timed? ?out/i

/** Rows that failed only because no AI could be reached go back to waiting. Returns how many. */
export function reviveForAi(ledger: BrainIndex['ingested']): number {
  let revived = 0
  for (const [key, record] of Object.entries(ledger)) {
    if (record.ok || !record.error || !NO_AI_OR_NETWORK.test(record.error)) continue
    ledger[key] = waitingRecord(record.sourceVersion)
    revived += 1
  }
  return revived
}

let providerWasReady: boolean | null = null
/** True when a usable provider appears after it was missing. */
export function providerBecameReady(ready: boolean): boolean {
  const became = ready && providerWasReady === false
  providerWasReady = ready
  return became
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
): { failed: number; exhausted: number; topError?: string; topErrorUnread?: boolean } {
  let failed = 0
  let exhausted = 0
  const byError = new Map<string, number>()
  const unread = new Set<string>()
  for (const record of Object.values(idx.ingested)) {
    if (record.ok || isPendingIngestRecord(record)) continue
    if (record.exhausted) exhausted++
    else failed++
    if (record.error) byError.set(record.error, (byError.get(record.error) ?? 0) + 1)
    if (record.error && record.unreadable) unread.add(record.error)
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
    ...(topError && topCount >= minTopErrorCount
      ? { topError: redactPathsInError(topError), ...(unread.has(topError) ? { topErrorUnread: true } : {}) }
      : {})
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
