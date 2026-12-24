/**
 * Brain retention sweep (enterprise plan S4, D4c / D6). One pass, safe to repeat, bounded per run:
 *
 *   1. recruiting items past their `retain_until` (also shortened if the policy now allows fewer months);
 *   2. any brain-derived meeting older than `brainRetentionMonths`;
 *      both go through S1's per-meeting retraction (reason 'policy'), then the stored extraction is dropped and the
 *      ledger row becomes a `retention_expired` skip so a later index never re-extracts it;
 *   3. meetings skipped as `employment_excluded` / `brain_disabled` that the CURRENT policy now admits go back
 *      through the normal ingest queue (the policy moved back to 'recruiting', or the brain was switched on again).
 *      Throttled per run; the ledger row is the cursor, so a restart simply continues. A `retention_expired` skip is
 *      final: a retention limit is never lengthened, so an expired meeting is never brought back.
 *
 * The audit receipt is counts only: no meeting key, no name, no content. The sweep deletes nothing while the brain
 * policy cannot be verified (the caller passes `verified: false`) except what the plan defaults alone already expire.
 */
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { auditLog, mainLog } from '../logger'
import { resolveMeetingsFolder } from '../transcripts'
import type { CallTypeIngestPort } from './call-type-wiring'
import { meetingKeyOf, TEAM_KEY_PREFIX } from './confidential-sources'
import { readBrainRetentionPolicy } from './retention-stage'
import { retractMeeting } from './retract-meeting'
import { listMeetingExtractions, readIndexAsync, readMeetingExtraction, removeMeetingExtraction } from './store'

/** At most this many meetings are retracted / re-ingested in one run; the rest wait for the next tick. */
export const SWEEP_BATCH = 25

export interface SweepReceipt {
  recruitingExpired: number
  brainExpired: number
  reevaluated: number
  incomplete: number
  /** More work is waiting than one run is allowed to do. */
  more: boolean
}

const dayKey = (d: Date): string => d.toISOString().slice(0, 10)

/** `date` plus `months`, as an ISO day. An unparseable date never expires (nothing is deleted on a guess). */
export function addMonthsIso(date: string, months: number): string | null {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return null
  d.setUTCMonth(d.getUTCMonth() + months)
  return dayKey(d)
}

export function isExpired(
  x: { date?: string; retain_until?: string; call_type?: { category?: string } },
  policy: {
    recruitingRetentionMonths: number
    brainRetentionMonths: number
  },
  today: string
): 'recruiting' | 'brain' | null {
  const recruiting = x.call_type?.category === 'recruiting'
  if (recruiting) {
    const fromPolicy = x.date ? addMonthsIso(x.date, policy.recruitingRetentionMonths) : null
    const limit = [x.retain_until, fromPolicy]
      .filter((v): v is string => !!v && /^\d{4}-\d{2}-\d{2}/.test(v))
      .map((v) => v.slice(0, 10))
      .sort()[0]
    if (limit && limit <= today) return 'recruiting'
  }
  const brainLimit = x.date ? addMonthsIso(x.date, policy.brainRetentionMonths) : null
  return brainLimit && brainLimit <= today ? 'brain' : null
}

export async function runRetentionSweep(
  s: Settings,
  port: CallTypeIngestPort,
  opts: { now?: () => Date } = {}
): Promise<SweepReceipt> {
  const policy = readBrainRetentionPolicy(s)
  const today = dayKey((opts.now ?? (() => new Date()))())
  const receipt: SweepReceipt = { recruitingExpired: 0, brainExpired: 0, reevaluated: 0, incomplete: 0, more: false }
  let budget = SWEEP_BATCH

  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (!x || !x.source_file) continue
    const kind = isExpired(x, policy, today)
    if (!kind) continue
    if (budget <= 0) {
      receipt.more = true
      break
    }
    budget -= 1
    const key = meetingKeyOf(x.source_file)
    try {
      const r = await retractMeeting(s, key, { reason: 'policy' })
      if (!r.complete) {
        // The retraction keeps its own pending record and is finished by the next run; the extraction stays until then.
        receipt.incomplete += 1
        continue
      }
      removeMeetingExtraction(s, slug)
      await port.updateIndex(s, (idx) => {
        // Keep the source receipt so an unchanged transcript is not mistaken for a legacy row and re-extracted.
        const prev = idx.ingested[key]
        idx.ingested[key] = {
          at: Date.now(),
          ok: true,
          skipped: 'retention_expired',
          ...(x.call_type ? { callType: x.call_type } : {}),
          ...(prev?.sourceVersion ? { sourceVersion: prev.sourceVersion } : {}),
          ...(prev?.sourceDigest && prev.sourceRootId
            ? { sourceDigest: prev.sourceDigest, sourceRootId: prev.sourceRootId }
            : {}),
          attempts: 0
        }
        idx.revision += 1
      })
      if (kind === 'recruiting') receipt.recruitingExpired += 1
      else receipt.brainExpired += 1
    } catch (error) {
      receipt.incomplete += 1
      mainLog.warn(`[brain] retention retraction failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Re-evaluate what an earlier policy skipped. Only rows the current policy admits are queued.
  const idx = await readIndexAsync(s)
  for (const [file, row] of Object.entries(idx.ingested)) {
    const reason = row.skipped
    if (!reason || !row.ok) continue
    const admits =
      reason === 'employment_excluded'
        ? policy.enabled && policy.employment === 'recruiting'
        : reason === 'brain_disabled'
          ? policy.enabled
          : false
    if (!admits) continue
    if (budget <= 0) {
      receipt.more = true
      break
    }
    budget -= 1
    try {
      // Only an own meeting has a path here. Without its row, one from a shared folder is found by the next index.
      if (file.startsWith(TEAM_KEY_PREFIX))
        await port.updateIndex(s, (index) => {
          delete index.ingested[file]
          index.revision += 1
        })
      else await port.enqueueIngest(join(resolveMeetingsFolder(s), file), { force: true, reingest: true })
      receipt.reevaluated += 1
    } catch (error) {
      receipt.incomplete += 1
      mainLog.warn(
        `[brain] re-evaluation could not be queued: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  if (receipt.recruitingExpired + receipt.brainExpired + receipt.reevaluated + receipt.incomplete > 0 || receipt.more) {
    auditLog('brain.retention_sweep', {
      recruiting_expired: receipt.recruitingExpired,
      brain_expired: receipt.brainExpired,
      reevaluated: receipt.reevaluated,
      incomplete: receipt.incomplete,
      more: receipt.more,
      recruiting_months: policy.recruitingRetentionMonths,
      brain_months: policy.brainRetentionMonths
    })
  }
  return receipt
}
