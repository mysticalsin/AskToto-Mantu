/**
 * Second-pass backfill (enterprise plan S4, item 4): run ONLY the opportunity pass for meetings that were indexed before
 * it existed (they show "Not analysed yet"), without re-extracting anything.
 *
 *  - Eligible: a stored extraction with no opportunity block (or one that ended `skipped_no_provider` / `failed`), whose
 *    call is a sales or delivery call. Recruiting, internal and personal calls are never eligible, and a call the pass
 *    reports as not applicable is remembered so it is not offered again.
 *  - Policy: the opportunity-pass switch (admin or local) is honoured before every meeting; switching it off stops the
 *    run at the next meeting. Coaching off keeps do-differently moments and call metrics out, exactly like ingest.
 *  - Throttled: one meeting at a time with a pause between, and an AUTOMATIC run waits for the maintenance slot like any
 *    other unattended model work (INV-GATE); the user's own click does not wait.
 *  - Resumable: the work list is derived from the stored extractions, so a restart simply continues where it stopped.
 *    Attempts per meeting are persisted (`.brain/second-pass.json`) so a meeting that keeps failing is not retried forever.
 *  - Filtered like ingest: the new block goes through the same retention filter with evidence required, and the filter
 *    counts are reported content-free.
 * The model call goes through the extraction's own provider routing (injected as `deps.complete`); the stored extraction
 * is rewritten under the entity lock and only if nothing else has produced an opportunity block in the meantime.
 */
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { MeetingExtraction } from '@shared/brain'
import { computeCallMetrics, nextStepFrom } from '@shared/brain-call-metrics'
import { filterEventFromReport } from '@shared/brain-filter-event'
import { applyRetentionFilter } from '@shared/brain-retention-filter'
import { resolveCallType, routeFor } from '@shared/call-type'
import { auditLog, mainLog } from '../logger'
import { readSavedFile, resolveMeetingsFolder } from '../transcripts'
import { emitBrainFilterEvent } from './brain-filter-sink'
import { runOpportunityPass, type OpportunityPort } from './opportunity-pass'
import { classifyMeetingDeterministic, readBrainRetentionPolicy } from './retention-stage'
import {
  listMeetingExtractions,
  readJson,
  readMeetingExtraction,
  withEntityLock,
  writeJson,
  writeMeetingExtraction
} from './store'

export const SECOND_PASS_GAP_MS = 3000
export const SECOND_PASS_MAX_ATTEMPTS = 3
const STATE_REL = 'second-pass.json'

export interface SecondPassDeps {
  complete: OpportunityPort['complete']
  /** The routed provider's window fit, or null when no provider is usable. */
  fit: (s: Settings) => { local: boolean; size: number } | null
  windows: (s: Settings, md: string, size: number) => string[]
  updateIndex: (s: Settings, mutate: (idx: { revision: number }) => void) => Promise<void>
  /** Pause between meetings. */
  pace: (ms: number) => Promise<void>
  /** Unattended work takes the maintenance slot; a user's click calls `work` directly. */
  maintenance: <T>(work: () => Promise<T>) => Promise<T>
}

interface PersistedState {
  v: 1
  attempts: Record<string, number>
  notApplicable: string[]
}

const readState = (s: Settings): PersistedState =>
  readJson<PersistedState>(s, STATE_REL, (v) => {
    const p = v as Partial<PersistedState>
    if (p?.v !== 1 || typeof p.attempts !== 'object' || !Array.isArray(p.notApplicable)) throw new Error('invalid')
    return p as PersistedState
  }) ?? { v: 1, attempts: {}, notApplicable: [] }

export interface SecondPassProgress {
  running: boolean
  total: number
  done: number
  failed: number
  /** Why the last run stopped early, when it did. */
  stoppedBecause: 'policy-off' | 'no-provider' | 'cancelled' | null
}

let progress: SecondPassProgress = { running: false, total: 0, done: 0, failed: 0, stoppedBecause: null }
let cancelled = false
let task: Promise<void> | null = null

/** Whether a stored extraction still wants the second pass. Pure. */
export function needsSecondPass(x: MeetingExtraction, attempts: number, notApplicable: boolean): boolean {
  if (x.retention_skipped || notApplicable || attempts >= SECOND_PASS_MAX_ATTEMPTS || !x.source_file) return false
  const route = x.call_type ? routeFor(x.call_type) : null
  if (route !== null && route !== 'sales' && route !== 'delivery') return false
  const status = x.opportunity?.run.status
  return !x.opportunity || status === 'skipped_no_provider' || status === 'failed'
}

/** Meetings (newest first) waiting for the second pass. */
export function pendingSecondPass(s: Settings): Array<{ slug: string; file: string }> {
  const state = readState(s)
  const na = new Set(state.notApplicable)
  const out: Array<{ slug: string; file: string; date: string }> = []
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (x && needsSecondPass(x, state.attempts[x.source_file] ?? 0, na.has(x.source_file)))
      out.push({ slug, file: x.source_file, date: x.date })
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).map(({ slug, file }) => ({ slug, file }))
}

export interface SecondPassStatus extends SecondPassProgress {
  pending: number
  analysed: number
  /** The opportunity pass is allowed by policy right now. */
  allowed: boolean
}

export function secondPassStatus(s: Settings): SecondPassStatus {
  const policy = readBrainRetentionPolicy(s)
  let analysed = 0
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (x?.opportunity && !['skipped_no_provider', 'failed'].includes(x.opportunity.run.status)) analysed += 1
  }
  return {
    ...progress,
    pending: pendingSecondPass(s).length,
    analysed,
    allowed: policy.enabled && policy.opportunityPass
  }
}

type One = 'done' | 'failed' | 'not-applicable' | 'stop-policy' | 'stop-no-provider'

async function analyseOne(s: Settings, deps: SecondPassDeps, file: string, slug: string): Promise<One> {
  const policy = readBrainRetentionPolicy(s)
  if (!policy.enabled || !policy.opportunityPass) return 'stop-policy'
  const x = readMeetingExtraction(s, slug)
  if (!x) return 'failed'
  let md: string
  try {
    md = readSavedFile(join(resolveMeetingsFolder(s), file))
  } catch {
    return 'failed'
  }
  const callType = resolveCallType(classifyMeetingDeterministic(md), x.call_type)
  const route = routeFor(callType)
  if (route !== 'sales' && route !== 'delivery') return 'not-applicable'
  const fit = deps.fit(s)
  if (!fit) return 'stop-no-provider'
  const windows = deps.windows(s, md, fit.size)
  const ran = await runOpportunityPass({ local: fit.local, complete: deps.complete, enabled: true }, x, md, windows)
  if (!ran.opportunity) return 'not-applicable'
  if (ran.opportunity.run.status === 'skipped_no_provider') return 'stop-no-provider'

  const prepared = windows.join('\n')
  const { extraction: filtered, report } = applyRetentionFilter(
    { ...x, opportunity: ran.opportunity },
    prepared,
    route,
    policy
  )
  let opportunity = filtered.opportunity
  if (!opportunity) return 'failed'
  if (!policy.coaching) opportunity = { ...opportunity, do_differently: [] }
  const callMetrics =
    x.call_metrics ?? (policy.coaching ? computeCallMetrics(md, nextStepFrom(opportunity, x.commitments)) : null)

  const written = await withEntityLock(async () => {
    const current = readMeetingExtraction(s, slug)
    if (!current) return false
    const cs = current.opportunity?.run.status
    if (current.opportunity && cs !== 'skipped_no_provider' && cs !== 'failed') return false // someone else got there first
    await writeMeetingExtraction(s, slug, {
      ...current,
      opportunity,
      ...(callMetrics ? { call_metrics: callMetrics } : {})
    })
    return true
  })
  if (written) {
    await deps.updateIndex(s, (idx) => {
      idx.revision += 1
    })
    emitBrainFilterEvent(filterEventFromReport(report))
  }
  // A pass that produced nothing usable is stored so the view says "Analysis failed", and counts as an attempt.
  return ran.opportunity.run.status === 'failed' ? 'failed' : 'done'
}

async function remember(s: Settings, file: string, kind: 'attempt' | 'na'): Promise<void> {
  const state = readState(s)
  if (kind === 'attempt') state.attempts[file] = (state.attempts[file] ?? 0) + 1
  else if (!state.notApplicable.includes(file)) state.notApplicable.push(file)
  await writeJson(s, STATE_REL, state)
}

async function runAll(s: Settings, deps: SecondPassDeps, automatic: boolean): Promise<void> {
  const list = pendingSecondPass(s)
  progress = { running: true, total: list.length, done: 0, failed: 0, stoppedBecause: null }
  let first = true
  try {
    for (const { slug, file } of list) {
      if (cancelled) {
        progress.stoppedBecause = 'cancelled'
        break
      }
      if (!first) await deps.pace(SECOND_PASS_GAP_MS)
      first = false
      const step = (): Promise<One> => analyseOne(s, deps, file, slug)
      const result = await (automatic ? deps.maintenance(step) : step()).catch((error): One => {
        mainLog.warn(
          `[brain] second pass failed for one meeting: ${error instanceof Error ? error.message : String(error)}`
        )
        return 'failed'
      })
      if (result === 'stop-policy' || result === 'stop-no-provider') {
        progress.stoppedBecause = result === 'stop-policy' ? 'policy-off' : 'no-provider'
        break
      }
      if (result === 'done') progress.done += 1
      else if (result === 'not-applicable') await remember(s, file, 'na')
      else {
        progress.failed += 1
        await remember(s, file, 'attempt')
      }
    }
  } finally {
    progress.running = false
    auditLog('brain.analyse_past', {
      total: progress.total,
      done: progress.done,
      failed: progress.failed,
      stopped: progress.stoppedBecause ?? 'completed',
      automatic
    })
  }
}

export type SecondPassStart =
  | { started: true; total: number }
  | { started: false; reason: 'running' | 'policy-off' | 'no-provider' | 'nothing-to-do' }

/** Start (or refuse to start) the backfill. Returns at once; progress is read with `secondPassStatus`. */
export function startSecondPassBackfill(
  s: Settings,
  deps: SecondPassDeps,
  opts: { automatic?: boolean } = {}
): SecondPassStart {
  if (task) return { started: false, reason: 'running' }
  const policy = readBrainRetentionPolicy(s)
  if (!policy.enabled || !policy.opportunityPass) return { started: false, reason: 'policy-off' }
  if (!deps.fit(s)) return { started: false, reason: 'no-provider' }
  const total = pendingSecondPass(s).length
  if (total === 0) return { started: false, reason: 'nothing-to-do' }
  cancelled = false
  task = runAll(s, deps, opts.automatic === true).finally(() => {
    task = null
  })
  return { started: true, total }
}

export function cancelSecondPassBackfill(): void {
  cancelled = true
}

export function whenSecondPassSettles(): Promise<void> {
  return task ?? Promise.resolve()
}

export function resetSecondPassForTests(): void {
  progress = { running: false, total: 0, done: 0, failed: 0, stoppedBecause: null }
  cancelled = false
  task = null
}
