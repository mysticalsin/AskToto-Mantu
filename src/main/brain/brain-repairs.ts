/**
 * One-time cleanups of what older versions stored. They run after start, in small batches with a pause between them,
 * and are safe to stop and resume: a row changes only when its removal reported complete.
 */
import { basename, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import type { Settings } from '@shared/ipc'
import type { MeetingExtraction } from '@shared/brain'
import { mainLog } from '../logger'
import { currentPartitionId } from '../memory-partition/memory-access'
import { resolveMeetingsFolder } from '../infra/storage/paths'
import { readCorrectionsJournal, readCorrectionsJournalSafe } from './corrections'
import { extractMeetingDeterministically } from './deterministic-extraction'
import { APP_NOTE_FILE, extractionSlug, readSourceText } from './inputs'
import { updateIndex } from './ingest'
import { waitingRecord } from './ledger-state'
import { retractMeetings } from './retract-meeting'
import {
  indexUnavailableAsync,
  loadMeetingExtraction,
  readIndex,
  readJson,
  removeMeetingExtraction,
  writeJson
} from './store'

const BATCH = 10
const START_DELAY_MS = 30_000
const STATE = 'fallback-cleanup.json'

interface State {
  done: boolean
  /** The batch being removed, so a stop halfway through it is finished at the next start. */
  batch: string[]
}

/** Retracts `keys` batch by batch; `rows` then updates the ledger for the ones that completed. */
async function inBatches(
  s: Settings,
  keys: readonly string[],
  pauseMs: number,
  step: {
    reason: 'delete' | 'reclassify'
    keep?: ReadonlySet<string>
    starting?: (batch: string[]) => Promise<void>
    rows: (done: ReadonlySet<string>) => Promise<void>
  }
): Promise<number> {
  let left = 0
  for (let i = 0; i < keys.length; i += BATCH) {
    if (i) await pause(pauseMs)
    const batch = keys.slice(i, i + BATCH)
    await step.starting?.(batch)
    const done = new Set<string>()
    const settle = (file: string): void => {
      removeMeetingExtraction(s, extractionSlug(file))
      done.add(file)
    }
    await retractMeetings(s, batch, step.reason, settle, step.keep)
    await step.rows(done)
    left += batch.length - done.size
  }
  return left
}

async function removeAppNotes(s: Settings, pauseMs: number): Promise<void> {
  const notes = Object.keys(readIndex(s).ingested).filter((key) => APP_NOTE_FILE.test(basename(key)))
  await inBatches(s, notes, pauseMs, {
    reason: 'delete',
    rows: (done) =>
      updateIndex(s, (idx) => {
        for (const key of done) delete idx.ingested[key]
        idx.revision += 1
      })
  })
}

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

async function findFallbackRecords(s: Settings): Promise<{ found: string[]; unchecked: number }> {
  const found: string[] = []
  let unchecked = 0
  for (const [key, record] of Object.entries(readIndex(s).ingested)) {
    // The fallback only ever ran on the user's own meetings, never on team folders.
    if (!record.ok || key.includes('/')) continue
    const stored = await loadMeetingExtraction(s, extractionSlug(key))
    if (!stored || !couldBeFallback(stored)) continue
    const file = join(resolveMeetingsFolder(s), key)
    const source = await readSourceText(file)
    if (source.status === 'missing') continue
    if (source.status !== 'ok') {
      unchecked += 1
      continue
    }
    // Changed text cannot be compared; the normal drift check reads it again.
    if (record.sourceDigest && record.sourceDigest !== source.observation.sourceDigest) continue
    if (isFallbackResult(stored, extractMeetingDeterministically(source.text, file))) found.push(key)
  }
  return { found, unchecked }
}

async function removeFallbackRecords(s: Settings, pauseMs: number): Promise<void> {
  const state = readJson<State>(s, STATE, (v) => v as State) ?? { done: false, batch: [] }
  // Without the correction journal it is not known which names a person typed: nothing is removed yet.
  if (state.done || !(await readCorrectionsJournalSafe(s)).ok) return
  const { found, unchecked } = await findFallbackRecords(s)
  const left = await inBatches(s, [...new Set([...state.batch, ...found])], pauseMs, {
    reason: 'reclassify',
    // A name a person typed is theirs, even on a company or person only a guess had found.
    keep: new Set(
      readCorrectionsJournal(s).flatMap((e) => (e.kind === 'entity_rename' ? [`${e.payload.kind}:${e.payload.id}`] : []))
    ),
    starting: (batch) => writeJson(s, STATE, { done: false, batch }),
    rows: (done) =>
      updateIndex(s, (idx) => {
        for (const key of done) {
          const record = idx.ingested[key]
          // A meeting the retention rules already skipped stays skipped.
          if (record && !record.skipped) idx.ingested[key] = waitingRecord(record.sourceVersion)
        }
        idx.backfillRequested = true
        idx.revision += 1
      })
  })
  // A meeting not on this device, or a removal that could not finish, is tried again at the next launch.
  await writeJson(s, STATE, { done: !unchecked && !left, batch: [] })
}

export async function runBrainRepairs(s: Settings, options: { pauseMs?: number } = {}): Promise<void> {
  const pauseMs = options.pauseMs ?? 2000
  if (pauseMs) await pause(START_DELAY_MS)
  if (!currentPartitionId() || (await indexUnavailableAsync(s))) return
  for (const [name, repair] of [
    ['app notes', removeAppNotes],
    ['keyword guesses', removeFallbackRecords]
  ] as const) {
    await repair(s, pauseMs).catch((e) =>
      mainLog.warn(`[brain] cleanup of ${name} did not finish: ${e instanceof Error ? e.message : e}`)
    )
  }
}
