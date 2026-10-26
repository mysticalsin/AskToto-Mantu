/**
 * CAP-41 meeting key: one key per real meeting (spec section 3).
 *
 *   meetingKey = "m1:" + base64url(SHA-256("cap41/v1|" + provider + "|" + canonicalId))
 *
 * Runs in Electron main, Node tests and Cloudflare Workers: it uses only Web Crypto, `URL` and `TextEncoder`.
 * The raw join URL (it can carry a passcode) is parsed here and never returned, stored or put into an error.
 * Refusals are enumerated reasons that do not echo the input.
 */

export type MeetingKeyProvider = 'meet' | 'teams' | 'zoom' | 'ical'

export type MeetingKeyRefusal =
  | 'invalid_url'
  | 'unsupported_host'
  | 'invalid_id'
  | 'invalid_ical_uid'
  | 'invalid_instance_start'

export type MeetingKeyResult =
  | { ok: true; provider: MeetingKeyProvider; canonicalId: string; meetingKey: string }
  | { ok: false; reason: MeetingKeyRefusal }

const KEY_PREFIX = 'm1:'
const HASH_DOMAIN = 'cap41/v1'
const MAX_INPUT_LENGTH = 2048
const MAX_ICAL_UID_LENGTH = 512

const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i
const ZOOM_ID = /^\d{8,12}$/
const TEAMS_THREAD = /^19:[A-Za-z0-9_\-=.]+@thread\.[A-Za-z0-9]+$/
const TEAMS_MEET_ID = /^[A-Za-z0-9]{6,40}$/
const TEAMS_HOSTS = new Set([
  'teams.microsoft.com',
  'teams.live.com',
  'teams.microsoft.us',
  'gov.teams.microsoft.us',
  'dod.teams.microsoft.us'
])
const MEETING_KEY_SHAPE = /^m1:[A-Za-z0-9_-]{43}$/

export function isMeetingKey(value: unknown): value is string {
  return typeof value === 'string' && MEETING_KEY_SHAPE.test(value)
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function finish(provider: MeetingKeyProvider, canonicalId: string): Promise<MeetingKeyResult> {
  const data = new TextEncoder().encode(`${HASH_DOMAIN}|${provider}|${canonicalId}`)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return { ok: true, provider, canonicalId, meetingKey: KEY_PREFIX + base64Url(digest) }
}

function decodeOnceOrTwice(segment: string): string | null {
  try {
    let out = decodeURIComponent(segment)
    // Some mail clients double-encode the colon and at-sign of the thread id.
    if (/%[0-9a-f]{2}/i.test(out)) out = decodeURIComponent(out)
    return out
  } catch {
    return null
  }
}

/** Derive the key for a Meet, Teams or Zoom join URL. The URL is never returned. */
export async function meetingKeyFromJoinUrl(joinUrl: string): Promise<MeetingKeyResult> {
  if (typeof joinUrl !== 'string' || joinUrl.length === 0 || joinUrl.length > MAX_INPUT_LENGTH) {
    return { ok: false, reason: 'invalid_url' }
  }
  let url: URL
  try {
    url = new URL(joinUrl.trim())
  } catch {
    return { ok: false, reason: 'invalid_url' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'invalid_url' }
  if (url.username || url.password) return { ok: false, reason: 'invalid_url' }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const segments = url.pathname.split('/').filter((s) => s.length > 0)

  if (host === 'meet.google.com') {
    const code = segments[0]
    if (segments.length !== 1 || !code || !MEET_CODE.test(code)) return { ok: false, reason: 'invalid_id' }
    return finish('meet', `meet:${code.toLowerCase()}`)
  }

  if (TEAMS_HOSTS.has(host)) {
    if (segments[0]?.toLowerCase() === 'l' && segments[1]?.toLowerCase() === 'meetup-join' && segments[2]) {
      const thread = decodeOnceOrTwice(segments[2])
      if (!thread || !TEAMS_THREAD.test(thread)) return { ok: false, reason: 'invalid_id' }
      return finish('teams', `teams:${thread}`)
    }
    if (segments[0]?.toLowerCase() === 'meet' && segments[1]) {
      if (!TEAMS_MEET_ID.test(segments[1])) return { ok: false, reason: 'invalid_id' }
      return finish('teams', `teamsmeet:${segments[1]}`)
    }
    return { ok: false, reason: 'invalid_id' }
  }

  if (host === 'zoom.us' || host.endsWith('.zoom.us')) {
    const kind = segments[0]?.toLowerCase()
    if ((kind === 'j' || kind === 'w' || kind === 's') && segments[1] && ZOOM_ID.test(segments[1])) {
      return finish('zoom', `zoom:${segments[1]}`)
    }
    return { ok: false, reason: 'invalid_id' }
  }

  return { ok: false, reason: 'unsupported_host' }
}

/**
 * Derive the key for a calendar event by its iCalUId. A recurring event passes the instance's original start
 * (ISO string, epoch milliseconds or Date): every occurrence is its own meeting.
 */
export async function meetingKeyFromICalUId(
  iCalUId: string,
  recurringInstanceStart?: string | number | Date | null
): Promise<MeetingKeyResult> {
  if (typeof iCalUId !== 'string') return { ok: false, reason: 'invalid_ical_uid' }
  const uid = iCalUId.trim().toLowerCase()
  // eslint-disable-next-line no-control-regex
  if (uid.length === 0 || uid.length > MAX_ICAL_UID_LENGTH || /[\u0000-\u001f\u007f|]/.test(uid)) {
    return { ok: false, reason: 'invalid_ical_uid' }
  }
  let canonicalId = `ical:${uid}`
  if (recurringInstanceStart !== undefined && recurringInstanceStart !== null) {
    const date = recurringInstanceStart instanceof Date ? recurringInstanceStart : new Date(recurringInstanceStart)
    if (Number.isNaN(date.getTime())) return { ok: false, reason: 'invalid_instance_start' }
    canonicalId += `|${date.toISOString()}`
  }
  return finish('ical', canonicalId)
}

/**
 * One intent may carry both a calendar identity and a join URL. The calendar key is the session key when
 * present (every attendee's calendar carries the same iCalUId); the URL key becomes its alias.
 */
export async function resolveIntentKeys(input: {
  joinUrl?: string | null
  iCalUId?: string | null
  recurringInstanceStart?: string | number | Date | null
}): Promise<
  | { ok: true; meetingKey: string; aliasKey: string | null; provider: Exclude<MeetingKeyProvider, 'ical'> | null }
  | { ok: false; reason: MeetingKeyRefusal | 'no_identity' }
> {
  const url = input.joinUrl ? await meetingKeyFromJoinUrl(input.joinUrl) : null
  const ical = input.iCalUId ? await meetingKeyFromICalUId(input.iCalUId, input.recurringInstanceStart) : null
  if (url && !url.ok) return { ok: false, reason: url.reason }
  if (ical && !ical.ok) return { ok: false, reason: ical.reason }
  const urlOk = url && url.ok ? url : null
  const icalOk = ical && ical.ok ? ical : null
  const provider = urlOk && urlOk.provider !== 'ical' ? urlOk.provider : null
  if (icalOk) return { ok: true, meetingKey: icalOk.meetingKey, aliasKey: urlOk ? urlOk.meetingKey : null, provider }
  if (urlOk) return { ok: true, meetingKey: urlOk.meetingKey, aliasKey: null, provider }
  return { ok: false, reason: 'no_identity' }
}
