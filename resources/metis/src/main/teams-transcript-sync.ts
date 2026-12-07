import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { SaveMeeting, Settings, TeamsTranscriptPullItem, TeamsTranscriptPullResult, TranscriptLine } from '@shared/ipc'
import { parseTeamsVtt } from '@shared/transcript-align'
import { authStatus, getGraphTokenOutcome } from './auth'
import type { GraphTokenOutcome } from './auth-graph-token-outcome'
import { enqueueIngest } from './brain/ingest'
import { writeJsonAtomic } from './features/connectors/account-store'
import { auditLog, mainLog } from './logger'
import { getSettings } from './store'
import { saveMeeting } from './transcripts'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const CALENDAR_SCOPES = ['Calendars.Read']
const TRANSCRIPT_SCOPES = ['OnlineMeetings.Read', 'OnlineMeetingTranscript.Read.All']
const DEFAULT_DAYS = 30
const MAX_DAYS = 90
const MAX_EVENTS = 50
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

function parseUtcMs(dateTime: string | undefined, fallback: number): number {
  if (!dateTime) return fallback
  const parsed = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime) ? dateTime : `${dateTime}Z`)
  return Number.isFinite(parsed) ? parsed : fallback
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
    `&$select=subject,start,end,isCancelled,onlineMeeting&$orderby=start/dateTime desc&$top=${MAX_EVENTS}`
  const res = await deps.fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) return { ok: false, status: res.status }
  const data = (await res.json()) as { value?: CalendarEventRow[] }
  const events = (data.value || []).filter(
    (ev) => !ev?.isCancelled && typeof ev?.onlineMeeting?.joinUrl === 'string' && !!ev.onlineMeeting.joinUrl
  )
  return { ok: true, events }
}

async function resolveOnlineMeetingId(
  deps: TeamsTranscriptSyncDeps,
  token: string,
  joinUrl: string
): Promise<{ id: string | null; forbidden?: boolean }> {
  const filter = `JoinWebUrl eq '${odataQuote(joinUrl)}'`
  const res = await deps.fetch(`${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (res.status === 401 || res.status === 403) return { id: null, forbidden: true }
  if (!res.ok) return { id: null }
  const data = (await res.json()) as { value?: Array<{ id?: string }> }
  const id = data.value?.[0]?.id
  return { id: typeof id === 'string' && id ? id : null }
}

async function listMeetingTranscripts(
  deps: TeamsTranscriptSyncDeps,
  token: string,
  meetingId: string
): Promise<{ transcripts: Array<{ id: string; createdDateTime?: string }>; forbidden?: boolean }> {
  const res = await deps.fetch(`${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (res.status === 401 || res.status === 403) return { transcripts: [], forbidden: true }
  if (!res.ok) return { transcripts: [] }
  const data = (await res.json()) as { value?: Array<{ id?: string; createdDateTime?: string }> }
  const transcripts = (data.value || []).filter(
    (item): item is { id: string; createdDateTime?: string } => typeof item?.id === 'string' && !!item.id
  )
  return { transcripts }
}

async function fetchTranscriptVtt(
  deps: TeamsTranscriptSyncDeps,
  token: string,
  meetingId: string,
  transcriptId: string
): Promise<string | null> {
  const url =
    `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts/${encodeURIComponent(transcriptId)}` +
    `/content?$format=text/vtt`
  const res = await deps.fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/vtt' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) return null
  return res.text()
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
    const seenJoinUrls = new Set<string>()
    const importedMeetings: TeamsTranscriptPullItem[] = []
    let skipped = 0
    let checked = 0
    let forbiddenSeen = false
    let dirty = false

    for (const ev of cal.events) {
      const joinUrl = ev.onlineMeeting?.joinUrl
      if (!joinUrl || seenJoinUrls.has(joinUrl)) continue
      seenJoinUrls.add(joinUrl)
      checked += 1

      const resolved = await resolveOnlineMeetingId(deps, transcriptAuth.token, joinUrl)
      if (resolved.forbidden) {
        forbiddenSeen = true
        break
      }
      if (!resolved.id) continue

      const listed = await listMeetingTranscripts(deps, transcriptAuth.token, resolved.id)
      if (listed.forbidden) {
        forbiddenSeen = true
        break
      }
      if (listed.transcripts.length === 0) continue

      // Import the newest transcript per meeting to avoid creating multiple files for one call.
      const sorted = [...listed.transcripts].sort((a, b) => {
        const ta = a.createdDateTime ? Date.parse(a.createdDateTime) : 0
        const tb = b.createdDateTime ? Date.parse(b.createdDateTime) : 0
        return tb - ta
      })
      const newest = sorted[0]
      const key = hashKey(resolved.id, newest.id)
      if (syncedSet.has(key)) {
        skipped += 1
        continue
      }

      const vtt = await fetchTranscriptVtt(deps, transcriptAuth.token, resolved.id, newest.id)
      if (!vtt) continue
      const entries = parseTeamsVtt(vtt)
      if (entries.length === 0) continue

      const now = deps.now()
      const startedAt = parseUtcMs(ev.start?.dateTime, newest.createdDateTime ? Date.parse(newest.createdDateTime) : now)
      const endedAt = parseUtcMs(ev.end?.dateTime, startedAt)
      const lastCueSec = entries[entries.length - 1]?.tSec ?? 0
      const durationMs = Math.max(0, endedAt > startedAt ? endedAt - startedAt : Math.round(lastCueSec * 1000))
      const baseSec = Math.floor(startedAt / 1000)

      const lines: TranscriptLine[] = entries.map((entry) => {
        const isSelf = isCurrentUserSpeaker(entry.name, identity)
        return {
          speaker: isSelf ? 'you' : 'them',
          text: entry.text,
          t: Math.floor(baseSec + entry.tSec),
          ...(entry.name ? { name: entry.name, nameState: 'confirmed' as const } : {})
        }
      })

      const title = (ev.subject || '').trim() || 'Teams meeting'
      const savedPath = await deps.saveMeeting(settings, {
        title,
        mode: 'general',
        startedAt,
        durationMs,
        lines,
        recap: ''
      })
      deps.enqueueIngest(savedPath)

      syncedSet.add(key)
      syncedRows.push({ id: key, at: now })
      dirty = true
      importedMeetings.push({ title, file: basename(savedPath), startedAt })
    }

    if (dirty) {
      await saveSynced(storeDir, syncedRows)
    }

    if (forbiddenSeen && importedMeetings.length === 0) {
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

    deps.log(
      `[teams-transcript-sync] checked=${checked} imported=${importedMeetings.length} skipped=${skipped}`
    )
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
      meetings: importedMeetings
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
