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
 *  - Owned: the run carries the partition it started under and its start stamp, like a queued ingest job
 *    (ingest-job-hooks.ts). It is pinned to that partition and to the store generation it started under
 *    (memory-access.ts), so every write it makes, in whatever lane it waits, is refused once the owner changed or the
 *    store was purged (History Delete all, Erase my data, a rebuild); the run itself stops at its next check with
 *    `cancelled`, and the erasure fence stops it before the next model call.
 *  - Erased people stay erased: the block is written through `suppressForgotten`, the same gate ingest applies (metrics
 *    included), read inside the entity lock so a Forget that lands during the model call is honoured; a store that
 *    went away under the call or under a lane wait is never recreated and never counted.
 * The model call goes through the extraction's own provider routing (injected as `deps.complete`); the stored extraction
 * is rewritten under the entity lock and only if nothing else has produced an opportunity block in the meantime.
 */
import { AsyncResource } from 'node:async_hooks'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { computeCallMetrics, nextStepFrom } from '@shared/brain-call-metrics'
import { filterEventFromReport } from '@shared/brain-filter-event'
import { applyRetentionFilter } from '@shared/brain-retention-filter'
import { resolveCallType, routeFor } from '@shared/call-type'
import { auditLog, mainLog } from '../logger'
import { isErasureFenced } from '../memory-partition/erasure-fence'
import {
  currentPartitionId,
  MemoryClosedError,
  pinnedMemoryOpen,
  runInPartition
} from '../memory-partition/memory-access'
import { hasMeetingFlag } from '../features/meetings/meeting-document'
import { readSavedFile, resolveMeetingsFolder } from '../transcripts'
import { emitBrainFilterEvent } from './brain-filter-sink'
import { suppressForgotten } from './forget-suppress'
import { runOpportunityPass, type OpportunityPort } from './opportunity-pass'
import { classifyMeetingDeterministic, readBrainRetentionPolicy } from './retention-stage'
import {
  brainDir,
  brainWriteGeneration,
  loadJson,
  loadJsonBatch,
  loadMeetingExtractionSlugs,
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

const parseState = (v: unknown): PersistedState => {
  const p = v as Partial<PersistedState>
  if (p?.v !== 1 || typeof p.attempts !== 'object' || !Array.isArray(p.notApplicable)) throw new Error('invalid')
  return p as PersistedState
}
const emptyState = (): PersistedState => ({ v: 1, attempts: {}, notApplicable: [] })
const readState = (s: Settings): PersistedState => readJson(s, STATE_REL, parseState) ?? emptyState()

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

type Waiting = Array<{ slug: string; file: string }>

/** Every stored extraction in one batch read: what waits for the pass (newest first) and how many are analysed. */
async function surveyExtractions(s: Settings): Promise<{ pending: Waiting; analysed: number; complete: boolean }> {
  const slugs = await loadMeetingExtractionSlugs(s)
  // No answer is not an empty store: the caller must not report "nothing waiting".
  if (!slugs) throw new Error('The stored meetings could not be listed. Try again.')
  const loaded = await loadJson(s, STATE_REL, parseState)
  // A state file the gateway cannot give (damaged, not answered) is read as before.
  const state = loaded.status === 'ok' ? (loaded.value ?? emptyState()) : readState(s)
  const na = new Set(state.notApplicable)
  let complete = true
  const extractions = await loadJsonBatch(
    s,
    slugs.map((slug) => join('meetings', `${slug}.json`)),
    (v) => MeetingExtractionSchema.parse(v),
    { download: true, unanswered: () => (complete = false) }
  )
  const waiting: Array<{ slug: string; file: string; date: string }> = []
  let analysed = 0
  extractions.forEach((x, i) => {
    if (!x) return
    if (x.opportunity && !['skipped_no_provider', 'failed'].includes(x.opportunity.run.status)) analysed += 1
    if (needsSecondPass(x, state.attempts[x.source_file] ?? 0, na.has(x.source_file)))
      waiting.push({ slug: slugs[i] as string, file: x.source_file, date: x.date })
  })
  const pending = waiting.sort((a, b) => b.date.localeCompare(a.date)).map(({ slug, file }) => ({ slug, file }))
  return { pending, analysed, complete }
}

/** Meetings (newest first) waiting for the second pass. */
export async function pendingSecondPass(s: Settings): Promise<Waiting> {
  const { pending, complete } = await surveyExtractions(s)
  // "Every call is already analysed" may only be said when every call answered.
  if (pending.length === 0 && !complete) throw new Error('Some stored meetings did not answer. Try again.')
  return pending
}

export interface SecondPassStatus extends SecondPassProgress {
  pending: number
  analysed: number
  /** The opportunity pass is allowed by policy right now. */
  allowed: boolean
}

/** The page asks at each opening and every few seconds during a run: the count is kept until the next store write,
 *  for a minute at most, and one read serves every caller waiting for it. */
const COUNT_MAX_AGE_MS = 60_000
let counted: { key: string; until: number; survey: ReturnType<typeof surveyExtractions> } | null = null

function countExtractions(s: Settings): ReturnType<typeof surveyExtractions> {
  const key = `${brainDir(s)}|${brainWriteGeneration()}`
  if (counted?.key === key && Date.now() < counted.until) return counted.survey
  // Its age counts from its end: a slow count would otherwise be old, and started again, before it has answered.
  const mine = { key, until: Infinity, survey: surveyExtractions(s) }
  counted = mine
  const drop = (): void => {
    if (counted === mine) counted = null
  }
  // A failed or partial count is never kept.
  mine.survey.then((r) => {
    if (r.complete) mine.until = Date.now() + COUNT_MAX_AGE_MS
    else drop()
  }, drop)
  return mine.survey
}

export async function secondPassStatus(s: Settings): Promise<SecondPassStatus> {
  const { pending, analysed } = await countExtractions(s)
  const policy = readBrainRetentionPolicy(s)
  return {
    ...progress,
    pending: pending.length,
    analysed,
    allowed: policy.enabled && policy.opportunityPass
  }
}

type One = 'done' | 'failed' | 'not-applicable' | 'stop-policy' | 'stop-no-provider' | 'gone' | 'stop-owner'

async function analyseOne(
  s: Settings,
  deps: SecondPassDeps,
  file: string,
  slug: string,
  admitted: () => boolean
): Promise<One> {
  if (!admitted()) return 'stop-owner'
  const policy = readBrainRetentionPolicy(s)
  if (!policy.enabled || !policy.opportunityPass) return 'stop-policy'
  const x = readMeetingExtraction(s, slug)
  if (!x) return 'gone' // nothing to analyse and nothing to retry: the list is derived from the stored extractions
  // Null when the transcript cannot be read: then nobody can say it is not confidential, and nothing is sent.
  const transcript = (): string | null => {
    try {
      return readSavedFile(join(resolveMeetingsFolder(s), file)) || null
    } catch {
      return null
    }
  }
  const md = transcript()
  if (md === null) return 'failed'
  // 'gone', not 'not-applicable': the flag can be taken off again.
  if (hasMeetingFlag(md, 'confidential')) return 'gone'
  const callType = resolveCallType(classifyMeetingDeterministic(md), x.call_type)
  const route = routeFor(callType)
  if (route !== 'sales' && route !== 'delivery') return 'not-applicable'
  const fit = deps.fit(s)
  if (!fit) return 'stop-no-provider'
  const windows = deps.windows(s, md, fit.size)
  const ran = await runOpportunityPass({ local: fit.local, complete: deps.complete, enabled: true }, x, md, windows)
  if (!admitted()) return 'stop-owner'
  // The store went under the call (History delete all, a rebuild): an early answer; the lock body gives the final one.
  if (!readMeetingExtraction(s, slug)) return 'gone'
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

  const stored = await withEntityLock(async (): Promise<'written' | 'skipped' | 'gone'> => {
    const current = readMeetingExtraction(s, slug)
    // The store went while the run waited for the lane (History delete all takes no lock): nothing to store and
    // nothing to remember, whatever the reply said.
    if (!current) return 'gone'
    if (!admitted()) return 'skipped'
    const now = transcript()
    if (now === null || hasMeetingFlag(now, 'confidential')) return 'gone' // flagged while the model was answering
    const cs = current.opportunity?.run.status
    if (current.opportunity && cs !== 'skipped_no_provider' && cs !== 'failed') return 'skipped' // someone else got there first
    const callMetrics =
      current.call_metrics ??
      (policy.coaching ? computeCallMetrics(md, nextStepFrom(opportunity, current.commitments)) : null)
    // The same gate as ingest (retention-stage.ts): a person erased with Forget person stays out of what is stored, and a
    // call whose only counterpart they were keeps no metrics. Forget writes the list under this lock before it scrubs, so
    // reading it here covers a Forget before the click and one during the model call; the transcript says who the
    // counterparts were once Forget has emptied the stored people list.
    const candidate = { ...current, opportunity, ...(callMetrics ? { call_metrics: callMetrics } : {}) }
    await writeMeetingExtraction(s, slug, suppressForgotten(s, candidate, md).extraction)
    return 'written'
  })
  if (stored === 'gone') return 'gone'
  if (stored === 'written' && admitted()) {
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

async function runAll(
  s: Settings,
  deps: SecondPassDeps,
  automatic: boolean,
  run: { partitionId: string; startedAt: number },
  list: Waiting
): Promise<void> {
  // The one admission question (G19, G82): the pin still holds (same owner, same store, no purge since) and not
  // behind the owner's erasure.
  const admitted = (): boolean => !cancelled && pinnedMemoryOpen() && !isErasureFenced(run.startedAt, run.partitionId)
  progress = { running: true, total: list.length, done: 0, failed: 0, stoppedBecause: null }
  let first = true
  try {
    for (const { slug, file } of list) {
      if (!admitted()) {
        progress.stoppedBecause = 'cancelled'
        break
      }
      if (!first) await deps.pace(SECOND_PASS_GAP_MS)
      first = false
      // The maintenance slot runs unattended work from the scheduler's own flow; bound to this run so its pin is
      // still in force inside the step, whatever lane it waits on.
      const step = AsyncResource.bind((): Promise<One> => analyseOne(s, deps, file, slug, admitted))
      const result = await (automatic ? deps.maintenance(step) : step()).catch((error): One => {
        // a refused write: the owner or the store went, not the meeting
        if (error instanceof MemoryClosedError) return 'stop-owner'
        mainLog.warn(
          `[brain] second pass failed for one meeting: ${error instanceof Error ? error.message : String(error)}`
        )
        return 'failed'
      })
      if (result === 'stop-policy' || result === 'stop-no-provider') {
        progress.stoppedBecause = result === 'stop-policy' ? 'policy-off' : 'no-provider'
        break
      }
      if (result === 'stop-owner' || !admitted()) {
        progress.stoppedBecause = 'cancelled'
        break
      }
      if (result === 'done') progress.done += 1
      else if (result === 'not-applicable') await remember(s, file, 'na')
      else if (result !== 'gone') {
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
  | { started: false; reason: 'running' | 'policy-off' | 'no-provider' | 'nothing-to-do' | 'signed-out' }

/** Set while a start is reading the work list, so a second click in that time is refused too. */
let starting = false

/** Start (or refuse to start) the backfill. Returns once the work list is read; progress is read with
 *  `secondPassStatus`. */
export async function startSecondPassBackfill(
  s: Settings,
  deps: SecondPassDeps,
  opts: { automatic?: boolean } = {}
): Promise<SecondPassStart> {
  if (task || starting) return { started: false, reason: 'running' }
  const partitionId = currentPartitionId()
  if (!partitionId) return { started: false, reason: 'signed-out' }
  const policy = readBrainRetentionPolicy(s)
  if (!policy.enabled || !policy.opportunityPass) return { started: false, reason: 'policy-off' }
  if (!deps.fit(s)) return { started: false, reason: 'no-provider' }
  starting = true
  const startedAt = Date.now()
  // Pinned like an ingest job, before the first await: a store write after an owner switch or a purge is refused
  // instead of landing in another partition, and nothing from the run reaches the process as an unhandled rejection.
  return runInPartition(partitionId, async (): Promise<SecondPassStart> => {
    try {
      const list = await pendingSecondPass(s)
      if (currentPartitionId() !== partitionId) return { started: false, reason: 'signed-out' }
      // The store was purged while it was being read.
      if (!pinnedMemoryOpen() || isErasureFenced(startedAt, partitionId) || list.length === 0)
        return { started: false, reason: 'nothing-to-do' }
      cancelled = false
      task = runAll(s, deps, opts.automatic === true, { partitionId, startedAt }, list)
        .catch((error: unknown) => {
          mainLog.warn(`[brain] second pass ended early: ${error instanceof Error ? error.message : String(error)}`)
          progress.running = false
          progress.stoppedBecause ??= 'cancelled'
        })
        .finally(() => {
          task = null
        })
      return { started: true, total: list.length }
    } finally {
      starting = false
    }
  })
}

export function whenSecondPassSettles(): Promise<void> {
  return task ?? Promise.resolve()
}

export function resetSecondPassForTests(): void {
  progress = { running: false, total: 0, done: 0, failed: 0, stoppedBecause: null }
  cancelled = false
  task = null
  starting = false
  counted = null
}
