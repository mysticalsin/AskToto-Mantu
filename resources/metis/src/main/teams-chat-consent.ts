/**
 * Watches the Teams meeting chat after Métis asked for consent (teams-meeting-notice.ts). A refusal typed by
 * another participant stops the recording, tells the person, and says so in the chat. Reads only message text
 * and sender id, keeps nothing, and never logs message content.
 */
import { getGraphToken } from './auth'
import { mainLog } from './logger'

const GRAPH = 'https://graph.microsoft.com/v1.0'
// Listing a chat's messages needs Chat.Read; ChatMessage.Read is tried when Chat.Read is not granted.
const READ_SCOPE_SETS = [['Chat.Read'], ['ChatMessage.Read']]
const POST_SCOPES = ['ChatMessage.Send']
const ME_SCOPES = ['User.Read']
const POLL_MS = 10_000
const MAX_WATCH_MS = 6 * 60 * 60_000
const REQUEST_TIMEOUT_MS = 15_000
// A reply sent just before our own post (clock skew between this Mac and Teams) still counts.
const SKEW_MS = 30_000

export const CONSENT_STOPPED_CHAT_TEXT =
  'Métis stopped recording because a participant objected. / Métis a arrêté l\'enregistrement suite à une opposition.'
export const CONSENT_STOPPED_LINE = 'A participant objected in the Teams chat: recording stopped.'
export const CONSENT_UNREADABLE_LINE =
  'Could not read the Teams meeting chat for objections: Métis needs the Chat.Read permission. Ask your IT admin.'

export interface ConsentWatchDeps {
  now: () => number
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  log: (message: string) => void
  /** Stops the current Listen. Called once, only while still listening. */
  stopRecording: () => void
  isRecording: () => boolean
  notify: (line: string) => void
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
}

const NEGATIVE_WHOLE = new Set([
  'non',
  'no',
  'nope',
  'nein',
  'nao',
  'non merci',
  'no thanks',
  'no thank you',
  'refuse',
  'je refuse',
  'i refuse',
  'pas d accord',
  'not ok',
  'stop'
])

const NEGATIVE_PHRASES = [
  'je refuse',
  'je ne consens pas',
  'je n y consens pas',
  'je m oppose',
  'je ne suis pas d accord',
  'pas d accord pour',
  'pas d enregistrement',
  'n enregistre pas',
  'n enregistrez pas',
  'ne pas enregistrer',
  'ne m enregistre',
  'arrete l enregistrement',
  'arretez l enregistrement',
  'arrete d enregistrer',
  'arretez d enregistrer',
  'stop recording',
  'stop the recording',
  'do not record',
  'dont record',
  'don t record',
  'i do not consent',
  'i don t consent',
  'i dont consent',
  'i object',
  'no recording',
  'not consent'
]

// "Non, merci" and "No, please don't" refuse; "no problem" / "pas de souci" agree.
const LEADING_NO = /^(non|no|nope|nein|nao)\b(?!\s+(problem|problemo|probleme|worries|worry|souci|soucis|issue))/

/** Lowercase, accents and punctuation removed, HTML tags and entities dropped, spaces collapsed. */
export function normalizeReply(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;|&apos;|&rsquo;/gi, "'")
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** True when a chat reply objects to the recording. */
export function isRefusal(raw: string): boolean {
  const text = normalizeReply(raw)
  if (!text) return false
  if (NEGATIVE_WHOLE.has(text)) return true
  if (LEADING_NO.test(text)) return true
  return NEGATIVE_PHRASES.some((phrase) => ` ${text} `.includes(` ${phrase} `))
}

interface ChatMessageLite {
  messageType?: string
  createdDateTime?: string
  deletedDateTime?: string | null
  from?: { user?: { id?: string } | null } | null
  body?: { content?: string }
}

/** The first refusal from someone other than `meId`, sent at or after `since`. */
export function findRefusal(messages: readonly ChatMessageLite[], meId: string, since: number): boolean {
  for (const m of messages) {
    if (m?.messageType !== 'message' || m.deletedDateTime) continue
    const senderId = m.from?.user?.id
    if (!senderId || senderId === meId) continue
    const at = Date.parse(m.createdDateTime ?? '')
    if (!Number.isFinite(at) || at < since - SKEW_MS) continue
    if (isRefusal(m.body?.content ?? '')) return true
  }
  return false
}

interface Watch {
  threadId: string
  since: number
  startedAt: number
  timer: unknown
  meId: string | null
  stopped: boolean
  warned: boolean
}

let current: Watch | null = null

const defaultDeps = (): ConsentWatchDeps => ({
  now: () => Date.now(),
  getToken: async (scopes) => {
    try {
      return await getGraphToken(scopes)
    } catch {
      return null
    }
  },
  fetch: (input, init) => fetch(input, init),
  log: (message) => mainLog.info(message),
  stopRecording: () => undefined,
  isRecording: () => false,
  notify: () => undefined,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
})

let wired: ConsentWatchDeps = defaultDeps()

/** Main wiring: how to stop Listen, read its state and show a line. */
export function configureConsentWatch(overrides: Partial<ConsentWatchDeps>): void {
  wired = { ...defaultDeps(), ...overrides }
}

/** Ends the watch (Listen stopped, or a new meeting). */
export function stopConsentWatch(): void {
  if (!current) return
  current.stopped = true
  wired.clearTimer(current.timer)
  current = null
}

/** Starts watching the chat for refusals sent since `since`. Replaces any earlier watch. */
export function startConsentWatch(threadId: string, since: number, deps: ConsentWatchDeps = wired): void {
  stopConsentWatch()
  wired = deps
  const watch: Watch = { threadId, since, startedAt: deps.now(), timer: null, meId: null, stopped: false, warned: false }
  current = watch
  deps.log('[teams-consent] watching')
  watch.timer = deps.setTimer(() => void poll(watch, deps), 0)
}

function schedule(watch: Watch, deps: ConsentWatchDeps): void {
  if (watch.stopped || current !== watch) return
  if (deps.now() - watch.startedAt > MAX_WATCH_MS || !deps.isRecording()) {
    deps.log('[teams-consent] ended')
    stopConsentWatch()
    return
  }
  watch.timer = deps.setTimer(() => void poll(watch, deps), POLL_MS)
}

async function readToken(deps: ConsentWatchDeps): Promise<string | null> {
  for (const scopes of READ_SCOPE_SETS) {
    const token = await deps.getToken(scopes)
    if (token) return token
  }
  return null
}

/** Graph's error code (e.g. " Forbidden"), never its message text. */
async function graphErrorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } }
    const code = body?.error?.code
    return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? ` ${code}` : ''
  } catch {
    return ''
  }
}

async function readMeId(deps: ConsentWatchDeps): Promise<string | null> {
  const token = await deps.getToken(ME_SCOPES)
  if (!token) return null
  const res = await deps.fetch(`${GRAPH}/me?$select=id`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!res.ok) return null
  const me = (await res.json()) as { id?: unknown }
  return typeof me.id === 'string' && me.id ? me.id : null
}

/** One look at the chat. */
async function poll(watch: Watch, deps: ConsentWatchDeps): Promise<void> {
  if (watch.stopped || current !== watch) return
  try {
    if (!watch.meId) watch.meId = await readMeId(deps)
    const token = await readToken(deps)
    if (!watch.meId || !token) {
      if (!watch.warned) {
        watch.warned = true
        deps.log(`[teams-consent] ${watch.meId ? 'no-read-token' : 'no-me'}`)
        deps.notify(CONSENT_UNREADABLE_LINE)
      }
      return schedule(watch, deps)
    }
    const res = await deps.fetch(
      `${GRAPH}/chats/${encodeURIComponent(watch.threadId)}/messages?$top=50&$orderby=createdDateTime desc`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    )
    if (!res.ok) {
      deps.log(`[teams-consent] read:http_${res.status}${await graphErrorCode(res)}`)
      if ((res.status === 401 || res.status === 403) && !watch.warned) {
        watch.warned = true
        deps.notify(CONSENT_UNREADABLE_LINE)
      }
      return schedule(watch, deps)
    }
    const data = (await res.json()) as { value?: ChatMessageLite[] }
    if (watch.stopped || current !== watch) return
    if (!findRefusal(data.value ?? [], watch.meId, watch.since)) return schedule(watch, deps)
    deps.log('[teams-consent] refused')
    stopConsentWatch()
    if (deps.isRecording()) deps.stopRecording()
    deps.notify(CONSENT_STOPPED_LINE)
    await postStopped(watch.threadId, deps)
  } catch (error) {
    deps.log(`[teams-consent] error ${error instanceof Error ? error.name : 'unknown'}`)
    schedule(watch, deps)
  }
}

async function postStopped(threadId: string, deps: ConsentWatchDeps): Promise<void> {
  try {
    const token = await deps.getToken(POST_SCOPES)
    if (!token) return
    const res = await deps.fetch(`${GRAPH}/chats/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: { contentType: 'text', content: CONSENT_STOPPED_CHAT_TEXT } }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    deps.log(`[teams-consent] stopped-notice ${res.ok ? 'posted' : `http_${res.status}`}`)
  } catch {
    deps.log('[teams-consent] stopped-notice failed')
  }
}

/** Test seam. */
export function currentConsentWatch(): { threadId: string; since: number } | null {
  return current ? { threadId: current.threadId, since: current.since } : null
}
