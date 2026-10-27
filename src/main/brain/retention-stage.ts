/**
 * Brain retention stage (enterprise plan S2): the main-process seams that apply the retention filter around the
 * extraction. Pure logic lives in src/shared (brain-retention-*.ts, call-type.ts); this file reads the policy and
 * the meeting's frontmatter, decides the gates, and emits the content-free audit event.
 *
 *   before extraction  retentionGate()      confidential (D3), excluded recruiting (D4e), personal calls (D9)
 *   after extraction   retainExtraction()   CallType routing + the authoritative validator
 *   on a skip          recordRetentionSkip() ingest-log entry with the reason and CallType, plus the audit event
 */
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type BrainIndex, type MeetingExtraction } from '@shared/brain'
import { computeCallMetrics, nextStepFrom } from '@shared/brain-call-metrics'
import { stripContactPii } from '@shared/brain-contact-pii'
import { applyRetentionFilter, retentionAuditDetail } from '@shared/brain-retention-filter'
import { resolveBrainRetentionPolicy, type BrainRetentionPolicy } from '@shared/brain-retention-policy'
import {
  classifyCallDeterministic,
  resolveCallType,
  routeFor,
  type CallType,
  type RetentionSkipReason
} from '@shared/call-type'
import { hasMeetingFlag, readMeetingFields } from '../features/meetings/meeting-document'
import { auditLog } from '../logger'

let adminOverride: unknown

/** S4 wires the Operator brain policy here. It can only make the policy stricter (see resolveBrainRetentionPolicy). */
export function setAdminBrainRetentionPolicy(value: unknown): void {
  adminOverride = value
}

/** The effective policy: settings value (when present) and the admin override, never looser than the default. */
export function readBrainRetentionPolicy(s: Settings): BrainRetentionPolicy {
  return resolveBrainRetentionPolicy((s as { brainRetention?: unknown }).brainRetention, adminOverride)
}

/** Steps 1-3 of the CallType order from the meeting's own frontmatter. */
export function classifyMeetingDeterministic(md: string, ownDomains: readonly string[] = []): CallType | null {
  const f = readMeetingFields(md)
  return classifyCallDeterministic({
    label: f.call_type,
    mode: f.mode,
    title: f.title,
    attendees: f.attendees,
    ownDomains
  })
}

const SKIP_BY_CATEGORY: Partial<Record<CallType['category'], RetentionSkipReason>> = {
  personal: 'personal',
  unknown: 'unclassified'
}

/** An extraction-shaped marker for "do not store": ingestExtraction records the skip and writes nothing else. */
export function policySkipMarker(reason: RetentionSkipReason, callType?: CallType | null): MeetingExtraction {
  return MeetingExtractionSchema.parse({ retention_skipped: reason, ...(callType ? { call_type: callType } : {}) })
}

/** Before the model is called: a meeting that must never be extracted yields its skip marker. */
export function retentionGate(s: Settings, md: string): MeetingExtraction | null {
  if (hasMeetingFlag(md, 'confidential')) return policySkipMarker('confidential')
  const ct = classifyMeetingDeterministic(md)
  if (!ct) return null
  if (ct.category === 'recruiting' && readBrainRetentionPolicy(s).employment === 'exclude') {
    return policySkipMarker('employment_excluded', ct)
  }
  return ct.category === 'personal' ? policySkipMarker('personal', ct) : null
}

function addMonths(iso: string, months: number): string {
  const d = new Date(iso)
  const base = Number.isNaN(d.getTime()) ? new Date() : d
  base.setUTCMonth(base.getUTCMonth() + months)
  return base.toISOString().slice(0, 10)
}

/**
 * After extraction: resolve the CallType (model verdict only when nothing earlier decided), then either mark the
 * meeting skipped (personal / unknown) or run the validator for its route. `md` is the original meeting file.
 */
export function retainExtraction(
  s: Settings,
  x: MeetingExtraction,
  preparedText: string,
  md: string
): MeetingExtraction {
  if (x.retention_skipped) return x
  const policy = readBrainRetentionPolicy(s)
  const callType = resolveCallType(classifyMeetingDeterministic(md), x.call_type)
  const route = routeFor(callType)
  if (route === 'none') return policySkipMarker(SKIP_BY_CATEGORY[callType.category] ?? 'unclassified', callType)
  if (route === 'recruiting' && policy.employment === 'exclude')
    return policySkipMarker('employment_excluded', callType)

  const { extraction, report } = applyRetentionFilter(x, preparedText, route, policy)
  const out: MeetingExtraction = { ...extraction, call_type: callType }
  if (route === 'sales' || route === 'delivery') {
    // S3b: deterministic metrics from the whole saved transcript (not the overlapping windows), no model involved.
    const metrics = computeCallMetrics(md, nextStepFrom(out.opportunity, out.commitments))
    if (metrics) out.call_metrics = metrics
  }
  if (route === 'recruiting') {
    const f = readMeetingFields(md)
    out.retain_until = addMonths(f.date || f.start || '', policy.recruitingRetentionMonths)
  }
  auditLog('brain.retention_filtered', {
    ...retentionAuditDetail(report, callType),
    pii_pre_extraction: stripContactPii(md).counts
  })
  return out
}

/** Ingest-log entry for a meeting that was deliberately not stored, plus the content-free audit event. */
export async function recordRetentionSkip(
  x: MeetingExtraction,
  key: string,
  version: string | undefined,
  receipt: [string | undefined, string | undefined],
  update: (mutate: (idx: BrainIndex) => void) => Promise<void>
): Promise<void> {
  const reason = x.retention_skipped
  if (!reason) return
  const callType = x.call_type
  const [sourceDigest, sourceRootId] = receipt
  await update((idx) => {
    idx.ingested[key] = {
      at: Date.now(),
      ok: true,
      skipped: reason,
      ...(callType ? { callType } : {}),
      ...(reason === 'personal' || reason === 'unclassified' ? { needsClassification: true } : {}),
      ...(version ? { sourceVersion: version } : {}),
      ...(sourceDigest && sourceRootId ? { sourceDigest, sourceRootId } : {}),
      attempts: 0
    }
    idx.revision += 1
  })
  auditLog('brain.retention_filtered', {
    outcome: 'skipped',
    skip_reason: reason,
    call_category: callType?.category ?? null,
    call_source: callType?.source ?? null
  })
}
