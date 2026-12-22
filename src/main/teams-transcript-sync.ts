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
import { getSettings } from './store'
import {
  cueAnchorMs,
  GRAPH,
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
const SYNC_STORE_FILE = 'teams-transcripts-synced.json'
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

async function loadSynced(dir: string): Promise<SyncedRow[]> {
  const path = join(dir, SYNC_STORE_FILE)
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

async function saveSynced(dir: string, rows: SyncedRow[]): Promise<void> {
  const trimmed = rows.length > SYNC_STORE_CAP ? rows.slice(rows.length - SYNC_STORE_CAP) : rows
  await writeJsonAtomic(join(dir, SYNC_STORE_FILE), trimmed)
}

const graphRequest = (deps: TeamsTranscriptSyncDeps, headers: Record<string, string>): GraphRequest => ({
  send: deps.fetch,
  headers,
  signal: () => AbortSignal.timeout(REQUEST_TIMEOUT_MS)
})

async function fetchCalendarTeamsEvents(
  deps: TeamsTranscriptSyncDeps,
  token: string,
  days: number
): Promise<{ ok: true; events: CalendarEventRow[] } | { ok: false; status: number }> {
  const now = deps.now()
  const start = new Date(now - days * 24 * 60 * 60_000).toISOString()
  const end = new Date(now + 15 * 60_000).toISOString()
  const url =
    `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
    `&$select=subject,start,end,isCancelled,onlineMeeting&$orderby=start/dateTime desc&$top=${PAGE_SIZE}`
  const listed = await graphList<CalendarEventRow>(
    graphRequest(deps, { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' }),
    url
  )
  return listed.ok ? { ok: true, events: listed.value } : listed
}

interface Occurrence extends Span {
  subject?: string
}

/** The finished occurrences of each online meeting. A series has one join link for all its dates. */
function occurrencesByMeeting(events: CalendarEventRow[], now: number): Map<string, Occurrence[]> {
  const series = new Map<string, Occurrence[]>()
  for (const ev of events) {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) continue
    const startMs = graphUtcMs(ev.start?.dateTime)
    const endMs = graphUtcMs(ev.end?.dateTime)
    // An occurrence still running would be saved half done and then count as already pulled.
    if (!Number.isFinite(startMs) || !(endMs <= now)) continue
    const list = series.get(joinUrl) ?? []
    list.push({ startMs, endMs, subject: ev.subject })
    series.set(joinUrl, list)
  }
  return series
}

/** Why one meeting was not read: refused to this person, Graph still throttling, or anything else. */
type Refusal = 'no-access' | 'busy' | 'failed'
const refusal = (status: number): Refusal =>
  status === 401 || status === 403 ? 'no-access' : status === 429 || status === 503 ? 'busy' : 'failed'

async function listMeetingTranscripts(
  request: GraphRequest,
  joinUrl: string
): Promise<{ meetingId: string; transcripts: TranscriptRef[] } | Refusal> {
  const filter = `JoinWebUrl eq '${odataQuote(joinUrl)}'`
  const meetings = await graphList<{ id?: string }>(
    request,
    `${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`
  )
  if (!meetings.ok) return refusal(meetings.status)
  const meetingId = meetings.value[0]?.id
  if (!meetingId) return { meetingId: '', transcripts: [] }
  const listed = await graphList<TranscriptRef>(
    request,
    `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`
  )
  if (!listed.ok) return refusal(listed.status)
  return { meetingId, transcripts: listed.value.filter((t) => typeof t?.id === 'string' && !!t.id) }
}

/** The cues of one occurrence's transcripts, `tSec` as seconds since the epoch. */
async function readCues(
  request: GraphRequest,
  meetingId: string,
  transcripts: TranscriptRef[],
  occurrence: Span
): Promise<VttEntry[] | Refusal> {
  const cues: VttEntry[] = []
  for (const transcript of transcripts) {
    const res = await graphFetch(
      { ...request, headers: { ...request.headers, Accept: 'text/vtt' } },
      `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}` +
        `/transcripts/${encodeURIComponent(transcript.id)}/content?$format=text/vtt`
    )
    if (res.status === 404) continue
    if (!res.ok) return refusal(res.status)
    const anchorSec = cueAnchorMs(transcript, occurrence) / 1000
    for (const cue of parseTeamsVtt(await res.text())) cues.push({ ...cue, tSec: anchorSec + cue.tSec })
  }
  return cues.sort((a, b) => a.tSec - b.tSec)
}

function problemNotice(counts: Record<Refusal, number>): string {
  const meetings = (n: number): string => `${n} meeting${n === 1 ? '' : 's'}`
  return [
    counts['no-access']
      ? `No access to the transcript of ${meetings(counts['no-access'])}. Usually only the organizer or invited people can read it.`
      : '',
    counts.busy ? 'Microsoft Graph is busy, so the pull stopped early. Try again in a few minutes.' : '',
    counts.failed ? `${meetings(counts.failed)} could not be read. Pull again to retry.` : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Pull recent Microsoft Teams meeting transcripts via Microsoft Graph and centralize them into Métis's
 * meetings folder + Mantu Intelligence index. Deduplicates by meeting+transcript hash so repeated clicks
 * only import new meetings.
 */
export async function pullTeamsTranscripts(
  opts?: { days?: number },
  deps: TeamsTranscriptSyncDeps = defaultDeps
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

  try {
    const cal = await fetchCalendarTeamsEvents(deps, calendarAuth.token, days)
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

    const storeDir = deps.storeDir()
    const syncedRows = await loadSynced(storeDir)
    const syncedSet = new Set(syncedRows.map((row) => row.id))
    const identity = deps.getUserIdentity()
    const settings = deps.getSettings()
    const importedMeetings: TeamsTranscriptPullItem[] = []
    let skipped = 0
    let checked = 0
    let dirty = false
    const problems: Record<Refusal, number> = { 'no-access': 0, busy: 0, failed: 0 }
    const request = graphRequest(deps, { Authorization: `Bearer ${transcriptAuth.token}` })

    for (const [joinUrl, occurrences] of occurrencesByMeeting(cal.events, deps.now())) {
      checked += 1
      try {
        const listed = await listMeetingTranscripts(request, joinUrl)
        if (typeof listed === 'string') {
          problems[listed] += 1
          if (listed === 'busy') break
          continue
        }
        const matched = matchTranscripts(occurrences, listed.transcripts)
        for (const [index, occurrence] of occurrences.entries()) {
          const transcripts = matched[index]!
          if (transcripts.length === 0) continue
          const keys = transcripts.map((t) => hashKey(listed.meetingId, t.id))
          if (keys.some((key) => syncedSet.has(key))) {
            skipped += 1
            continue
          }
          const cues = await readCues(request, listed.meetingId, transcripts, occurrence)
          if (typeof cues === 'string') {
            problems[cues] += 1
            break
          }
          if (cues.length === 0) continue

          const startedAt = Math.min(...transcripts.map((t) => cueAnchorMs(t, occurrence)))
          const lastCueMs = Math.round(cues[cues.length - 1]!.tSec * 1000) - startedAt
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
            durationMs: Math.max(occurrence.endMs - occurrence.startMs, lastCueMs),
            lines,
            recap: ''
          })
          deps.enqueueIngest(savedPath)

          for (const key of keys) {
            syncedSet.add(key)
            syncedRows.push({ id: key, at: deps.now() })
          }
          dirty = true
          importedMeetings.push({ title, file: basename(savedPath), startedAt })
        }
      } catch (error) {
        // One meeting that times out or cannot be saved must not lose the others already pulled.
        problems.failed += 1
        deps.log(`[teams-transcript-sync] meeting failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (problems.busy) break
    }

    if (dirty) {
      await saveSynced(storeDir, syncedRows)
    }

    if (checked > 0 && problems['no-access'] === checked && importedMeetings.length === 0) {
      return {
        ok: false,
        imported: 0,
        skipped,
        checked,
        needsConsent: true,
        error:
          'Microsoft Graph declined transcript access (OnlineMeetings.Read / OnlineMeetingTranscript.Read.All). Ask your IT admin to approve these permissions for Métis.'
      }
    }

    const notice = problemNotice(problems)
    if ((problems.busy || problems.failed) && importedMeetings.length === 0 && skipped === 0) {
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
