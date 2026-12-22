/**
 * Repairs for stores written by earlier builds, run once per launch in the background. Each one is idempotent:
 *  - saved asks and memory notes that were read as meetings are removed with everything derived from them;
 *  - meetings whose keyword fallback was recorded as done are queued for a model again;
 *  - two records of one company become one.
 */
import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { AccountEntity, MeetingExtraction } from '@shared/brain'
import { mainLog } from '../logger'
import { resolveMeetingsFolder } from '../transcripts'
import { currentPartitionId } from '../memory-partition/memory-access'
import { APP_NOTE_FILE, extractionSlug, readSourceText } from './inputs'
import { exciseDeletedMeeting, updateIndex } from './ingest'
import { extractMeetingDeterministically } from './deterministic-extraction'
import { draftRecord } from './ledger-state'
import { companyKey } from './company-name'
import { mergeEntities, readCorrectionsJournal } from './corrections'
import {
  indexUnavailableAsync,
  listEntities,
  loadMeetingExtraction,
  readAccount,
  readIndex,
  readJson,
  writeJson
} from './store'

export async function removeAppNotes(s: Settings): Promise<{ removed: number }> {
  const notes = Object.keys(readIndex(s).ingested).filter((key) => APP_NOTE_FILE.test(basename(key)))
  for (const key of notes) await exciseDeletedMeeting(s, key)
  return { removed: notes.length }
}

const REQUEUE_MARKER = 'fallback-requeue.json'

/** Whether a stored extraction is the keyword fallback's own output (the merge only ever drops items from it). */
function isFallbackResult(stored: MeetingExtraction, fallback: MeetingExtraction): boolean {
  const statements = new Set(fallback.signals.map((x) => x.statement))
  const promises = new Set(fallback.commitments.map((c) => c.text))
  return (
    stored.title24 === fallback.title24 &&
    stored.sentiment === fallback.sentiment &&
    JSON.stringify(stored.topics) === JSON.stringify(fallback.topics) &&
    stored.signals.every((x) => statements.has(x.statement)) &&
    stored.commitments.every((c) => promises.has(c.text)) &&
    (stored.call_type?.confidence === 0.7 || stored.signals.length + stored.commitments.length > 0)
  )
}

/** Cheap test on the stored file alone, so most meetings are never re-read: the fallback never produces these. */
const couldBeFallback = (x: MeetingExtraction): boolean =>
  !x.numeric_facts.length &&
  !x.feedback.length &&
  !x.missed_signals.length &&
  !x.deal?.amount &&
  !x.deal?.close_date &&
  !x.deal?.win_likelihood_band &&
  x.people.every((p) => !p.role)

export async function requeueKeywordDrafts(s: Settings): Promise<{ requeued: number }> {
  if (readJson(s, REQUEUE_MARKER, (v) => v)) return { requeued: 0 }
  const found = new Map<string, { sourceVersion?: string; sourceDigest: string; sourceRootId: string }>()
  let unchecked = 0
  for (const [key, record] of Object.entries(readIndex(s).ingested)) {
    // The fallback only ever ran on the user's own meetings, never on team folders.
    if (!record.ok || record.skipped || key.includes('/')) continue
    const stored = await loadMeetingExtraction(s, extractionSlug(key))
    if (!stored || !couldBeFallback(stored)) continue
    const file = join(resolveMeetingsFolder(s), key)
    const source = await readSourceText(file)
    if (source.status === 'missing') continue
    const { sourceDigest, sourceRootId, version } = source.status === 'ok' ? source.observation : {}
    if (source.status !== 'ok' || !sourceDigest || !sourceRootId) {
      unchecked += 1
      continue
    }
    // Changed text is read again by the normal drift check.
    if (record.sourceDigest && record.sourceDigest !== sourceDigest) continue
    if (isFallbackResult(stored, extractMeetingDeterministically(source.text, file))) {
      found.set(key, { ...(version ? { sourceVersion: version } : {}), sourceDigest, sourceRootId })
    }
  }
  // One write for the whole store, however many meetings it holds.
  if (found.size) {
    await updateIndex(s, (idx) => {
      for (const [key, source] of found) idx.ingested[key] = draftRecord(undefined, source)
      idx.backfillRequested = true
      idx.revision += 1
    })
  }
  // A meeting that is not on this device yet is checked again at the next launch.
  if (!unchecked) await writeJson(s, REQUEUE_MARKER, { done: true })
  return { requeued: found.size }
}

export async function mergeDuplicateCompanies(s: Settings): Promise<{ merged: number }> {
  const journal = readCorrectionsJournal(s)
  const renamed = new Set<string>()
  const undone = new Set(journal.flatMap((e) => (e.kind === 'entity_unmerge' ? [e.payload.targetSeq] : [])))
  const separated = new Set<string>()
  const pair = (a: string, b: string): string => [a, b].sort().join('|')
  for (const e of journal) {
    if (e.kind === 'entity_rename' && e.payload.kind === 'account') renamed.add(e.payload.id)
    if (e.kind === 'entity_merge' && e.payload.kind === 'account' && undone.has(e.seq)) {
      separated.add(pair(e.payload.fromId, e.payload.intoId))
    }
  }
  const groups = new Map<string, Array<{ id: string; account: AccountEntity }>>()
  for (const id of listEntities(s, 'account')) {
    const account = readAccount(s, id)
    if (!account) continue
    const key = companyKey(account.name)
    groups.set(key, [...(groups.get(key) ?? []), { id, account }])
  }
  let merged = 0
  for (const group of groups.values()) {
    // Two names a human chose are two companies until the human says otherwise.
    if (group.length < 2 || group.filter((g) => renamed.has(g.id)).length > 1) continue
    // The record that stays: the one a human named, then a marked one, then the longest name.
    group.sort(
      (a, b) =>
        Number(renamed.has(b.id)) - Number(renamed.has(a.id)) ||
        Number(b.account.strategic) - Number(a.account.strategic) ||
        b.account.name.length - a.account.name.length ||
        a.id.localeCompare(b.id)
    )
    const [into, ...rest] = group
    for (const from of rest) {
      if (separated.has(pair(from.id, into!.id))) continue
      // The same journaled merge a user makes by hand: it keeps all evidence and can be undone.
      const result = await mergeEntities(s, { kind: 'account', fromId: from.id, intoId: into!.id })
      if (result.ok) merged += 1
      else mainLog.warn(`[brain] two records of one company could not be merged: ${result.error}`)
    }
  }
  return { merged }
}

export async function runBrainRepairs(s: Settings): Promise<void> {
  if (!currentPartitionId() || (await indexUnavailableAsync(s))) return
  for (const repair of [removeAppNotes, requeueKeywordDrafts, mergeDuplicateCompanies]) {
    await repair(s).catch((e) =>
      mainLog.warn(`[brain] ${repair.name} failed:`, e instanceof Error ? e.message : String(e))
    )
  }
}
