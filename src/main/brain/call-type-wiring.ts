/**
 * Call-type wiring (enterprise plan D9, stage S3a): the real implementations behind `reclassifyMeeting`, the list the
 * UI reads, and the two re-routes that follow a policy decision (unflagging a confidential meeting; switching
 * recruiting ingest off). Pure ordering and validation stay in call-type-reclassify.ts; this file owns the I/O.
 */
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { BrainIndex } from '@shared/brain'
import { canonicalCallTypeLabel, type CallTypeView } from '@shared/call-type-catalog'
import { parseCallTypeLabel } from '@shared/call-type'
import type { CallTypeListResult, SetCallTypeResult } from '@shared/call-type-ipc'
import { auditLog } from '../logger'
import { auditMeetingRef } from '../audit-meeting-ref'
import { safeMeetingBasename } from '../meeting-path'
import { setMeetingCallType } from '../features/meetings/call-type-label'
import { readMeetingFields } from '../features/meetings/meeting-document'
import { decodeSavedMeetingAsync, readSavedFile, resolveMeetingsFolder } from '../transcripts'
import { mapWithConcurrency } from '../infra/concurrency'
import { noteFromFiles } from './agenda-memory'
import { reclassifyMeeting, type ReclassifyDeps } from './call-type-reclassify'
import { callOffConfidentialRetraction, retractMeeting } from './retract-meeting'
import { meetingKeyOf } from './confidential-sources'
import { extractionSlug } from './inputs'
import { listMeetingExtractions, readIndexAsync, readMeetingExtraction, removeMeetingExtraction } from './store'

/** Everything the flow needs from the ingest queue, injected so the flow is testable without a provider. */
export interface CallTypeIngestPort {
  updateIndex: (s: Settings, mutate: (idx: BrainIndex) => void) => Promise<void>
  enqueueIngest: (file: string, opts: { force?: boolean; reingest?: boolean }) => Promise<void>
  hasUsableProvider: (s: Settings) => boolean
}

const label = (ct: { category: string; subtype?: string }): string =>
  ct.subtype ? `${ct.category}/${ct.subtype}` : ct.category

/** Drops a meeting's stored extraction and ledger row so the next ingest starts from the transcript alone. */
async function forgetExtraction(s: Settings, key: string, port: CallTypeIngestPort): Promise<void> {
  removeMeetingExtraction(s, extractionSlug(key))
  await port.updateIndex(s, (idx) => {
    delete idx.ingested[key]
    idx.revision += 1
  })
}

export async function reclassifyFile(
  s: Settings,
  rawFile: string,
  newType: string,
  port: CallTypeIngestPort
): Promise<SetCallTypeResult> {
  const key = safeMeetingBasename(rawFile)
  if (!key || !canonicalCallTypeLabel(newType)) return { ok: false, error: 'Invalid request.' }
  const idx = await readIndexAsync(s)
  const current = idx.ingested[key]?.callType
  const deps: ReclassifyDeps = {
    label: async (file, type) => {
      const r = await setMeetingCallType(s, file, label(type))
      if (!r.ok) throw new Error(r.error)
    },
    // The extraction is the store for recruiting and delivery calls, so it goes with the entity items (S1).
    retract: async (file) => {
      await retractMeeting(s, file, { reason: 'reclassify' })
      await forgetExtraction(s, basename(file), port)
    },
    reingest: (file) =>
      port.enqueueIngest(join(resolveMeetingsFolder(s), basename(file)), { force: true, reingest: true })
  }
  const result = await reclassifyMeeting(
    { file: key, ...(current ? { currentType: label(current) } : {}) },
    newType,
    deps
  )
  if (!result.ok) {
    auditLog('brain.reclassified', { meetingRef: auditMeetingRef(key), outcome: result.reason })
    return {
      ok: false,
      error:
        result.reason === 'label-failed'
          ? 'Could not save the call type.'
          : 'The call type was saved, but the brain could not be updated yet. It will catch up on the next index.'
    }
  }
  auditLog('brain.reclassified', {
    meetingRef: auditMeetingRef(key),
    outcome: result.changed ? 'rerouted' : 'unchanged',
    from: current?.category ?? null,
    to: parseCallTypeLabel(newType)?.category ?? null,
    source: 'user'
  })
  return {
    ok: true,
    changed: result.changed,
    ...(result.changed && !port.hasUsableProvider(s) ? { deferred: true } : {})
  }
}

const MAX_UNCLASSIFIED_TITLES = 50
const UNCLASSIFIED_READ_CONCURRENCY = 12
const MAX_FIELD_CACHE_ENTRIES = 256

interface CachedMeetingHeader {
  mtimeMs: number
  size: number
  title?: string
  date?: string
}

const unclassifiedHeaderCache = new Map<string, CachedMeetingHeader>()

async function readUnclassifiedHeaderAsync(fullPath: string): Promise<{ title?: string; date?: string }> {
  // Unit-test mocks may provide only readSavedFile without decodeSavedMeetingAsync;
  // reading a missing named export on a Vitest mock throws even under typeof.
  let decodeFn: typeof decodeSavedMeetingAsync | undefined
  try {
    decodeFn = decodeSavedMeetingAsync
  } catch {
    decodeFn = undefined
  }
  if (typeof decodeFn !== 'function') {
    const f = readMeetingFields(readSavedFile(fullPath))
    return { title: f.title, date: f.date }
  }
  const st = await stat(fullPath)
  const hit = unclassifiedHeaderCache.get(fullPath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    unclassifiedHeaderCache.delete(fullPath)
    unclassifiedHeaderCache.set(fullPath, hit)
    return { title: hit.title, date: hit.date }
  }
  const bytes = await readFile(fullPath)
  const decoded = await decodeFn(bytes, false, fullPath)
  const f = decoded.ok ? readMeetingFields(decoded.text) : { title: undefined, date: undefined }
  if (unclassifiedHeaderCache.size >= MAX_FIELD_CACHE_ENTRIES && !unclassifiedHeaderCache.has(fullPath)) {
    const oldest = unclassifiedHeaderCache.keys().next().value
    if (oldest !== undefined) unclassifiedHeaderCache.delete(oldest)
  }
  unclassifiedHeaderCache.set(fullPath, { mtimeMs: st.mtimeMs, size: st.size, title: f.title, date: f.date })
  return { title: f.title, date: f.date }
}

/** File to call type for every meeting the brain has seen, plus a title and date for those that need a call type. */
export async function listCallTypes(s: Settings): Promise<CallTypeListResult> {
  const idx = await readIndexAsync(s)
  const out: CallTypeListResult = {}
  const toResolve: Array<{ file: string; item: CallTypeListResult[string] }> = []
  for (const [file, row] of Object.entries(idx.ingested)) {
    if (!row.callType && !row.needsClassification) continue
    const view: CallTypeView = row.callType
      ? {
          category: row.callType.category,
          ...(row.callType.subtype ? { subtype: row.callType.subtype } : {}),
          source: row.callType.source
        }
      : { category: 'unknown', source: 'model' }
    const needs = row.needsClassification === true
    const item: CallTypeListResult[string] = { ...view, ...(needs ? { needsClassification: true } : {}) }
    if (needs && toResolve.length < MAX_UNCLASSIFIED_TITLES) {
      toResolve.push({ file, item })
    }
    out[file] = item
  }
  if (toResolve.length > 0) {
    const folder = resolveMeetingsFolder(s)
    await mapWithConcurrency(toResolve, UNCLASSIFIED_READ_CONCURRENCY, async ({ file, item }) => {
      try {
        const f = await readUnclassifiedHeaderAsync(join(folder, file))
        if (f.title) item.title = f.title
        if (f.date) item.date = f.date
      } catch {
        /* the row is still listed, just without a title */
      }
    })
  }
  return out
}

/**
 * A meeting was unflagged as confidential. Flagging retracted everything derived from it (S1) and left a skipped row,
 * so unflagging must re-ingest it or it would stay missing from the brain until its transcript next changed.
 */
export async function reingestAfterUnflag(s: Settings, rawFile: string, port: CallTypeIngestPort): Promise<boolean> {
  const key = safeMeetingBasename(rawFile)
  if (!key) return false
  const begun = await callOffConfidentialRetraction(s, key, port.updateIndex)
  await noteFromFiles(s, [key]).catch(() => undefined) // its event shows again, also when nothing reads the meeting
  const row = (await readIndexAsync(s)).ingested[key]
  // Flagging removes the stored extraction. A meeting ingested before the flag keeps its ledger row without a skip
  // reason, so a row with no extraction behind it is stale too.
  const stale =
    begun || (row?.skipped ? row.skipped === 'confidential' : row && !readMeetingExtraction(s, extractionSlug(key)))
  if (!stale) return false
  await port.enqueueIngest(join(resolveMeetingsFolder(s), key), { force: true, reingest: true })
  auditLog('brain.reingested_after_unflag', { meetingRef: auditMeetingRef(key) })
  return true
}

/**
 * Recruiting ingest was switched off (policy `employment: exclude`, D4e). Every stored recruiting extraction is
 * retracted with S1 and its ledger row becomes an `employment_excluded` skip, so nothing re-extracts it until the
 * policy changes again. Returns how many meetings were retracted.
 */
export async function retractAllRecruiting(s: Settings, port: CallTypeIngestPort): Promise<number> {
  let n = 0
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    const callType = x?.call_type
    if (!x || callType?.category !== 'recruiting' || !x.source_file) continue
    const key = meetingKeyOf(x.source_file)
    await retractMeeting(s, key, { reason: 'policy' })
    removeMeetingExtraction(s, slug)
    await port.updateIndex(s, (idx) => {
      idx.ingested[key] = {
        at: Date.now(),
        ok: true,
        skipped: 'employment_excluded',
        callType,
        attempts: 0
      }
      idx.revision += 1
    })
    n += 1
  }
  if (n > 0) auditLog('brain.recruiting_retracted', { count: n, reason: 'policy' })
  return n
}
