/**
 * What the two Teams transcript readers share: Graph requests that page and back off, and the rule for which
 * calendar occurrence a transcript belongs to. A recurring series has one online meeting and one transcript
 * list, so "the newest transcript" says nothing about which date it is from.
 */
import { subscribeWillQuit } from './lifecycle/will-quit-hub'

export const GRAPH = 'https://graph.microsoft.com/v1.0'

const MAX_RETRIES = 2
const MAX_WAIT_MS = 30_000
const DEFAULT_WAIT_MS = 2_000
const MAX_PAGES = 10
/** Transcription may be started a little before the invite, or after its end when the call runs late. */
const MATCH_GAP_MS = 30 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** Two dates this close in fit cannot be told apart, and a wrong meeting is worse than no import. */
const CLOSE_MS = 5 * 60_000
const CLOSE_SHARE = 0.8
const STOP_CHECK_MS = 250

let quitting = false
let watchingQuit = false

/** True once Electron is quitting. The first call subscribes, so call it before the work that must stop. */
export function appQuitting(): boolean {
  if (!watchingQuit) {
    watchingQuit = true
    subscribeWillQuit(() => {
      quitting = true
    })
  }
  return quitting
}

export interface GraphRequest {
  send: typeof fetch
  headers: Record<string, string>
  /** Called once per attempt. */
  signal: () => AbortSignal
  /** Ends a Retry-After wait: the person signed out, or the app is quitting. */
  stopped?: () => boolean
  /** A shorter limit than MAX_WAIT_MS for a caller with its own deadline. */
  waitLimitMs?: () => number
}

function retryAfterMs(header: string | null): number {
  if (header === null) return DEFAULT_WAIT_MS
  const seconds = Number(header)
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(wait) ? Math.max(0, wait) : DEFAULT_WAIT_MS
}

/**
 * The Retry-After wait. It does not listen to the request's own timeout: that covers one request and is partly
 * spent by the time the answer asks for a wait. False when the wait was cut short.
 */
async function pause(ms: number, stopped: () => boolean): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    if (stopped()) return false
    const left = until - Date.now()
    if (left <= 0) return true
    await new Promise((resolve) => setTimeout(resolve, Math.min(left, STOP_CHECK_MS)))
  }
}

/** One GET that honours Retry-After on 429 and 503. A wait not sat through is returned to the caller. */
export async function graphFetch(request: GraphRequest, url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await request.send(url, { headers: request.headers, signal: request.signal() })
    if ((res.status !== 429 && res.status !== 503) || attempt >= MAX_RETRIES) return res
    const wait = retryAfterMs(res.headers.get('retry-after'))
    if (wait > Math.min(MAX_WAIT_MS, request.waitLimitMs?.() ?? MAX_WAIT_MS)) return res
    if (!(await pause(wait, request.stopped ?? (() => false)))) return res
  }
}

/** Graph names the precise reason in the inner error, e.g. GraphAccessToTranscriptsDisabled. */
export async function graphErrorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: { innerError?: { code?: unknown } } }
    const code = body.error?.innerError?.code
    return typeof code === 'string' ? code : undefined
  } catch {
    return undefined
  }
}

/** A whole collection, following nextLink. The bearer token never follows a link off Graph. */
export async function graphList<T>(
  request: GraphRequest,
  url: string
): Promise<{ ok: true; value: T[]; truncated: boolean } | { ok: false; status: number; code?: string }> {
  const value: T[] = []
  let next = url
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const res = await graphFetch(request, next)
    if (!res.ok) return { ok: false, status: res.status, code: await graphErrorCode(res) }
    const data = (await res.json()) as { value?: T[]; '@odata.nextLink'?: unknown }
    value.push(...(data.value || []))
    const link = data['@odata.nextLink']
    next = typeof link === 'string' ? link : ''
    if (next && !next.startsWith(`${GRAPH}/`)) return { ok: true, value, truncated: true }
  }
  return { ok: true, value, truncated: next !== '' }
}

/** Graph returns calendar times without a zone when asked for UTC. */
export function graphUtcMs(value: string | undefined): number {
  if (!value) return Number.NaN
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`)
}

export interface Span {
  startMs: number
  endMs: number
}

export interface TranscriptRef {
  id: string
  createdDateTime?: string
  endDateTime?: string
}

/** Negative when the two do not touch: the size of the gap between them. */
export function overlapMs(a: Span, b: Span): number {
  return Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs)
}

interface Fit {
  index: number
  score: number
  distance: number
  startMs: number
}

/** Whether the runner-up explains a transcript about as well as the best date does. */
function fitsAboutAsWell(best: Fit, other: Fit, created: number): boolean {
  if (best.score > 0) return other.score >= best.score * CLOSE_SHARE
  if (best.score < 0) return best.score - other.score < CLOSE_MS
  if (other.score === 0) return other.distance - best.distance < CLOSE_MS
  // No length to compare (no end time): started shortly before the next date, while this one still ran.
  return other.score > -CLOSE_MS && other.startMs > created
}

/**
 * The transcripts of each occurrence, oldest first. A transcript goes to the one occurrence it overlaps best;
 * one that is near none, or has no creation time, is left out rather than guessed. One that two occurrences
 * explain about equally well is returned as unclear, and one that is near none as unmatched.
 */
export function matchTranscripts<T extends TranscriptRef>(
  occurrences: readonly Span[],
  transcripts: T[]
): { matched: T[][]; unclear: T[]; unmatched: T[] } {
  const matched: T[][] = occurrences.map(() => [])
  const unclear: T[] = []
  const unmatched: T[] = []
  const dated = transcripts
    .map((transcript) => ({ transcript, created: graphUtcMs(transcript.createdDateTime) }))
    .filter((row) => Number.isFinite(row.created))
    .sort((a, b) => a.created - b.created)
  for (const { transcript, created } of dated) {
    const ended = graphUtcMs(transcript.endDateTime)
    const span = { startMs: created, endMs: ended > created && ended < created + DAY_MS ? ended : created }
    const fits = occurrences
      .map((occurrence, index) => ({
        index,
        score: overlapMs(occurrence, span),
        distance: Math.abs(created - occurrence.startMs),
        startMs: occurrence.startMs
      }))
      .filter((fit) => fit.score > -MATCH_GAP_MS)
      .sort((a, b) => b.score - a.score || a.distance - b.distance)
    const [best, other] = fits
    if (!best) unmatched.push(transcript)
    else if (other && fitsAboutAsWell(best, other, created)) unclear.push(transcript)
    else matched[best.index]!.push(transcript)
  }
  return { matched, unclear, unmatched }
}

/**
 * The instant cue 00:00 stands for. Graph documents createdDateTime only as when the transcript was created,
 * which may be when it was finished, so it is never taken as later than the end minus the last cue. Without an
 * end time, a creation at or past the meeting's end cannot be that meeting's start.
 */
export function cueAnchorMs(transcript: TranscriptRef, occurrence: Span, lastCueSec: number): number {
  const created = graphUtcMs(transcript.createdDateTime)
  const ended = graphUtcMs(transcript.endDateTime)
  if (Math.abs(ended - created) < DAY_MS) return Math.min(created, ended - lastCueSec * 1000)
  return created < occurrence.endMs ? created : occurrence.startMs
}
