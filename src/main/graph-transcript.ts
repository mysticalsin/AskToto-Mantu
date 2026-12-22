import { getGraphToken } from './auth'
import { mainLog } from './logger'
import {
  cueAnchorMs,
  GRAPH,
  graphFetch,
  graphList,
  type GraphRequest,
  graphUtcMs,
  matchTranscripts,
  overlapMs,
  type Span,
  type TranscriptRef
} from './teams-transcript-graph'
import { parseTeamsVtt, type VttEntry } from '@shared/transcript-align'

/**
 * Speaker Intelligence (Phase A) — best-effort fetch of a Microsoft Teams meeting's own transcript via
 * Microsoft Graph, so a saved meeting can be enriched post-hoc with WHO said each line (not just which
 * audio channel it came from — see shared/transcript-align.ts's applySpeakerNames, which does the actual
 * alignment). This is layered entirely on top of Métis's own live transcript and is never required for a
 * meeting to save correctly: every failure path here degrades to a quiet `null`.
 *
 * Two tenant prerequisites, neither of which this code can satisfy on its own:
 *   1. The Entra app registration must be granted the DELEGATED Graph permissions `OnlineMeetings.Read`
 *      (resolving the join link to its meeting) and `OnlineMeetingTranscript.Read.All` (the transcript), with
 *      admin consent, IN ADDITION to the scopes already requested at sign-in (see auth.ts's SIGN_IN_SCOPES).
 *      getGraphToken's silent acquisition simply returns null until they exist — this feature stays dormant
 *      (never errors) on a tenant that hasn't enabled them yet. Microsoft documents transcript reads for the
 *      meeting organizer; for an attendee Graph may return nothing, which is the same quiet null.
 *   2. Teams transcription must have actually been started (and finished processing) for the specific
 *      meeting — Graph reports zero transcripts for a meeting nobody transcribed, which is treated
 *      exactly the same as "not available".
 */

const TRANSCRIPT_SCOPES = ['OnlineMeetings.Read', 'OnlineMeetingTranscript.Read.All']

// Listen may start a little before, or run past, the calendar invite's own start/end (started manually,
// joined late, ran over) — pad the calendarView lookup window so the meeting's own calendar event is
// still found.
const CALENDAR_LOOKUP_PAD_MS = 15 * 60_000

// One deadline for the WHOLE chain below, not one per hop. The four Graph calls run sequentially, so
// per-hop bounds would still let a socket that goes dead mid-request (dropping proxy, wifi roam, resume
// from sleep) hold a user-invoked "backfill speakers" in Review for 4x as long — and unbounded, 4x
// undici's 300 s default is ~20 minutes of a spinner. 15 s is the house bound for an outbound token/Graph
// exchange; overrunning it degrades to the same quiet null as
// every other failure here.
const CHAIN_TIMEOUT_MS = 15_000

interface GraphCalendarEventLite {
  isCancelled?: boolean
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string }
}

/** Escape a single-quoted OData string literal value (double any embedded `'`). Defense-in-depth: a Teams
 *  join URL is always Graph-generated and URL-encoded already, so this should never fire in practice. */
function odataQuote(value: string): string {
  return value.replace(/'/g, "''")
}

/**
 * The online meeting that was recorded: the event sharing the most time with the recording, not the first one in
 * the padded window (that is the previous meeting when two are back to back). Also returns that series'
 * occurrences in the window, so each transcript can be given to its own.
 */
async function findRecordedMeeting(
  request: GraphRequest,
  recording: Span
): Promise<{ joinUrl: string; occurrences: Span[]; index: number } | null> {
  const start = new Date(recording.startMs - CALENDAR_LOOKUP_PAD_MS).toISOString()
  const end = new Date(recording.endMs + CALENDAR_LOOKUP_PAD_MS).toISOString()
  const url =
    `${GRAPH}/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}` +
    `&$select=subject,start,end,isCancelled,onlineMeeting&$orderby=start/dateTime&$top=25`
  const listed = await graphList<GraphCalendarEventLite>(request, url)
  if (!listed.ok) return null
  const rows = listed.value.flatMap((ev) => {
    const joinUrl = ev?.onlineMeeting?.joinUrl
    if (ev?.isCancelled || typeof joinUrl !== 'string' || !joinUrl) return []
    const startMs = graphUtcMs(ev.start?.dateTime)
    const endMs = graphUtcMs(ev.end?.dateTime)
    return [{ joinUrl, span: Number.isFinite(startMs) && Number.isFinite(endMs) ? { startMs, endMs } : recording }]
  })
  const shared = (span: Span): number => overlapMs(span, recording)
  const distance = (span: Span): number => Math.abs(span.startMs - recording.startMs)
  const best = [...rows].sort((a, b) => shared(b.span) - shared(a.span) || distance(a.span) - distance(b.span))[0]
  if (!best) return null
  const series = rows.filter((row) => row.joinUrl === best.joinUrl)
  return { joinUrl: best.joinUrl, occurrences: series.map((row) => row.span), index: series.indexOf(best) }
}

/** Resolve a joinWebUrl to its onlineMeeting id. */
async function resolveOnlineMeetingId(request: GraphRequest, joinUrl: string): Promise<string | null> {
  const filter = `JoinWebUrl eq '${odataQuote(joinUrl)}'`
  const listed = await graphList<{ id?: string }>(
    request,
    `${GRAPH}/me/onlineMeetings?$filter=${encodeURIComponent(filter)}`
  )
  const id = listed.ok ? listed.value[0]?.id : null
  return typeof id === 'string' && id ? id : null
}

async function listTranscripts(request: GraphRequest, meetingId: string): Promise<TranscriptRef[]> {
  const listed = await graphList<TranscriptRef>(
    request,
    `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`
  )
  return listed.ok ? listed.value.filter((t) => typeof t?.id === 'string' && !!t.id) : []
}

/** Fetch one transcript's content as raw VTT text. */
async function fetchTranscriptVtt(
  request: GraphRequest,
  meetingId: string,
  transcriptId: string
): Promise<string | null> {
  const url =
    `${GRAPH}/me/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts/${encodeURIComponent(transcriptId)}` +
    `/content?$format=text/vtt`
  const res = await graphFetch({ ...request, headers: { ...request.headers, Accept: 'text/vtt' } }, url)
  if (!res.ok) return null
  return res.text()
}

/**
 * Fetch + parse the Teams transcript for one Métis-recorded meeting, if one exists. `joinUrl` is used
 * directly when the caller already has it; otherwise it's resolved from the signed-in user's calendar for
 * the given window. Returns null — logging exactly once via mainLog, never throwing — on every failure
 * path: no Graph token (signed out, SSO unconfigured, or the transcript permission hasn't been consented
 * yet), no matching calendar event, no onlineMeeting resolvable from the join link, no transcript yet, or
 * the content fetch itself failing. This function must never be allowed to break a meeting save — callers
 * treat null exactly like "nothing to add" and carry on.
 */
export async function fetchTeamsTranscriptForMeeting(opts: {
  startedAt: number
  endedAt: number
  joinUrl?: string
}): Promise<{ entries: VttEntry[] } | null> {
  let token: string | null
  try {
    token = await getGraphToken(TRANSCRIPT_SCOPES)
  } catch {
    token = null
  }
  if (!token) {
    mainLog.warn(
      '[graph-transcript] no Graph token — signed out, SSO unconfigured, or the Teams meeting permissions are not granted yet'
    )
    return null
  }

  try {
    const signal = AbortSignal.timeout(CHAIN_TIMEOUT_MS)
    const request: GraphRequest = {
      send: (input, init) => fetch(input, init),
      headers: { Authorization: `Bearer ${token}` },
      signal: () => signal
    }
    const recording = { startMs: opts.startedAt, endMs: Math.max(opts.endedAt, opts.startedAt) }
    const found = opts.joinUrl
      ? { joinUrl: opts.joinUrl, occurrences: [recording], index: 0 }
      : await findRecordedMeeting(request, recording)
    if (!found) {
      mainLog.warn('[graph-transcript] no calendar event with an online-meeting join link found for this window')
      return null
    }
    const meetingId = await resolveOnlineMeetingId(request, found.joinUrl)
    if (!meetingId) {
      mainLog.warn('[graph-transcript] could not resolve an onlineMeeting id for the join link')
      return null
    }
    const occurrence = found.occurrences[found.index]!
    const transcripts = matchTranscripts(found.occurrences, await listTranscripts(request, meetingId))[found.index]!
    // Only an older occurrence's transcript is there yet: the caller keeps this meeting pending and retries.
    if (transcripts.length === 0) {
      mainLog.warn('[graph-transcript] no transcripts available yet for this meeting')
      return null
    }
    const entries: VttEntry[] = []
    for (const transcript of transcripts) {
      const vtt = await fetchTranscriptVtt(request, meetingId, transcript.id)
      if (!vtt) {
        mainLog.warn('[graph-transcript] transcript content fetch failed')
        return null
      }
      // Cue times are relative to the transcript's own start: shift them onto the epoch-seconds base that
      // applySpeakerNames compares with TranscriptLine.t.
      const baseSec = cueAnchorMs(transcript, occurrence) / 1000
      for (const e of parseTeamsVtt(vtt)) entries.push({ ...e, tSec: e.tSec + baseSec })
    }
    return { entries }
  } catch (e) {
    mainLog.warn('[graph-transcript] unexpected failure', e instanceof Error ? e.message : String(e))
    return null
  }
}
