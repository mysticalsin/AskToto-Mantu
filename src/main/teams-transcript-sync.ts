import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type {
  SaveMeeting,
  Settings,
  TeamsTranscriptPullItem,
  TeamsTranscriptPullResult,
  TranscriptLine
} from '@shared/ipc'
import { parseTeamsVtt, type VttEntry } from '@shared/transcript-align'
import { authStatus, getGraphTokenOutcome } from './auth'
import type { GraphTokenOutcome } from './auth-graph-token-outcome'
import { enqueueIngest } from './brain/ingest'
import { writeJsonAtomic } from './features/connectors/account-store'
import { auditLog, mainLog } from './logger'
import { resolveMemoryAccess } from './memory-partition/memory-access'
import { localMark } from './memory-partition/item-owner'
import { getSettings } from './store'
import {
  appQuitting,
  cueAnchorMs,
  GRAPH,
  graphErrorCode,
  graphFetch,
  graphList,
  type GraphRequest,
  graphUtcMs,
  matchTranscripts,
  type Span,
  type TranscriptRef
} from './teams-transcript-graph'
import { saveMeeting } from './transcripts'

const CALENDAR_SCOPES = ['Calendars.Read']
const TRANSCRIPT_SCOPES = ['OnlineMeetings.Read', 'OnlineMeetingTranscript.Read.All']
const DEFAULT_DAYS = 30
const MAX_DAYS = 90
const PAGE_SIZE = 100
const REQUEST_TIMEOUT_MS = 20_000
/** One list per account: what one account pulled is still news to another. */
const syncStoreFile = (): string => `teams-transcripts-synced${localMark()}.json`
const SYNC_STORE_CAP = 1000
const SYNC_STORE_MAX_BYTES = 128 * 1024
const HASH_RE = /^[a-f0-9]{64}$/

interface CalendarEventRow {
  subject?: string
  isCancelled?: boolean
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
}

interface SyncedRow {
  id: string
  at: number
}

export interface TeamsTranscriptSyncDeps {
  now: () => number
  getTokenOutcome: (scopes: string[]) => Promise<GraphTokenOutcome>
  getUserIdentity: () => { name?: string; email?: string }
  getSettings: () => Settings
  saveMeeting: (settings: Settings, meeting: SaveMeeting) => Promise<string>
  enqueueIngest: (filePath: string) => void
  fetch: typeof fetch
  storeDir: () => string
  log: (message: string) => void
}

function defaultStoreDir(): string {
  const { app } = require('electron') as typeof import('electron')
  return app.getPath('userData')
}

const defaultDeps: TeamsTranscriptSyncDeps = {
  now: () => Date.now(),
  getTokenOutcome: (scopes) => getGraphTokenOutcome(scopes),
  getUserIdentity: () => {
    const s = authStatus()
    return { name: s.name, email: s.email }
  },
  getSettings: () => getSettings(),
  saveMeeting: (settings, meeting) => saveMeeting(settings, meeting),
  enqueueIngest: (filePath) => {
    void enqueueIngest(filePath, { force: true, reingest: true })
  },
  fetch: (input, init) => fetch(input, init),
  storeDir: defaultStoreDir,
  log: (message) => mainLog.info(message)
}

function hashKey(meetingId: string, transcriptId: string): string {
  return createHash('sha256').update(`${meetingId}:${transcriptId}`).digest('hex')
}

function odataQuote(value: string): string {
  return value.replace(/'/g, "''")
}

function normalizeName(value: string | undefined): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isCurrentUserSpeaker(speaker: string, identity: { name?: string; email?: string }): boolean {
  const normSpeaker = normalizeName(speaker)
  if (!normSpeaker) return false
  const normName = normalizeName(identity.name)
  if (normName && normSpeaker === normName) return true
  const localPart = identity.email ? normalizeName(identity.email.split('@')[0]?.replace(/[._-]+/g, ' ')) : ''
  if (localPart && normSpeaker === localPart) return true
  return false
}

async function loadSynced(path: string): Promise<SyncedRow[]> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > SYNC_STORE_MAX_BYTES) return []
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (row): row is SyncedRow =>
        !!row &&
        typeof row === 'object' &&
        typeof (row as SyncedRow).id === 'string' &&
        HASH_RE.test((row as SyncedRow).id) &&
        typeof (row as SyncedRow).at === 'number' &&
        Number.isFinite((row as SyncedRow).at)
    )
  } catch {
    return []
  }
}

async function saveSynced(path: string, rows: SyncedRow[]): Promise<void> {
  const trimmed = rows.length > SYNC_STORE_CAP ? rows.slice(rows.length - SYNC_STORE_CAP) : rows
  await writeJsonAtomic(path, trimmed)
}

const graphRequest = (
  deps: TeamsTranscriptSyncDeps,
  headers: Record<string, string>,
  stopped: () => boolean
): GraphRequest => ({
  send: deps.fetch,
  headers,
  signal: () => AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  stopped
})

async function fetchCalendarTeamsEvents(
  deps: TeamsTranscriptSyncDeps,
  token: string,
  days: number,
  stopped: () => boolean
): Promise<{ ok: true; events: CalendarEventRow[]; truncated: boolean } | { ok: false; status: number }> {
  const now = deps.now()
  const start = new Date(now - days * 24 * 60 * 60_000).toISOString()
  const end = new Date(now + 15 * 60_000).toISOString()
  const url =
    `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
    `&$select=subject,start,end,isCancelled,onlineMeeting&$orderby=start/dateTime desc&$top=${PAGE_SIZE}`
  const listed = await graphList<CalendarEventRow>(
    graphRequest(deps, { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' }, stopped),
    url
  )
  return listed.ok ? { ok: true, events: listed.value, truncated: listed.truncated } : listed
}

interface Occurrence extends Span {
  subject?: string
}

/** The occurrences of each online meeting with at least one finished. A series has one join link for all its dates. */
function occurrencesByMeeting(events: CalendarEventRow[], now: number): Map<string, Occurrence[]> {
  const series = new Map<string, Occurrence[]>()
  for (const ev of events) {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) continue
    const startMs = graphUtcMs(ev.start?.dateTime)
    const endMs = graphUtcMs(ev.end?.dateTime)
    // A running occurrence stays a candidate, or its transcript would be given to the date before it.
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue
    const list = series.get(joinUrl) ?? []
    list.push({ startMs, endMs, subject: ev.subject })
    series.set(joinUrl, list)
  }
  for (const [joinUrl, list] of series) {
    if (!list.some((occurrence) => occurrence.endMs <= now)) series.delete(joinUrl)
  }
  return series
}

/** Why something was not read: refused to this person or tenant, Graph still throttling, or anything else. */
type Refusal = 'no-access' | 'disabled' | 'busy' | 'failed'
const refusal = (status: number, code?: string): Refusal => {
  if (code === 'GraphAccessToTranscriptsDisabled') return 'disabled'
  if (status === 401 || status === 403) return 'no-access'
  return status === 429 || status === 503 ? 'busy' : 'failed'
}
/** Refusals that would repeat for every other request, so the pull ends there. */
const endsPull = (reason: Refusal | undefined): boolean => reason === 'busy' || reason === 'disabled'

async function listMeetingTranscripts(
  request: GraphRequest,
  joinUrl: string
): Promise<{ meetingId: string; transcripts: TranscriptRef[]; truncated: boolean } | Refusal> {
  const filter = `JoinWebUrl eq '${odataQuote(joinUrl)}'`
  const meetings = await graphList<{ id?: string }>(
    request,
    `${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`
  )
  if (!meetings.ok) return refusal(meetings.status, meetings.code)
  const meetingId = meetings.value[0]?.id
  if (!meetingId) return { meetingId: '', transcripts: [], truncated: false }
  const listed = await graphList<TranscriptRef>(
    request,
    `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`
  )
  if (!listed.ok) return refusal(listed.status, listed.code)
  const transcripts = listed.value.filter((t) => typeof t?.id === 'string' && !!t.id)
  return { meetingId, transcripts, truncated: listed.truncated }
}

/** One transcript whose text was read, `cues[].tSec` as seconds since the epoch. */
interface ReadPart {
  transcript: TranscriptRef
  anchorMs: number
  cues: VttEntry[]
}

/**
 * The text of one occurrence's new transcripts. A part that is not ready or holds no cue is left out, so it is
 * not marked and the next pull reads it again.
 */
async function readParts(
  request: GraphRequest,
  meetingId: string,
  transcripts: TranscriptRef[],
  occurrences: readonly Occurrence[],
  index: number
): Promise<{ parts: ReadPart[]; unclear: number; refused?: Refusal }> {
  const occurrence = occurrences[index]!
  const parts: ReadPart[] = []
  let unclear = 0
  for (const transcript of transcripts) {
    if (request.stopped?.()) break
    const res = await graphFetch(
      { ...request, headers: { ...request.headers, Accept: 'text/vtt' } },
      `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}` +
        `/transcripts/${encodeURIComponent(transcript.id)}/content?$format=text/vtt`
    )
    if (res.status === 404) continue
    if (!res.ok) return { parts, unclear, refused: refusal(res.status, await graphErrorCode(res)) }
    const cues = parseTeamsVtt(await res.text())
    if (cues.length === 0) continue
    const lastCueSec = Math.max(...cues.map((cue) => cue.tSec))
    const anchorMs = cueAnchorMs(transcript, occurrence, lastCueSec)
    // A start counted back from the end can show that the recording belongs to an earlier date.
    if (anchorMs < graphUtcMs(transcript.createdDateTime)) {
      const counted = { ...transcript, createdDateTime: new Date(anchorMs).toISOString() }
      if (!matchTranscripts(occurrences, [counted]).matched[index]!.length) {
        unclear += 1
        continue
      }
    }
    parts.push({ transcript, anchorMs, cues: cues.map((cue) => ({ ...cue, tSec: anchorMs / 1000 + cue.tSec })) })
  }
  return { parts, unclear }
}

interface PullNotes {
  problems: Record<Refusal, number>
  unclear: number
  unmatched: number
  truncated: boolean
  stopped: boolean
}

function problemNotice({ problems, unclear, unmatched, truncated, stopped }: PullNotes): string {
  const meetings = (n: number): string => `${n} meeting${n === 1 ? '' : 's'}`
  return [
    stopped ? 'The pull stopped early because you signed out or Métis is closing.' : '',
    problems.disabled
      ? 'Your organization has turned off Microsoft Graph access to meeting transcripts. Only a Teams administrator can turn it back on.'
      : '',
    problems['no-access']
      ? `No access to the transcript of ${meetings(problems['no-access'])}. Usually only the organizer or invited people can read it.`
      : '',
    problems.busy && !stopped ? 'Microsoft Graph is busy, so the pull stopped early. Try again in a few minutes.' : '',
    problems.failed ? `${meetings(problems.failed)} could not be read. Pull again to retry.` : '',
    unclear
      ? `${unclear} transcript${unclear === 1 ? '' : 's'} could belong to more than one meeting date, so nothing was imported from ${unclear === 1 ? 'it' : 'them'}.`
      : '',
    unmatched
      ? `${unmatched} transcript${unmatched === 1 ? '' : 's'} matched no meeting date on your calendar, so nothing was imported from ${unmatched === 1 ? 'it' : 'them'}.`
      : '',
    truncated ? 'The list from Microsoft Graph was cut short, so some meetings or transcripts were not checked.' : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Pull recent Microsoft Teams meeting transcripts via Microsoft Graph and centralize them into Métis's
 * meetings folder + Mantu Intelligence index. Deduplicates by meeting+transcript hash so repeated clicks
 * only import new meetings.
 */
export function pullTeamsTranscripts(
  opts?: { days?: number },
  deps: TeamsTranscriptSyncDeps = defaultDeps
): Promise<TeamsTranscriptPullResult> {
  // The Settings button forgets it is busy when its tab is left: two pulls at once would import everything twice.
  const who = deps.getUserIdentity().email ?? ''
  let running = pulls.get(who)
  if (!running) {
    running = pullOnce(opts, deps).finally(() => pulls.delete(who))
    pulls.set(who, running)
  }
  return running
}

const pulls = new Map<string, Promise<TeamsTranscriptPullResult>>()

async function pullOnce(
  opts: { days?: number } | undefined,
  deps: TeamsTranscriptSyncDeps
): Promise<TeamsTranscriptPullResult> {
  const days = Math.min(MAX_DAYS, Math.max(1, Math.round(opts?.days ?? DEFAULT_DAYS)))

  const calendarAuth = await deps.getTokenOutcome(CALENDAR_SCOPES)
  if (!calendarAuth.ok) {
    if (calendarAuth.reason === 'not_configured' || calendarAuth.reason === 'no_account') {
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        needsSignIn: true,
        error: 'Sign in with your Microsoft account first to pull Teams transcripts.'
      }
    }
    if (calendarAuth.reason === 'interaction_required') {
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        needsConsent: true,
        error: 'Reconnect your Microsoft account to refresh calendar access.'
      }
    }
    return {
      ok: false,
      imported: 0,
      skipped: 0,
      checked: 0,
      error: 'Could not reach Microsoft Graph right now. Check your connection and try again.'
    }
  }

  const transcriptAuth = await deps.getTokenOutcome(TRANSCRIPT_SCOPES)
  if (!transcriptAuth.ok) {
    if (transcriptAuth.reason === 'interaction_required') {
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        needsConsent: true,
        error:
          'Teams transcript permissions (OnlineMeetings.Read and OnlineMeetingTranscript.Read.All) are not granted yet. Ask your IT admin to approve them for Métis.'
      }
    }
    if (transcriptAuth.reason === 'not_configured' || transcriptAuth.reason === 'no_account') {
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        needsSignIn: true,
        error: 'Sign in with your Microsoft account first to pull Teams transcripts.'
      }
    }
    return {
      ok: false,
      imported: 0,
      skipped: 0,
      checked: 0,
      error: 'Could not request Teams transcript access right now. Try again in a moment.'
    }
  }

  const identity = deps.getUserIdentity()
  appQuitting()
  const stopped = (): boolean => appQuitting() || deps.getUserIdentity().email !== identity.email

  try {
    const cal = await fetchCalendarTeamsEvents(deps, calendarAuth.token, days, stopped)
    if (!cal.ok) {
      if (cal.status === 401 || cal.status === 403) {
        return {
          ok: false,
          imported: 0,
          skipped: 0,
          checked: 0,
          needsConsent: true,
          error: 'Calendar access was declined by Microsoft Graph. Reconnect your Microsoft account and try again.'
        }
      }
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        error: `Microsoft Graph returned HTTP ${cal.status} while listing recent meetings.`
      }
    }

    await resolveMemoryAccess()
    const syncStore = join(deps.storeDir(), syncStoreFile())
    const syncedRows = await loadSynced(syncStore)
    const syncedSet = new Set(syncedRows.map((row) => row.id))
    const settings = deps.getSettings()
    const importedMeetings: TeamsTranscriptPullItem[] = []
    let skipped = 0
    let checked = 0
    const notes: PullNotes = {
      problems: { 'no-access': 0, disabled: 0, busy: 0, failed: 0 },
      unclear: 0,
      unmatched: 0,
      truncated: cal.truncated,
      stopped: false
    }
    const request = graphRequest(deps, { Authorization: `Bearer ${transcriptAuth.token}` }, stopped)
    const since = deps.now() - days * 24 * 60 * 60_000

    for (const [joinUrl, occurrences] of occurrencesByMeeting(cal.events, deps.now())) {
      if (stopped()) break
      checked += 1
      // Counted once per meeting, however many of its dates hit the same problem.
      const refused = new Set<Refusal>()
      try {
        const listed = await listMeetingTranscripts(request, joinUrl)
        if (typeof listed === 'string') {
          refused.add(listed)
        } else {
          notes.truncated ||= listed.truncated
          const { matched, unclear, unmatched } = matchTranscripts(occurrences, listed.transcripts)
          notes.unclear += unclear.length
          // A series keeps every old transcript: only one from the days asked for, not yet imported, is news.
          notes.unmatched += unmatched.filter(
            (t) => graphUtcMs(t.createdDateTime) >= since && !syncedSet.has(hashKey(listed.meetingId, t.id))
          ).length
          for (const [index, occurrence] of occurrences.entries()) {
            const transcripts = matched[index]!
            if (transcripts.length === 0 || !(occurrence.endMs <= deps.now())) continue
            const fresh = transcripts.filter((t) => !syncedSet.has(hashKey(listed.meetingId, t.id)))
            if (fresh.length === 0) {
              skipped += 1
              continue
            }
            const read = await readParts(request, listed.meetingId, fresh, occurrences, index)
            notes.unclear += read.unclear
            if (read.refused) refused.add(read.refused)
            // Text read after a sign-out is not written to the folder.
            if (stopped()) break
            if (read.parts.length === 0) {
              // Nothing new to read yet, but this date was already pulled.
              if (!read.refused && !read.unclear && fresh.length < transcripts.length) skipped += 1
              if (endsPull(read.refused)) break
              continue
            }

            const cues = read.parts.flatMap((part) => part.cues).sort((a, b) => a.tSec - b.tSec)
            const startedAt = Math.min(...read.parts.map((part) => part.anchorMs))
            const lastCueMs = Math.round(cues[cues.length - 1]!.tSec * 1000) - startedAt
            // A part that arrived after the rest of its date is its own file, as long as it is itself.
            const late = fresh.length < transcripts.length
            const lines: TranscriptLine[] = cues.map((cue) => ({
              speaker: isCurrentUserSpeaker(cue.name, identity) ? 'you' : 'them',
              text: cue.text,
              t: Math.round(cue.tSec * 1000),
              ...(cue.name ? { name: cue.name, nameState: 'confirmed' as const } : {})
            }))

            const title = (occurrence.subject || '').trim() || 'Teams meeting'
            const savedPath = await deps.saveMeeting(settings, {
              title,
              mode: 'general',
              startedAt,
              durationMs: late ? lastCueMs : Math.max(occurrence.endMs - occurrence.startMs, lastCueMs),
              lines,
              recap: ''
            })
            deps.enqueueIngest(savedPath)

            for (const part of read.parts) {
              const key = hashKey(listed.meetingId, part.transcript.id)
              syncedSet.add(key)
              syncedRows.push({ id: key, at: deps.now() })
            }
            importedMeetings.push({ title, file: basename(savedPath), startedAt })
            // Written after each file: quitting mid-pull must not import the same text twice.
            await saveSynced(syncStore, syncedRows)
            if (endsPull(read.refused)) break
          }
        }
      } catch (error) {
        // One meeting that times out or cannot be saved must not lose the others already pulled.
        refused.add('failed')
        deps.log(`[teams-transcript-sync] meeting failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      for (const reason of refused) notes.problems[reason] += 1
      if ([...refused].some(endsPull)) break
    }
    notes.stopped = stopped()
    const { problems } = notes

    if (checked > 0 && problems['no-access'] === checked && importedMeetings.length === 0 && !notes.stopped) {
      return {
        ok: false,
        imported: 0,
        skipped,
        checked,
        needsConsent: true,
        error: `Microsoft Graph declined transcript access. Either your IT admin has not approved OnlineMeetings.Read and OnlineMeetingTranscript.Read.All for Métis, or you did not organize and were not invited to ${checked === 1 ? 'this meeting' : 'these meetings'}.`
      }
    }

    const notice = problemNotice(notes)
    const endedEarly = notes.stopped || problems.busy || problems.disabled || problems.failed
    if (endedEarly && importedMeetings.length === 0 && skipped === 0) {
      return { ok: false, imported: 0, skipped, checked, error: notice }
    }

    deps.log(`[teams-transcript-sync] checked=${checked} imported=${importedMeetings.length} skipped=${skipped}`)
    auditLog('teams.transcripts.pulled', {
      checked,
      imported: importedMeetings.length,
      skipped
    })

    return {
      ok: true,
      imported: importedMeetings.length,
      skipped,
      checked,
      meetings: importedMeetings,
      ...(notice ? { error: notice } : {})
    }
  } catch (error) {
    deps.log(`[teams-transcript-sync] failed: ${error instanceof Error ? error.message : String(error)}`)
    return {
      ok: false,
      imported: 0,
      skipped: 0,
      checked: 0,
      error: 'Pulling Teams transcripts timed out or failed. Check your connection and try again.'
    }
  }
}
