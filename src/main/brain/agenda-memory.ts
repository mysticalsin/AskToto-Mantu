/**
 * Past Agenda Memory for Mantu Intelligence & Live Coach.
 *
 * Persists a compact, encrypted, bounded history of past Outlook / Microsoft 365 agenda meetings
 * (attendee names, emails, orgs/domains, exact start/end times, duration, and cross-linked Brain
 * covered topics/summaries) inside `.brain/agenda-memory.json` (same encryption & G19 partition
 * policy as entity files).
 *
 * Low-end hardware budget (4-core / 8 GB RAM):
 * - Hard capped at 500 records / 180 days (~120 KB encrypted JSON on disk).
 * - In-memory O(1) inverted index cached by `(path, mtimeMs, size)` -> < 0.5 ms lookup, zero disk
 *   reads on cache hit, zero SQLite.
 * - Background calendar history sync throttled to <= 1x per 30 min, single-flight, non-blocking.
 *
 * Privacy & governance:
 * - Never stores `private` or `confidential` sensitivity events, cancelled events, or declined invites.
 * - Excludes the events of confidential meetings at read/query time.
 * - Supports full GDPR erasure via `forgetPersonFromAgendaMemory`.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgendaMemoryAttendee, AgendaMemoryRecord, AgendaPersonSummary, MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import type { CalendarEventWithAttendees, CalendarHistory } from '../calendar'
import { orgOfAddress } from '../calendar'
import { mainLog } from '../logger'
import { assertMemoryOpen } from '../memory-partition/memory-access'
import { fetchForAnswer } from '../infra/storage/background-download'
import type { ReadResult } from '../infra/storage/gateway'
import { answersFromMemory } from '../infra/storage/known-files'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { onStorePurge } from '../memory-partition/store-purge'
import { bookedEvent } from '../recording-invite'
import { decodeSavedResult, readSavedFile, resolveMeetingsFolder, writeSaved } from '../transcripts'
import {
  askFiles,
  hiddenBy,
  inDoubt,
  notYetNoted,
  parseNotes,
  withNote,
  withoutNote,
  type ConfidentialNote,
  type SavedMeeting
} from './agenda-confidential'
import {
  cleanField,
  dropRetractedText,
  onlyEvent,
  recordedMarks,
  recordingMark,
  recordingsOf,
  summarizeExtraction,
  type Withdrawal
} from './agenda-covered'
import { forgottenPeople, hashSuppressedToken, UNNAMED_EVENT } from './agenda-forgotten'
import { agendaEventId, eventDay, MAX_SUBJECT_CHARS, shownEvent, stillInCalendar, withRecording } from './agenda-match'
import { normNameKey, tokenize } from './agenda-text'
import { AGENDA_MEMORY_FILE, brainDir, brainRelDir } from './brain-root'

export { AGENDA_MEMORY_FILE }
export const AGENDA_MEMORY_SCHEMA_VERSION = 1

export const MAX_AGENDA_RECORDS = 500
export const MAX_AGENDA_AGE_DAYS = 180
const MAX_ATTENDEES_PER_RECORD = 30
const MAX_LOCATION_CHARS = 80
const SYNC_MIN_INTERVAL_MS = 30 * 60_000
const DAY_MS = 24 * 60 * 60_000

interface AgendaMemoryStore {
  schema_version: number
  updated_at: number
  /** Salted SHA-256 hashes of forgotten names/emails so future calendar syncs never resurrect erased people. */
  suppressed_salt?: string
  suppressed_hashes?: string[]
  /** The confidential recordings, deleted ones too: their events are shown nowhere. */
  confidential: readonly ConfidentialNote[]
  records: AgendaMemoryRecord[]
}

interface PersonIndexStat {
  emails: Set<string>
  lastMetMs: number
  lastMetDate: string
  lastMetTitle: string
  count: number
}

interface AgendaIndexCache {
  mtimeMs: number
  size: number
  records: AgendaMemoryRecord[]
  /** The confidential recordings whose events are left out of `records`. */
  notes: readonly ConfidentialNote[]
  byEmail: Map<string, number[]>
  byName: Map<string, number[]>
  byToken: Map<string, number[]>
  byPersonKey: Map<string, PersonIndexStat>
}

export interface AgendaQueryHit {
  record: AgendaMemoryRecord
  score: number
  /** Single-sentence summary ending with `"Subject" (YYYY-MM-DD)` for Ask + Live Coach `inlineCite`. */
  line: string
}

const indexCache = new Map<string, AgendaIndexCache>()
const INDEX_CACHE_MAX = 8
/** Files seeAgendaMemory has looked at: the running app answers for them from indexCache, without asking the disk. */
const seen = new Set<string>()
/** Moves with every write and removal of ours, so a look that overlapped one is taken again. */
let changes = 0
let writeChain: Promise<void> = Promise.resolve()
const lastSyncByDir = new Map<string, number>()
/** When the calendar last answered. A try that failed says nothing about an event. */
const lastAnswerByDir = new Map<string, number>()
const inflightSyncByDir = new Map<string, Promise<number>>()

function forgetLooks(): void {
  changes += 1
  indexCache.clear()
  seen.clear()
}

onStorePurge(forgetLooks)

export function resetAgendaMemoryCacheForTests(): void {
  forgetLooks()
  lastSyncByDir.clear()
  lastAnswerByDir.clear()
  inflightSyncByDir.clear()
}

function withAgendaWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn)
  writeChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function sanitizeEmail(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined
  const email = raw.trim().toLowerCase()
  if (!email || email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return undefined
  return email
}

/** Why an event does not come in: it is private, or it was cancelled or declined. */
function keptOut(ev: CalendarEventWithAttendees): 'hidden' | 'off' | undefined {
  const sens = typeof ev.sensitivity === 'string' ? ev.sensitivity.toLowerCase() : ''
  if (sens === 'private' || sens === 'confidential') return 'hidden'
  const resp = typeof ev.response === 'string' ? ev.response.toLowerCase() : ''
  return ev.isCancelled === true || resp === 'declined' ? 'off' : undefined
}

function normalizeAttendees(raw: readonly CalendarEventWithAttendees['attendees'][number][]): AgendaMemoryAttendee[] {
  const byKey = new Map<string, AgendaMemoryAttendee>()
  for (const a of raw) {
    if (byKey.size >= MAX_ATTENDEES_PER_RECORD) break
    const email = sanitizeEmail(a.email)
    const name = cleanField(a.name, 80) || undefined
    if (!email && !name) continue
    const org = email ? (orgOfAddress(email) ?? undefined) : undefined
    const roleRaw = typeof a.type === 'string' ? a.type.toLowerCase() : ''
    const role: AgendaMemoryAttendee['role'] =
      roleRaw === 'organizer'
        ? 'organizer'
        : roleRaw === 'required'
          ? 'required'
          : roleRaw === 'optional'
            ? 'optional'
            : 'attendee'
    const dedupeKey = email ?? `name:${normNameKey(name ?? '')}`
    if (!dedupeKey || dedupeKey === 'name:') continue
    const prev = byKey.get(dedupeKey)
    if (!prev) {
      byKey.set(dedupeKey, {
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(org ? { org } : {}),
        role
      })
    } else {
      // Preserve organizer role and fill missing name/email if another entry has it.
      if (!prev.name && name) prev.name = name
      if (!prev.email && email) prev.email = email
      if (!prev.org && org) prev.org = org
      if (role === 'organizer') prev.role = 'organizer'
    }
  }
  return [...byKey.values()]
}

function eventToRecord(ev: CalendarEventWithAttendees): AgendaMemoryRecord | null {
  if (keptOut(ev)) return null
  if (!Number.isFinite(ev.startMs) || !Number.isFinite(ev.endMs) || ev.startMs <= 0) return null
  const subject = cleanField(ev.subject, MAX_SUBJECT_CHARS)
  if (!subject) return null
  const attendees = normalizeAttendees(ev.attendees ?? [])
  const orgSet = new Set<string>()
  const domainSet = new Set<string>()
  for (const att of attendees) {
    if (att.org) orgSet.add(att.org)
    if (att.email) {
      const dom = att.email.split('@')[1]
      if (dom && dom.length <= 120) domainSet.add(dom)
    }
  }
  const startIso = new Date(ev.startMs).toISOString()
  const endMs = ev.endMs >= ev.startMs ? ev.endMs : ev.startMs
  const endIso = new Date(endMs).toISOString()
  const durationMin = Math.max(0, Math.min(24 * 60, Math.round((endMs - ev.startMs) / 60_000)))
  const location = cleanField(ev.location, MAX_LOCATION_CHARS) || undefined
  return {
    id: agendaEventId(ev),
    subject,
    date: eventDay(ev),
    startIso,
    endIso,
    startMs: ev.startMs,
    endMs,
    durationMin,
    ...(ev.allDay ? { allDay: true } : {}),
    ...(ev.online ? { online: true } : {}),
    ...(location ? { location } : {}),
    attendees,
    orgs: [...orgSet].slice(0, 16),
    domains: [...domainSet].slice(0, 20)
  }
}

function agendaFilePath(s: Settings): string {
  return join(brainDir(s), AGENDA_MEMORY_FILE)
}

function parseStore(raw: unknown): AgendaMemoryStore | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Partial<AgendaMemoryStore>
  if (!Array.isArray(obj.records)) return null
  const records = obj.records
    .filter(
      (r): r is AgendaMemoryRecord =>
        !!r &&
        typeof r === 'object' &&
        typeof r.id === 'string' &&
        typeof r.subject === 'string' &&
        typeof r.date === 'string' &&
        typeof r.startMs === 'number' &&
        typeof r.endMs === 'number' &&
        Array.isArray(r.attendees)
    )
    // Earlier versions stored the UTC day, which is one off in the evening and for whole days east of UTC.
    .map((r) => ({ ...r, date: eventDay(r) }))
  const suppressed_hashes = Array.isArray(obj.suppressed_hashes)
    ? obj.suppressed_hashes.filter((h): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)).slice(0, 2000)
    : undefined
  return {
    schema_version: typeof obj.schema_version === 'number' ? obj.schema_version : AGENDA_MEMORY_SCHEMA_VERSION,
    updated_at: typeof obj.updated_at === 'number' ? obj.updated_at : 0,
    ...(typeof obj.suppressed_salt === 'string' && obj.suppressed_salt.length >= 16
      ? { suppressed_salt: obj.suppressed_salt }
      : {}),
    ...(suppressed_hashes?.length ? { suppressed_hashes } : {}),
    confidential: parseNotes(obj.confidential),
    records
  }
}

/** `damaged`: the file was read and holds something else. Without it the disk or the key gave no answer just now. */
type RawStoreReadResult = { ok: true; store: AgendaMemoryStore } | { ok: false; damaged: boolean }

const emptyStore = (): AgendaMemoryStore => ({
  schema_version: AGENDA_MEMORY_SCHEMA_VERSION,
  updated_at: 0,
  confidential: [],
  records: []
})

function readRawStoreStrict(s: Settings): RawStoreReadResult {
  const path = agendaFilePath(s)
  if (!existsSync(path)) return { ok: true, store: emptyStore() }
  let text: string
  try {
    text = readSavedFile(path)
  } catch {
    return { ok: false, damaged: false }
  }
  try {
    const store = parseStore(JSON.parse(text))
    return store ? { ok: true, store } : { ok: false, damaged: true }
  } catch {
    return { ok: false, damaged: true }
  }
}

async function writeRawStore(s: Settings, store: AgendaMemoryStore): Promise<void> {
  assertMemoryOpen()
  const root = brainDir(s)
  if (!existsSync(root)) mkdirSync(root, { recursive: true })
  const path = agendaFilePath(s)
  await writeSaved(path, JSON.stringify(store), !!s.encryptTranscripts, () => assertMemoryOpen())
  changes += 1
  indexCache.delete(path)
  seen.delete(path)
}

function buildIndex(store: AgendaMemoryStore, mtimeMs: number, size: number): AgendaIndexCache {
  const records = store.records.map(shownEvent).filter((rec) => !hiddenBy(rec, store.confidential))
  const byEmail = new Map<string, number[]>()
  const byName = new Map<string, number[]>()
  const byToken = new Map<string, number[]>()
  const byPersonKey = new Map<string, PersonIndexStat>()

  const pushMap = (map: Map<string, number[]>, key: string, idx: number): void => {
    if (!key) return
    let list = map.get(key)
    if (!list) {
      list = [idx]
      map.set(key, list)
      return
    }
    if (list[list.length - 1] !== idx) list.push(idx)
  }

  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    for (const tok of tokenize(rec.subject)) pushMap(byToken, tok, i)
    for (const org of rec.orgs) pushMap(byToken, normNameKey(org), i)
    for (const dom of rec.domains) {
      pushMap(byToken, dom.toLowerCase(), i)
      const root = dom.split('.')[0]?.toLowerCase()
      if (root && root.length >= 3) pushMap(byToken, root, i)
    }
    for (const topic of rec.coveredTopics ?? []) {
      for (const tok of tokenize(topic)) pushMap(byToken, tok, i)
    }
    const seenPersonKeysInRecord = new Set<string>()
    for (const att of rec.attendees) {
      const email = att.email?.toLowerCase()
      const nameKey = att.name ? normNameKey(att.name) : ''
      if (email) {
        pushMap(byEmail, email, i)
        const local = email.split('@')[0]
        if (local) {
          for (const tok of tokenize(local)) pushMap(byToken, tok, i)
        }
      }
      if (nameKey) {
        pushMap(byName, nameKey, i)
        for (const tok of tokenize(nameKey)) pushMap(byToken, tok, i)
      }
      const statKeys = [nameKey, email ?? ''].filter(Boolean)
      for (const sk of statKeys) {
        if (seenPersonKeysInRecord.has(sk)) continue
        seenPersonKeysInRecord.add(sk)
        const prev = byPersonKey.get(sk)
        if (!prev) {
          byPersonKey.set(sk, {
            emails: new Set(email ? [email] : []),
            lastMetMs: rec.startMs,
            lastMetDate: rec.date,
            lastMetTitle: rec.subject,
            count: 1
          })
        } else {
          if (email) prev.emails.add(email)
          prev.count += 1
          if (rec.startMs > prev.lastMetMs) {
            prev.lastMetMs = rec.startMs
            prev.lastMetDate = rec.date
            prev.lastMetTitle = rec.subject
          }
        }
      }
    }
  }

  return { mtimeMs, size, records, notes: store.confidential, byEmail, byName, byToken, byPersonKey }
}

function loadIndexSync(s: Settings): AgendaIndexCache | null {
  // Enforce G19 partition lock on EVERY read path (including in-memory cache hits).
  try {
    assertMemoryOpen()
  } catch {
    return null
  }
  const path = agendaFilePath(s)
  if (answersFromMemory() && seen.has(path)) return indexCache.get(path) ?? null
  let st: { mtimeMs: number; size: number }
  try {
    st = statSync(path)
  } catch {
    indexCache.delete(path)
    return null
  }
  const hit = indexCache.get(path)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit
  const read = readRawStoreStrict(s)
  return read.ok ? keep(path, buildIndex(read.store, st.mtimeMs, st.size)) : null
}

function keep(path: string, built: AgendaIndexCache): AgendaIndexCache {
  if (indexCache.size >= INDEX_CACHE_MAX) {
    indexCache.clear()
    seen.clear()
  }
  indexCache.set(path, built)
  return built
}

/**
 * The same look without holding the main process: await it right before a query or read. No answer from the disk
 * leaves nothing to show. For showing only: writers read the store themselves (readRawStoreStrict). Never rejects.
 */
export async function seeAgendaMemory(s: Settings): Promise<void> {
  try {
    assertMemoryOpen()
    const root = brainRelDir()
    const path = join(brainDir(s, root), AGENDA_MEMORY_FILE)
    const rel = join(root, AGENDA_MEMORY_FILE)
    const gateway = storageAt(resolveMeetingsFolder(s))
    const before = changes
    const found = (await classifyAll(gateway, [rel])).get(rel)
    const file = found && 'version' in found ? found : undefined
    const hit = indexCache.get(path)
    let built = hit && hit.mtimeMs === file?.version.mtimeMs && hit.size === file.version.size ? hit : null
    if (!built && file) {
      const { mtimeMs, size } = file.version
      const use = (read: ReadResult): AgendaIndexCache | null => {
        const decoded = read.status === 'ok' ? decodeSavedResult(read.bytes) : undefined
        const store = decoded?.ok ? parseStore(JSON.parse(decoded.text)) : null
        if (!store) return null
        const index = buildIndex(store, mtimeMs, size)
        return before === changes ? keep(path, index) : index // also when nobody waits for it any more
      }
      const fetched = file.status !== 'ok'
      built = fetched ? await fetchForAnswer(gateway, rel, file.version, use) : use(await gateway.read(rel))
    }
    if (before !== changes) return seeAgendaMemory(s)
    if (built) keep(path, built)
    else indexCache.delete(path)
    seen.add(path)
  } catch {
    /* locked or damaged: the synchronous reader decides, as it did without a look */
  }
}

function pruneAndSort(records: AgendaMemoryRecord[], nowMs: number): AgendaMemoryRecord[] {
  const cutoffMs = nowMs - MAX_AGENDA_AGE_DAYS * DAY_MS
  return records
    .filter((r) => r.startMs >= cutoffMs)
    .sort((a, b) => b.startMs - a.startMs)
    .slice(0, MAX_AGENDA_RECORDS)
}

function mergeRecord(existing: AgendaMemoryRecord, incoming: AgendaMemoryRecord): AgendaMemoryRecord {
  const mergedAttendees = normalizeAttendees([
    ...existing.attendees.map((a) => ({ name: a.name, email: a.email, type: a.role })),
    ...incoming.attendees.map((a) => ({ name: a.name, email: a.email, type: a.role }))
  ])
  const orgs = [...new Set([...existing.orgs, ...incoming.orgs])].slice(0, 16)
  const domains = [...new Set([...existing.domains, ...incoming.domains])].slice(0, 20)
  return {
    ...existing,
    ...incoming,
    attendees: mergedAttendees,
    orgs,
    domains,
    // Preserve cross-linked Brain extraction metadata when calendar re-syncs the same event.
    ...(existing.linkedMeetingFile && !incoming.linkedMeetingFile
      ? { linkedMeetingFile: existing.linkedMeetingFile }
      : {}),
    ...(existing.coveredTopics?.length && !incoming.coveredTopics?.length
      ? { coveredTopics: existing.coveredTopics }
      : {}),
    ...(existing.coveredSummary && !incoming.coveredSummary ? { coveredSummary: existing.coveredSummary } : {})
  }
}

/**
 * Merges calendar events into encrypted `.brain/agenda-memory.json`. `whole` is the time for which they are all there is.
 * Skips private/confidential/cancelled/declined events and enforces the 500-record / 180-day cap.
 */
export async function recordAgendaEvents(
  s: Settings,
  events: readonly CalendarEventWithAttendees[],
  opts?: { nowMs?: number; whole?: { since: number; until: number } }
): Promise<{ saved: number; total: number }> {
  const nowMs = opts?.nowMs ?? Date.now()
  const incoming: AgendaMemoryRecord[] = []
  const out = { hidden: new Set<string>(), off: new Set<string>() }
  for (const ev of events) {
    const why = keptOut(ev)
    if (why) {
      // It may stand there from before.
      if (Number.isFinite(ev.startMs) && ev.startMs > 0 && typeof ev.subject === 'string' && ev.subject.trim()) {
        if (cleanField(ev.subject, MAX_SUBJECT_CHARS)) out[why].add(agendaEventId(ev))
      }
      continue
    }
    const rec = eventToRecord(ev)
    if (rec) incoming.push(rec)
  }
  if (incoming.length + out.hidden.size + out.off.size === 0) {
    const existing = loadIndexSync(s)
    return { saved: 0, total: existing?.records.length ?? 0 }
  }
  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    // Never overwrite existing history when a transient read/decrypt/parse error occurs.
    if (!read.ok) {
      mainLog.warn('[brain] agenda memory unreadable; skipping write to prevent data loss')
      return { saved: 0, total: 0 }
    }
    const store = read.store
    const forgotten = forgottenPeople(store)
    const look = { ...out, held: new Set(incoming.map((rec) => rec.id)), whole: opts?.whole }
    const byId = new Map(stillInCalendar(store.records, look, (id) => !!bookedEvent(id)).map((rec) => [rec.id, rec]))
    for (const rawRec of incoming) {
      // Honor persisted GDPR suppression hashes so re-syncing never resurrects a forgotten person.
      const filteredAttendees = rawRec.attendees.filter((a) => !forgotten?.attendee(a))
      if (rawRec.attendees.length > 0 && filteredAttendees.length === 0) continue
      const rec: AgendaMemoryRecord =
        filteredAttendees.length === rawRec.attendees.length
          ? rawRec
          : {
              ...rawRec,
              attendees: filteredAttendees,
              orgs: [...new Set(filteredAttendees.map((a) => a.org).filter((o): o is string => !!o))].slice(0, 16),
              domains: [
                ...new Set(
                  filteredAttendees
                    .map((a) => a.email?.split('@')[1])
                    .filter((d): d is string => !!d && d.length <= 120)
                )
              ].slice(0, 20)
            }
      const prev = byId.get(rec.id)
      // A title that stands there already was looked at: when it came in, or by the erasure.
      if (prev?.subject !== rec.subject && forgotten?.title(rec.subject)) rec.subject = UNNAMED_EVENT
      byId.set(rec.id, prev ? mergeRecord(prev, rec) : rec)
    }
    const nextRecords = pruneAndSort([...byId.values()], nowMs)
    const oldestMs = nowMs - MAX_AGENDA_AGE_DAYS * DAY_MS
    await writeRawStore(s, {
      ...store,
      schema_version: AGENDA_MEMORY_SCHEMA_VERSION,
      updated_at: nowMs,
      confidential: store.confidential.filter((note) => (note.at ?? nowMs) >= oldestMs),
      records: nextRecords
    })
    return { saved: incoming.length, total: nextRecords.length }
  })
}

/**
 * Puts what a newly read meeting covered on the calendar event it was booked as (`calendar_event` in its file), so Ask and
 * Live Coach know it. A meeting without a booking has only the event an earlier version tied it to, if the times agree.
 * A meeting that is not stored leaves no words, and a confidential one hides its event.
 */
export async function enrichAgendaWithMeetingExtraction(
  s: Settings,
  x: MeetingExtraction,
  saved: SavedMeeting = {}
): Promise<{ linked: boolean }> {
  const file = x?.source_file
  // One that was flagged while it was being read does not say so in the text that reading began with.
  const confidential = saved.confidential || x.retention_skipped === 'confidential'
  // While the company has the brain switched off, nothing comes in. Hiding an event still counts.
  if (!file || x.source_team || (x.retention_skipped === 'brain_disabled' && !confidential)) return { linked: false }
  // The calendar is read every half hour at most, so the event may still be known from the recording only. Once it was
  // read after that, the calendar decides: the event may have become private since.
  const bookedAs = saved.event
  const booked = bookedAs && !confidential ? bookedEvent(bookedAs) : undefined
  if (booked && booked.at > (lastAnswerByDir.get(brainDir(s)) ?? 0)) await recordAgendaEvents(s, [booked.event])
  // The words of an interview stay out of the calendar memory too. That it was recorded still counts.
  const words = x.retention_skipped || x.call_type?.category === 'recruiting' ? null : summarizeExtraction(x)
  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    if (!read.ok) return { linked: false }
    const { records: before, confidential: notes } = read.store
    const target = before.find((rec) =>
      bookedAs ? rec.id === bookedAs : recordingsOf(rec).includes(recordingMark(file))
    )
    const recorded = await recordedMarks(s)
    const updated = target && withRecording(target, file, words, (mark) => recorded.has(mark))
    const next = confidential ? withNote(notes, file, saved) : withoutNote(notes, file)
    if (updated || next !== notes) {
      const records = before.map((rec) => (updated && rec === target ? updated : rec))
      await writeRawStore(s, { ...read.store, updated_at: Date.now(), confidential: next, records })
    }
    return { linked: updated?.linkedMeetingFile === file }
  })
}

/** The clock where the person is, like the day next to it. */
function localTime(ms: number): string {
  const at = new Date(ms)
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

function formatAgendaLine(
  rec: AgendaMemoryRecord,
  personStats: Map<string, PersonIndexStat>,
  opts?: { ownEmails?: ReadonlySet<string> }
): string {
  const safeTitle = rec.subject
    .replace(/["[\]]+/g, '')
    .replace(/[.!?]+\s+/g, '; ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
  const when = rec.allDay
    ? `${rec.date} (all day)`
    : `${rec.date} ${localTime(rec.startMs)}${rec.durationMin > 0 ? ` (${rec.durationMin}m)` : ''}`
  const visibleAttendees = rec.attendees
    .filter((a) => !(a.email && opts?.ownEmails?.has(a.email.toLowerCase())))
    .slice(0, 4)
  const attStr = visibleAttendees
    .map((a) => {
      const key = (a.name ? normNameKey(a.name) : '') || a.email?.toLowerCase() || ''
      const count = key ? (personStats.get(key)?.count ?? 1) : 1
      const countTag = count > 1 ? ` (${count}x)` : ''
      if (a.name && a.email) return `${a.name} <${a.email}>${countTag}`
      return `${a.name || a.email || ''}${countTag}`
    })
    .filter(Boolean)
    .join(', ')
  const coveredRaw = rec.coveredSummary || (rec.coveredTopics?.length ? rec.coveredTopics.join(', ') : '')
  const covered = coveredRaw ? `; covered: ${coveredRaw.replace(/[.!?]+\s+/g, '; ').replace(/[.!?]+$/, '')}` : ''
  const withPart = attStr ? ` with ${attStr}` : ''
  // Trailing `"Subject" (YYYY-MM-DD)` matches `coach-brain-context.ts:inlineCite` verbatim!
  return `Past agenda meeting ${when}${withPart}${covered} ("${safeTitle || 'Calendar Meeting'}" (${rec.date})).`
}

/**
 * O(1) inverted-index query over encrypted past agenda memory (< 0.5 ms on cache hit).
 * Matches emails, full names, name tokens, orgs, domains, and subject/topic tokens.
 */
export function queryAgendaMemory(
  s: Settings,
  queryText: string,
  opts?: {
    confidential?: ReadonlySet<string>
    maxResults?: number
    ownEmails?: ReadonlySet<string>
    nowMs?: number
  }
): AgendaQueryHit[] {
  const trimmed = queryText.trim()
  if (!trimmed) return []
  const idx = loadIndexSync(s)
  if (!idx || idx.records.length === 0) return []
  const maxResults = opts?.maxResults ?? 4
  const nowMs = opts?.nowMs ?? Date.now()

  const scores = new Map<number, number>()
  const addScore = (recIdx: number, delta: number): void => {
    scores.set(recIdx, (scores.get(recIdx) ?? 0) + delta)
  }

  // 1. Exact email mentions in query (matched strictly by email so querying personA@acme.com
  // never returns unrelated meetings for personB@acme.com or leaks domain/TLD tokens into text search).
  const emailRegex = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi
  const emailMatches = (trimmed.match(emailRegex) ?? []).map((e) => e.toLowerCase())
  for (const em of emailMatches) {
    for (const rIdx of idx.byEmail.get(em) ?? []) addScore(rIdx, 14)
  }
  const textWithoutEmails = emailMatches.length > 0 ? trimmed.replace(emailRegex, ' ').trim() : trimmed

  // 2. Full-name substring match against known attendee names (fast bounded check over tokens -> candidate records)
  const normQuery = ` ${normNameKey(textWithoutEmails)} `
  const queryTokens = [...new Set(tokenize(textWithoutEmails))]
  const candidateIdxs = new Set<number>()
  for (const tok of queryTokens) {
    const list = idx.byToken.get(tok)
    if (!list) continue
    for (const rIdx of list) {
      candidateIdxs.add(rIdx)
      addScore(rIdx, 3)
    }
  }
  for (const rIdx of candidateIdxs) {
    const rec = idx.records[rIdx]
    for (const att of rec.attendees) {
      if (!att.name) continue
      const nk = normNameKey(att.name)
      if (nk.length >= 4 && normQuery.includes(` ${nk} `)) addScore(rIdx, 10)
    }
    for (const org of rec.orgs) {
      const ok = normNameKey(org)
      if (ok.length >= 3 && normQuery.includes(` ${ok} `)) addScore(rIdx, 6)
    }
  }
  // Direct single-name / exact name lookup (e.g. query is just "Sarah Chen")
  const directName = normNameKey(textWithoutEmails)
  if (directName) {
    for (const rIdx of idx.byName.get(directName) ?? []) addScore(rIdx, 12)
  }

  if (scores.size === 0) return []

  const also = notYetNoted(opts?.confidential, idx.notes)
  const ranked: Array<{ idx: number; score: number }> = []
  for (const [rIdx, baseScore] of scores) {
    const rec = idx.records[rIdx]
    if (!rec || hiddenBy(rec, also)) continue
    const ageDays = Math.max(0, (nowMs - rec.startMs) / DAY_MS)
    const recencyBoost = Math.max(0, 3 - ageDays / 45)
    const richBoost = rec.coveredSummary || rec.coveredTopics?.length ? 1.5 : 0
    ranked.push({ idx: rIdx, score: baseScore + recencyBoost + richBoost })
  }
  ranked.sort((a, b) => b.score - a.score || idx.records[b.idx].startMs - idx.records[a.idx].startMs)

  // Compute visible (Nx) counts strictly over non-confidential records so confidential meetings never leak into counts.
  const visiblePersonCounts = also.length
    ? (() => {
        const counts = new Map<string, PersonIndexStat>()
        for (const rec of idx.records) {
          if (hiddenBy(rec, also)) continue
          const seen = new Set<string>()
          for (const att of rec.attendees) {
            const keys = [att.name ? normNameKey(att.name) : '', att.email?.toLowerCase() ?? ''].filter(Boolean)
            for (const k of keys) {
              if (seen.has(k)) continue
              seen.add(k)
              const prev = counts.get(k)
              if (!prev) {
                counts.set(k, {
                  emails: new Set(att.email ? [att.email] : []),
                  lastMetMs: rec.startMs,
                  lastMetDate: rec.date,
                  lastMetTitle: rec.subject,
                  count: 1
                })
              } else {
                prev.count += 1
              }
            }
          }
        }
        return counts
      })()
    : idx.byPersonKey

  return ranked.slice(0, maxResults).map(({ idx: rIdx, score }) => {
    const record = idx.records[rIdx]
    return {
      record,
      score,
      line: formatAgendaLine(record, visiblePersonCounts, { ownEmails: opts?.ownEmails })
    }
  })
}

/** Reads all non-confidential stored past agenda records (newest-first, bounded <= 500). */
export function readAgendaMemory(
  s: Settings,
  opts?: { confidential?: ReadonlySet<string>; limit?: number }
): AgendaMemoryRecord[] {
  const idx = loadIndexSync(s)
  if (!idx) return []
  const also = notYetNoted(opts?.confidential, idx.notes)
  const filtered = idx.records.filter((r) => !hiddenBy(r, also))
  return opts?.limit ? filtered.slice(0, opts.limit) : filtered
}

/** Returns fast per-person email + last-met + count map keyed by normalized lowercase name. */
export function readAgendaPeopleSummary(
  s: Settings,
  opts?: { confidential?: ReadonlySet<string> }
): Record<string, AgendaPersonSummary> {
  const records = readAgendaMemory(s, { confidential: opts?.confidential })
  if (records.length === 0) return {}
  const map = new Map<
    string,
    { emails: Set<string>; lastMetMs: number; lastMetDate: string; lastMetTitle: string; count: number }
  >()
  for (const rec of records) {
    const seen = new Set<string>()
    for (const att of rec.attendees) {
      const key = att.name ? normNameKey(att.name) : ''
      if (!key || seen.has(key)) continue
      seen.add(key)
      const prev = map.get(key)
      if (!prev) {
        map.set(key, {
          emails: new Set(att.email ? [att.email] : []),
          lastMetMs: rec.startMs,
          lastMetDate: rec.date,
          lastMetTitle: rec.subject,
          count: 1
        })
      } else {
        if (att.email) prev.emails.add(att.email)
        prev.count += 1
        if (rec.startMs > prev.lastMetMs) {
          prev.lastMetMs = rec.startMs
          prev.lastMetDate = rec.date
          prev.lastMetTitle = rec.subject
        }
      }
    }
  }
  const out: Record<string, AgendaPersonSummary> = {}
  for (const [k, v] of map) {
    out[k] = {
      emails: [...v.emails].slice(0, 4),
      lastMetDate: v.lastMetDate,
      lastMetTitle: v.lastMetTitle,
      meetingCount: v.count
    }
  }
  return out
}

/**
 * GDPR erasure hook called by `forgetPerson`: removes matching attendee entries (name or email)
 * and scrubs matching references from agenda-memory.json.
 */
export async function forgetPersonFromAgendaMemory(
  s: Settings,
  forms: readonly string[]
): Promise<{ scrubbedRecords: number; removedAttendees: number }> {
  const nameNeedles = new Set<string>()
  const emailNeedles = new Set<string>()
  for (const f of forms) {
    const em = sanitizeEmail(f)
    if (em) {
      emailNeedles.add(em)
      continue
    }
    const n = normNameKey(f)
    if (n.length >= 2) nameNeedles.add(n)
  }
  if (nameNeedles.size === 0 && emailNeedles.size === 0) return { scrubbedRecords: 0, removedAttendees: 0 }

  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    if (!read.ok) {
      throw new Error('Agenda memory is unreadable; cannot guarantee erasure.')
    }
    const store = read.store
    const salt = store.suppressed_salt ?? randomBytes(16).toString('hex')
    const suppressedSet = new Set(store.suppressed_hashes ?? [])

    const matchesNeedle = (att: AgendaMemoryAttendee): boolean => {
      if (att.email && emailNeedles.has(att.email.toLowerCase())) return true
      if (att.name) {
        const nk = normNameKey(att.name)
        if (nk && nameNeedles.has(nk)) return true
      }
      // Match email local-part only against multi-word full names (e.g. "sarah chen" -> "sarah.chen@...")
      // to avoid over-matching unrelated colleagues sharing a single first name.
      if (att.email) {
        const local = normNameKey(att.email.split('@')[0] ?? '')
        if (local.includes(' ') && nameNeedles.has(local)) return true
      }
      return false
    }

    // Two-pass discovery: collect exact emails bound to matching attendee names so email-only
    // appearances in other meetings and future syncs are erased too.
    for (const rec of store.records) {
      for (const att of rec.attendees) {
        if (att.email && matchesNeedle(att)) emailNeedles.add(att.email.toLowerCase())
      }
    }

    // Persist salted SHA-256 hashes of all forgotten names + discovered emails so future calendar syncs never resurrect them.
    for (const n of nameNeedles) suppressedSet.add(hashSuppressedToken(salt, n))
    for (const em of emailNeedles) suppressedSet.add(hashSuppressedToken(salt, em))

    const textMatchesNeedle = (text: string): boolean => {
      const lower = text.toLowerCase()
      for (const em of emailNeedles) {
        if (lower.includes(em)) return true
      }
      const hay = ` ${normNameKey(text)} `
      for (const n of nameNeedles) {
        if (n.length >= 4 && hay.includes(` ${n} `)) return true
      }
      return false
    }

    let scrubbedRecords = 0
    let removedAttendees = 0
    const nextRecords: AgendaMemoryRecord[] = []

    for (const rec of store.records) {
      const keptAttendees = rec.attendees.filter((a) => !matchesNeedle(a))
      const removedHere = rec.attendees.length - keptAttendees.length
      const summaryHit = !!(rec.coveredSummary && textMatchesNeedle(rec.coveredSummary))
      const subjectHit = textMatchesNeedle(rec.subject)
      const keptTopics = rec.coveredTopics?.filter((t) => !textMatchesNeedle(t))
      const topicsHit = !!(rec.coveredTopics && keptTopics && keptTopics.length !== rec.coveredTopics.length)
      if (removedHere === 0 && !summaryHit && !subjectHit && !topicsHit) {
        nextRecords.push(rec)
        continue
      }
      scrubbedRecords += 1
      removedAttendees += removedHere
      // Drop 1:1 records whose only attendee was the forgotten person and whose subject named them.
      if (keptAttendees.length === 0 && subjectHit) continue
      const orgs = [...new Set(keptAttendees.map((a) => a.org).filter((o): o is string => !!o))].slice(0, 16)
      const domains = [
        ...new Set(keptAttendees.map((a) => a.email?.split('@')[1]).filter((d): d is string => !!d && d.length <= 120))
      ].slice(0, 20)
      nextRecords.push({
        ...rec,
        subject: subjectHit ? UNNAMED_EVENT : rec.subject,
        attendees: keptAttendees,
        orgs,
        domains,
        ...(summaryHit ? { coveredSummary: undefined } : {}),
        ...(topicsHit ? { coveredTopics: keptTopics?.length ? keptTopics : undefined } : {})
      })
    }

    await writeRawStore(s, {
      ...store,
      schema_version: AGENDA_MEMORY_SCHEMA_VERSION,
      updated_at: Date.now(),
      suppressed_salt: salt,
      suppressed_hashes: [...suppressedSet].slice(0, 2000),
      records: nextRecords
    })
    return { scrubbedRecords, removedAttendees }
  })
}

/**
 * Before the wipe of a rebuild, which leaves this file. Reading a meeting again brings its words back, so they go first,
 * and no copy made on the way holds them. What comes from no meeting stays: the events, who was forgotten, and which
 * recordings are confidential. A damaged file starts empty. False when the disk gives no answer just now.
 */
export async function keepOnlyTheCalendar(s: Settings): Promise<boolean> {
  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    if (!read.ok && !read.damaged) return false
    if (read.ok && read.store.records.length === 0) return true
    const store = read.ok ? read.store : emptyStore()
    return writeRawStore(s, { ...store, records: store.records.map(onlyEvent) }).then(
      () => true,
      () => false
    )
  })
}

/** Retraction hook (retract-copies.ts). Throws when the store cannot be read, so the copy is reported. */
export async function retractFromAgendaMemory(
  s: Settings,
  file: string,
  why: Withdrawal = 'gone',
  saved?: SavedMeeting
): Promise<number> {
  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    if (!read.ok) throw new Error('Agenda memory is unreadable.')
    const { records, dropped } = await dropRetractedText(s, read.store.records, file, why)
    // The flag may have been taken off again since: its file decides, when it gives an answer.
    const hide = why === 'confidential' && saved?.confidential !== false
    const notes = hide ? withNote(read.store.confidential, file, saved) : read.store.confidential
    if (dropped > 0 || notes !== read.store.confidential)
      await writeRawStore(s, { ...read.store, updated_at: Date.now(), confidential: notes, records })
    return dropped
  })
}

/** Makes the notes follow their files. Read under the lock: a flag is written before its note, so the last one wins. */
export async function noteFromFiles(s: Settings, files: readonly string[], when?: 'before deletion'): Promise<void> {
  if (files.length === 0) return
  return withAgendaWriteLock(async () => {
    const read = readRawStoreStrict(s)
    if (!read.ok) return
    const confidential = await askFiles(s, read.store.confidential, files, when)
    if (confidential !== read.store.confidential) await writeRawStore(s, { ...read.store, confidential })
  })
}

/**
 * Throttled, single-flight background sync of past Outlook / M365 agenda events into encrypted
 * `.brain/agenda-memory.json`. Runs at most once every 30 minutes per partition, never blocks UI.
 */
export function syncAgendaMemoryIfDue(
  s: Settings,
  fetchHistory: () => Promise<CalendarHistory | null>,
  opts?: { force?: boolean; nowMs?: number }
): Promise<number> {
  const nowMs = opts?.nowMs ?? Date.now()
  let dir: string
  try {
    dir = brainDir(s)
  } catch {
    return Promise.resolve(0)
  }
  const inflight = inflightSyncByDir.get(dir)
  if (inflight) return inflight
  const last = lastSyncByDir.get(dir) ?? 0
  if (!opts?.force && nowMs - last < SYNC_MIN_INTERVAL_MS) return Promise.resolve(0)

  const run = (async () => {
    try {
      const whole = await fetchHistory()
      const res = whole?.events.length ? await recordAgendaEvents(s, whole.events, { nowMs, whole }) : undefined
      lastSyncByDir.set(dir, nowMs)
      if (whole) lastAnswerByDir.set(dir, nowMs)
      if (res) mainLog.info('[brain] agenda memory synced', { saved: res.saved, total: res.total })
      await seeAgendaMemory(s)
      const held = loadIndexSync(s)
      if (held) await noteFromFiles(s, await inDoubt(s, held.notes, nowMs - MAX_AGENDA_AGE_DAYS * DAY_MS))
      return res?.saved ?? 0
    } catch (err) {
      mainLog.warn(`[brain] agenda memory sync skipped: ${err instanceof Error ? err.name : typeof err}`)
      return 0
    } finally {
      inflightSyncByDir.delete(dir)
    }
  })()

  inflightSyncByDir.set(dir, run)
  return run
}
