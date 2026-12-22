/**
 * What the two Teams transcript readers share: Graph requests that page and back off, and the rule for which
 * calendar occurrence a transcript belongs to. A recurring series has one online meeting and one transcript
 * list, so "the newest transcript" says nothing about which date it is from.
 */
export const GRAPH = 'https://graph.microsoft.com/v1.0'

const MAX_RETRIES = 2
const MAX_WAIT_MS = 30_000
const DEFAULT_WAIT_MS = 2_000
const MAX_PAGES = 10
/** Transcription may be started a little before the invite, or after its end when the call runs late. */
const MATCH_GAP_MS = 30 * 60_000
const DAY_MS = 24 * 60 * 60_000

export interface GraphRequest {
  send: typeof fetch
  headers: Record<string, string>
  /** Called once per attempt. */
  signal: () => AbortSignal
}

function retryAfterMs(header: string | null): number {
  if (header === null) return DEFAULT_WAIT_MS
  const seconds = Number(header)
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(wait) ? Math.max(0, wait) : DEFAULT_WAIT_MS
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

/** One GET that honours Retry-After on 429 and 503. A wait too long to sit through is returned to the caller. */
export async function graphFetch(request: GraphRequest, url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const signal = request.signal()
    const res = await request.send(url, { headers: request.headers, signal })
    if ((res.status !== 429 && res.status !== 503) || attempt >= MAX_RETRIES) return res
    const wait = retryAfterMs(res.headers.get('retry-after'))
    if (wait > MAX_WAIT_MS) return res
    await pause(wait, signal)
  }
}

/** A whole collection, following nextLink. The bearer token never follows a link off Graph. */
export async function graphList<T>(
  request: GraphRequest,
  url: string
): Promise<{ ok: true; value: T[] } | { ok: false; status: number }> {
  const value: T[] = []
  let next = url
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const res = await graphFetch(request, next)
    if (!res.ok) return { ok: false, status: res.status }
    const data = (await res.json()) as { value?: T[]; '@odata.nextLink'?: unknown }
    value.push(...(data.value || []))
    const link = data['@odata.nextLink']
    next = typeof link === 'string' && link.startsWith(`${GRAPH}/`) ? link : ''
  }
  return { ok: true, value }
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

/**
 * The transcripts of each occurrence, oldest first. A transcript goes to the one occurrence it overlaps best;
 * one that is near none, or has no creation time, is left out rather than guessed.
 */
export function matchTranscripts<T extends TranscriptRef>(occurrences: readonly Span[], transcripts: T[]): T[][] {
  const matched: T[][] = occurrences.map(() => [])
  const dated = transcripts
    .map((transcript) => ({ transcript, created: graphUtcMs(transcript.createdDateTime) }))
    .filter((row) => Number.isFinite(row.created))
    .sort((a, b) => a.created - b.created)
  for (const { transcript, created } of dated) {
    const ended = graphUtcMs(transcript.endDateTime)
    const span = { startMs: created, endMs: ended > created && ended < created + DAY_MS ? ended : created }
    let best = -1
    let bestScore = -MATCH_GAP_MS
    let bestDistance = Number.POSITIVE_INFINITY
    occurrences.forEach((occurrence, index) => {
      const score = overlapMs(occurrence, span)
      const distance = Math.abs(created - occurrence.startMs)
      if (score > bestScore || (score === bestScore && distance < bestDistance)) {
        best = index
        bestScore = score
        bestDistance = distance
      }
    })
    if (best >= 0) matched[best]!.push(transcript)
  }
  return matched
}

/**
 * The instant cue 00:00 stands for: when the transcript was created. A creation time at or past the meeting's
 * end cannot be that meeting's start, so the scheduled start is used then.
 */
export function cueAnchorMs(transcript: TranscriptRef, occurrence: Span): number {
  const created = graphUtcMs(transcript.createdDateTime)
  return created < occurrence.endMs ? created : occurrence.startMs
}
