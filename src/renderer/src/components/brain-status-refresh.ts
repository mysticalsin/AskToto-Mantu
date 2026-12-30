import type { BrainStatus } from '@shared/brain'
import { INTELLIGENCE_STATUS_UNAVAILABLE } from '@shared/intelligence-pass'

export function brainStatusIsWorking(
  status: Pick<BrainStatus, 'backfill' | 'live' | 'intelligenceIndex'> | null
): boolean {
  return !!(
    status?.backfill?.running ||
    status?.backfill?.preparing ||
    status?.live?.running ||
    status?.intelligenceIndex?.running
  )
}

/** Main projects these fields to safe UI copy; an old terminal error is irrelevant during a retry. */
export function brainStatusError(status: Pick<BrainStatus, 'error' | 'intelligenceIndex'> | null): string | null {
  return status?.error || (!status?.intelligenceIndex?.running && status?.intelligenceIndex?.lastError) || null
}

/**
 * What the page says when something went wrong. A read of everything that failed knows only that it failed; when the
 * status answers with the reason, the reason shows, because the page offers what can be done about it.
 */
export function brainPageError(
  error: string | null,
  statusError: string | null,
  status: Pick<BrainStatus, 'error' | 'intelligenceIndex'> | null
): string | null {
  const said = error === INTELLIGENCE_STATUS_UNAVAILABLE ? null : error
  return said || statusError || brainStatusError(status) || error
}

/** The reason most failing meetings share: this computer cannot read their files, or the AI refused them. */
export function sharedFailure(status: Pick<BrainStatus, 'topError' | 'topErrorUnread'> | null): string | null {
  if (!status?.topError) return null
  return status.topErrorUnread
    ? `Some saved meetings cannot be read on this computer: ${status.topError}`
    : `Your AI provider is failing: ${status.topError}. Check Settings → AI`
}

/** Compact status remains cheap enough to poll while idle; full reads stay reserved for a transition. */
export function brainStatusPollInterval(working: boolean): number {
  return working ? 1_000 : 2_000
}

export function shouldRefreshAfterBrainStatusTransition(wasWorking: boolean, isWorking: boolean): boolean {
  return wasWorking && !isWorking
}

/** A revision catches same-count changes such as a correction, a source-file edit, or a repaired merge. */
export function shouldRefreshAfterBrainStatus({
  previousRevision,
  revision,
  wasWorking,
  isWorking
}: {
  previousRevision: number | undefined
  revision: number | undefined
  wasWorking: boolean
  isWorking: boolean
}): boolean {
  const revisionChanged = typeof revision === 'number' && previousRevision !== revision
  return revisionChanged || shouldRefreshAfterBrainStatusTransition(wasWorking, isWorking)
}

/** How long after a failed read the page asks again, while the status goes on answering. */
export const READ_AGAIN_AFTER_FAILURE_MS = 10_000

/**
 * When the page reads everything again. Its first read brings the revision it shows, so only a status that says something
 * else needs another one; a status that comes while that first read is under way decides nothing yet. A read that failed
 * is asked for again until one succeeds: on a slow disk nothing else would take the error off the page.
 */
export function createReadAgainRule(): {
  shown(revision: number | undefined): void
  failed(): void
  wanted(now: { firstRead: boolean; revision: number | undefined; isWorking: boolean }): boolean
} {
  let previousRevision: number | undefined
  let wasWorking = false
  let failedAt: number | undefined
  return {
    shown: (revision) => {
      previousRevision ??= revision
      failedAt = undefined
    },
    failed: () => {
      failedAt = Date.now()
    },
    wanted: ({ firstRead, revision, isWorking }) => {
      if (firstRead) {
        wasWorking ||= isWorking
        return false
      }
      const again =
        shouldRefreshAfterBrainStatus({ previousRevision, revision, wasWorking, isWorking }) ||
        (failedAt !== undefined && Date.now() - failedAt >= READ_AGAIN_AFTER_FAILURE_MS)
      if (typeof revision === 'number') previousRevision = revision
      wasWorking = isWorking
      if (again) failedAt = undefined
      return again
    }
  }
}

/** Status reads resolve out of order; a read that began before an applied newer one must be dropped. */
export type StatusSequencer = { begin(): number; accept(token: number): boolean; isLatest(token: number): boolean }

export function createStatusSequencer(): StatusSequencer {
  let issued = 0
  let applied = 0
  return {
    begin: () => ++issued,
    accept: (token) => {
      if (token <= applied) return false
      applied = token
      return true
    },
    isLatest: (token) => token === issued
  }
}

export type StatusSetters = {
  setStatus(status: BrainStatus | null): void
  setStatusError(message: string | null): void
  setError?(message: string | null): void
}

/** Applies one status read. `statusError` is what the banner shows when the read is the newest one. */
export function applyStatusRead(
  seq: StatusSequencer,
  token: number,
  status: BrainStatus | null,
  statusError: string | null,
  set: StatusSetters
): boolean {
  if (!seq.accept(token)) return false
  set.setStatus(status)
  set.setError?.(status?.error ?? null)
  set.setStatusError(statusError)
  return true
}

/**
 * A full snapshot always writes its data. Its status takes its turn in the sequencer like any status read:
 * when a newer read already applied, the stale status is skipped and only the read error is cleared (the
 * newer status still drives the banner). Returns whether the status was applied.
 */
export function applyBrainSnapshot(
  seq: StatusSequencer,
  token: number,
  status: BrainStatus | null,
  set: StatusSetters,
  write: () => void
): boolean {
  const fresh = applyStatusRead(seq, token, status, null, set)
  if (!fresh) set.setError?.(null)
  write()
  return fresh
}

/** A failed read still fences older reads (accept seals through its token) but only reports if it is the newest. */
export function failStatusRead(seq: StatusSequencer, token: number, show: () => void): void {
  if (seq.accept(token) && seq.isLatest(token)) show()
}

/** The read-side handlers the dashboard hands to createBrainRefresh for its full read. */
export function createBrainSnapshotRead<S extends { st: BrainStatus | null }>(
  seq: StatusSequencer,
  readSnapshot: () => Promise<S>,
  set: Required<StatusSetters>,
  write: (snapshot: S) => void
): {
  read(): Promise<{ snapshot: S; token: number }>
  apply(read: { snapshot: S; token: number }): boolean
  fail(message: string): void
} {
  return {
    read: async () => {
      const token = seq.begin()
      const snapshot = await readSnapshot().catch((e) => {
        seq.accept(token)
        throw e
      })
      return { snapshot, token }
    },
    apply: ({ snapshot, token }) => applyBrainSnapshot(seq, token, snapshot.st, set, () => write(snapshot)),
    fail: (message) => set.setError(message)
  }
}
