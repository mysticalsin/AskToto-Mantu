/**
 * Brain retention stage (enterprise plan S2): the main-process seams that apply the retention filter around the
 * extraction. Pure logic lives in src/shared (brain-retention-*.ts, call-type.ts); this file reads the policy and
 * the meeting's frontmatter, decides the gates, and emits the content-free audit event.
 *
 *   before extraction  retentionGate()      confidential (D3), excluded recruiting (D4e), personal calls (D9)
 *   after extraction   retainExtraction()   CallType routing + the authoritative validator
 *   on a skip          recordRetentionSkip() ingest-log entry with the reason and CallType, plus the audit event
 */
import { isUser, ownPromiseOwners, speakerLines } from './who-said'
import { access } from 'node:fs/promises'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type BrainIndex, type MeetingExtraction } from '@shared/brain'
import { computeCallMetrics, nextStepFrom } from '@shared/brain-call-metrics'
import { stripContactPii } from '@shared/brain-contact-pii'
import { interviewerTalkShare } from '@shared/brain-recruiting'
import { BRAIN_RECRUITING_RULES } from '@shared/brain-retention-prompt'
import { applyRetentionFilter, ownedByUser, retentionAuditDetail } from '@shared/brain-retention-filter'
import { resolveBrainRetentionPolicy, type BrainRetentionPolicy } from '@shared/brain-retention-policy'
import {
  classifyCallDeterministic,
  resolveCallType,
  routeFor,
  type CallType,
  type RetentionSkipReason
} from '@shared/call-type'
import { filterEventFromReport } from '@shared/brain-filter-event'
import { emitBrainFilterEvent } from './brain-filter-sink'
import { suppressForgotten } from './forget-suppress'
import { hasMeetingFlag, readMeetingFields } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { auditLog, mainLog } from '../logger'

let adminOverride: unknown
let ownDomainsProvider: () => readonly string[] = () => []

/**
 * The organisation's own e-mail domains, so an internal-only meeting is recognised (plan D9 step 3). The provider is
 * installed once at start-up from the signed-in session (see own-domains.ts); it returns domains only, never an
 * address, and nothing here stores one.
 */
export function setOwnDomainsProvider(provider: () => readonly string[]): void {
  ownDomainsProvider = provider
}

function currentOwnDomains(): readonly string[] {
  try {
    return ownDomainsProvider()
  } catch {
    return []
  }
}

/** S4 wires the Operator brain policy here. It can only make the policy stricter (see resolveBrainRetentionPolicy). */
export function setAdminBrainRetentionPolicy(value: unknown): void {
  adminOverride = value
  // Switching recruiting ingest off (D4e) must also remove what was already stored; retracting is idempotent, so a
  // policy that is re-applied at every launch costs one listing and no more.
  if (resolveBrainRetentionPolicy(undefined, value).employment === 'exclude' && onEmploymentExcluded) {
    void onEmploymentExcluded().catch((error) => {
      mainLog.warn(`[brain] recruiting retraction failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
}

let onEmploymentExcluded: (() => Promise<unknown>) | null = null
export function setEmploymentExcludedHandler(handler: (() => Promise<unknown>) | null): void {
  onEmploymentExcluded = handler
}

let adminProvider: ((s: Settings) => unknown) | null = null
/**
 * The live source of the admin policy (the signed Operator policy client, fail-closed for a managed seat that has
 * not verified one). Read on every decision, so a policy change or a lost verification applies to the next meeting.
 */
export function setAdminBrainPolicyProvider(provider: ((s: Settings) => unknown) | null): void {
  adminProvider = provider
}

/** The effective policy: settings value (when present) and the admin policy, never looser than the default. */
export function readBrainRetentionPolicy(s: Settings): BrainRetentionPolicy {
  let admin: unknown = adminOverride
  try {
    if (adminProvider) admin = adminProvider(s)
  } catch {
    // A provider that throws cannot be trusted to say "unrestricted": use the safe stance for the fields it controls.
    admin = { enabled: false, employment: 'exclude', opportunityPass: false, coaching: false }
  }
  return resolveBrainRetentionPolicy(s.brainRetention, admin)
}

/** Steps 1-3 of the CallType order from the meeting's own frontmatter. */
export function classifyMeetingDeterministic(
  md: string,
  ownDomains: readonly string[] = currentOwnDomains()
): CallType | null {
  const f = readMeetingFields(md)
  return classifyCallDeterministic({
    label: f.call_type,
    mode: f.mode,
    title: f.title,
    attendees: f.attendees,
    ownDomains
  })
}

/** The ledger row for a stored meeting. It carries the CallType so History can show it without reading the extraction. */
export function okLedgerRecord(
  x: MeetingExtraction,
  version: string | undefined,
  receipt: [string | undefined, string | undefined] | undefined
): BrainIndex['ingested'][string] {
  return {
    at: Date.now(),
    ok: true,
    ...(x.call_type ? { callType: x.call_type } : {}),
    ...(version ? { sourceVersion: version } : {}),
    ...(receipt ? { sourceDigest: receipt[0], sourceRootId: receipt[1] } : {}),
    attempts: 0
  }
}

/** The extra extraction instructions for a call that is recruiting before the model runs; empty for every other call. */
export function recruitingRulesFor(md: string): string {
  return classifyMeetingDeterministic(md)?.category === 'recruiting' ? BRAIN_RECRUITING_RULES : ''
}

const SKIP_BY_CATEGORY: Partial<Record<CallType['category'], RetentionSkipReason>> = {
  personal: 'personal',
  unknown: 'unclassified'
}

/** An extraction-shaped marker for "do not store": ingestExtraction records the skip and writes nothing else. */
export function policySkipMarker(reason: RetentionSkipReason, callType?: CallType | null): MeetingExtraction {
  return MeetingExtractionSchema.parse({ retention_skipped: reason, ...(callType ? { call_type: callType } : {}) })
}

/** A meeting flagged while its extraction was running: asked again right before anything is stored. A transcript
 *  that is there but cannot be read may have just been flagged, so the job fails and is tried again. */
export async function lateGate(
  x: MeetingExtraction,
  source: { status: string; text?: string },
  file: string
): Promise<MeetingExtraction> {
  if (x.retention_skipped) return x
  // A missing file, and a reader with no limit configured, read as 'unreadable' too: there is nothing to ask then.
  const onDisk = (): Promise<boolean> =>
    access(file).then(
      () => true,
      () => false
    )
  const locked = source.status === 'unreadable' && getMeetingSpeechReadLimitBytes() !== undefined && (await onDisk())
  if (source.status === 'not-on-device' || locked) throw new Error('Meeting could not be read again before storing.')
  const flagged = source.status === 'ok' && hasMeetingFlag(source.text ?? '', 'confidential')
  return flagged ? policySkipMarker('confidential') : x
}

/** Before the model is called: a meeting that must never be extracted yields its skip marker. */
export function retentionGate(s: Settings, md: string): MeetingExtraction | null {
  // An admin pause, or a managed seat with no verified policy yet (fail closed): nothing new enters the brain. The
  // skipped row is re-evaluated by the retention sweep once the policy allows ingest again.
  if (!readBrainRetentionPolicy(s).enabled) return policySkipMarker('brain_disabled')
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
  md: string,
  team: string = x.source_team ?? ''
): MeetingExtraction {
  if (x.retention_skipped) return x
  const policy = readBrainRetentionPolicy(s)
  const callType = resolveCallType(classifyMeetingDeterministic(md), x.call_type)
  const route = routeFor(callType)
  if (route === 'none') return policySkipMarker(SKIP_BY_CATEGORY[callType.category] ?? 'unclassified', callType)
  if (route === 'recruiting' && policy.employment === 'exclude')
    return policySkipMarker('employment_excluded', callType)

  // The user's promises may be filed under their name; name them 'you' before an internal call keeps only those.
  // In a teammate's file 'you' is the teammate, so the owners are only renamed once, by the merge.
  const user = s.profile?.name ?? ''
  const lines = speakerLines(md).filter((l) => !team || l.name.toLowerCase() !== user.trim().toLowerCase())
  const commitments = team ? x.commitments : ownPromiseOwners(x.commitments, user, lines, team)
  const owned = (by: string): boolean => ownedByUser(by) || (!!team && isUser(by, user, lines))
  const { extraction, report } = applyRetentionFilter({ ...x, commitments }, preparedText, route, policy, owned)
  const out: MeetingExtraction = { ...extraction, call_type: callType }
  if (policy.coaching && (route === 'sales' || route === 'delivery')) {
    // S3b: deterministic metrics from the whole saved transcript (not the overlapping windows), no model involved.
    const metrics = computeCallMetrics(md, nextStepFrom(out.opportunity, out.commitments))
    if (metrics) out.call_metrics = metrics
  }
  // Coaching switched off: the model's "do differently" moments and the call metrics are never stored.
  if (!policy.coaching && out.opportunity) out.opportunity = { ...out.opportunity, do_differently: [] }
  if (route === 'recruiting') {
    const f = readMeetingFields(md)
    out.retain_until = addMonths(f.date || f.start || '', policy.recruitingRetentionMonths)
    // Talk balance is measured on the transcript, never asked of the model.
    const talk = interviewerTalkShare(preparedText)
    const base = out.recruiting ?? { candidate: '', role: '', evidence: [], questions: [] }
    out.recruiting = { ...base, ...(talk !== undefined ? { interviewer_talk_share: talk } : {}) }
  }
  auditLog('brain.retention_filtered', {
    ...retentionAuditDetail(report, callType),
    pii_pre_extraction: stripContactPii(md).counts
  })
  emitBrainFilterEvent(filterEventFromReport(report))
  // A person erased by a data-subject request stays erased when their meetings are extracted again (forget-suppress.ts);
  // the transcript tells the gate who the counterparts were.
  return suppressForgotten(s, out, md).extraction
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
      // A Personal call is a choice already made (nothing is stored by design); only an unclassified one asks.
      ...(reason === 'unclassified' ? { needsClassification: true } : {}),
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
  emitBrainFilterEvent({ kind: 'skipped', reason })
}
