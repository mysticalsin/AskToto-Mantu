import { renderToolOutput, sanitizeToolOutput } from '../custom-mcp'

/**
 * Built-in Microsoft 365 read tools (CAP-30). Three fixed read tools on Graph v1.0 with narrow per-user scopes. The
 * model never picks the URL: main builds every request from a validated query. Everything Graph returns is UNTRUSTED
 * data (sanitised, quoted). Errors are a closed code set; no server text or token ever appears in a result.
 */
export const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0'
export const GRAPH_MAX_BYTES = 512 * 1024
export const GRAPH_TIMEOUT_MS = 8000
export const GRAPH_RETRY_AFTER_MAX_MS = 5000
export const GRAPH_TOP_MAX = 10
const QUERY_MAX = 500
const CALENDAR_DAYS_DEFAULT = 7
const CALENDAR_DAYS_MAX = 14

export type GraphToolName = 'm365.mail.search' | 'm365.calendar.upcoming' | 'm365.files.search'

export const GRAPH_TOOLS: ReadonlyArray<{ name: GraphToolName; effect: 'read'; scope: string }> = [
  { name: 'm365.mail.search', effect: 'read', scope: 'Mail.Read' },
  { name: 'm365.calendar.upcoming', effect: 'read', scope: 'Calendars.Read' },
  { name: 'm365.files.search', effect: 'read', scope: 'Files.Read' }
]

export type GraphReadError =
  | 'invalid_input'
  | 'unknown_tool'
  | 'expired'
  | 'needs_admin_consent'
  | 'forbidden'
  | 'throttled'
  | 'transient'
  | 'timeout'
  | 'aborted'
  | 'too_large'
  | 'no_output'

export interface GraphProvenance {
  source: 'm365'
  tool: GraphToolName
  /** Hostnames only; never a path, query or id. */
  webLinkHosts: string[]
  fetchedAt: number
}

export type GraphReadResult =
  | { ok: true; block: string; provenance: GraphProvenance; truncated: boolean }
  | { ok: false; error: GraphReadError }

export type GraphTokenOutcome =
  | { ok: true; token: string }
  | { ok: false; kind: 'expired' | 'transient' | 'needs_admin_consent' }

export interface GraphReadDeps {
  getToken(scope: string): Promise<GraphTokenOutcome>
  fetchImpl?: typeof fetch
  sleep?(ms: number): Promise<void>
  now?(): number
}

export interface GraphRead {
  call(tool: string, input: unknown, opts?: { signal?: AbortSignal }): Promise<GraphReadResult>
}

interface Internal extends GraphReadDeps {
  baseUrl: string
  timeoutMs: number
}

type Built = { path: string; query: Array<[string, string]>; select: string[] }

const q = (v: string): string => encodeURIComponent(v)

function cleanQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.replace(/"/g, '').replace(/\s+/g, ' ').trim()
  return s && s.length <= QUERY_MAX ? s : null
}

function topOf(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : GRAPH_TOP_MAX
  return Math.min(GRAPH_TOP_MAX, Math.max(1, n))
}

function build(tool: GraphToolName, input: Record<string, unknown>, now: number): Built | null {
  if (tool === 'm365.calendar.upcoming') {
    const d =
      typeof input.days === 'number' && Number.isFinite(input.days) ? Math.floor(input.days) : CALENDAR_DAYS_DEFAULT
    const days = Math.min(CALENDAR_DAYS_MAX, Math.max(1, d))
    const select = ['subject', 'start', 'end', 'location', 'webLink']
    return {
      path: '/me/calendarView',
      query: [
        ['startDateTime', new Date(now).toISOString()],
        ['endDateTime', new Date(now + days * 86_400_000).toISOString()],
        ['$top', String(topOf(input.top))],
        ['$orderby', 'start/dateTime'],
        ['$select', select.join(',')]
      ],
      select
    }
  }
  const text = cleanQuery(input.query)
  if (!text) return null
  if (tool === 'm365.mail.search') {
    const select = ['subject', 'from', 'receivedDateTime', 'bodyPreview', 'webLink']
    return {
      path: '/me/messages',
      query: [
        ['$search', `"${text}"`],
        ['$top', String(topOf(input.top))],
        ['$select', select.join(',')]
      ],
      select
    }
  }
  const select = ['name', 'webUrl', 'lastModifiedDateTime', 'size']
  return {
    // Own drive only. A single quote inside an OData string literal is doubled.
    path: `/me/drive/root/search(q='${q(text.replace(/'/g, "''"))}')`,
    query: [
      ['$top', String(topOf(input.top))],
      ['$select', select.join(',')]
    ],
    select
  }
}

class Capped extends Error {}

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > GRAPH_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    throw new Capped()
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > GRAPH_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new Capped()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function retryAfterMs(res: Response): number {
  const s = Number(res.headers.get('retry-after'))
  const ms = Number.isFinite(s) && s >= 0 ? s * 1000 : 1000
  return Math.min(GRAPH_RETRY_AFTER_MAX_MS, ms)
}

function scalar(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    for (const k of ['dateTime', 'displayName', 'name']) if (typeof o[k] === 'string') return o[k] as string
    const ea = o.emailAddress as Record<string, unknown> | undefined
    if (ea && typeof ea.name === 'string') return ea.name
  }
  return null
}

function host(link: unknown): string | null {
  if (typeof link !== 'string') return null
  try {
    const u = new URL(link)
    return u.protocol === 'https:' ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

function run(cfg: Internal): GraphRead {
  const doFetch = cfg.fetchImpl ?? fetch
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = cfg.now ?? Date.now

  async function attempt(
    url: string,
    token: string,
    external?: AbortSignal
  ): Promise<Response | 'timeout' | 'aborted' | 'transient'> {
    const ac = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort()
    }, cfg.timeoutMs)
    const onExternal = (): void => ac.abort()
    external?.addEventListener('abort', onExternal, { once: true })
    try {
      const res = await doFetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: ac.signal,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' }
      })
      // Hand the body to the caller with the timer still armed: it is cleared by the caller via the wrapper below.
      return Object.assign(res, { __done: () => cleanup() }) as Response
    } catch {
      cleanup()
      return external?.aborted ? 'aborted' : timedOut ? 'timeout' : 'transient'
    }
    function cleanup(): void {
      clearTimeout(timer)
      external?.removeEventListener('abort', onExternal)
    }
  }

  async function call(toolName: string, input: unknown, opts?: { signal?: AbortSignal }): Promise<GraphReadResult> {
    const def = GRAPH_TOOLS.find((t) => t.name === toolName)
    if (!def) return { ok: false, error: 'unknown_tool' }
    const built = build(def.name, input && typeof input === 'object' ? (input as Record<string, unknown>) : {}, now())
    if (!built) return { ok: false, error: 'invalid_input' }
    const signal = opts?.signal
    if (signal?.aborted) return { ok: false, error: 'aborted' }

    let tok: GraphTokenOutcome
    try {
      tok = await cfg.getToken(def.scope)
    } catch {
      return { ok: false, error: 'transient' }
    }
    if (!tok.ok) return { ok: false, error: tok.kind }

    const url = `${cfg.baseUrl}${built.path}?${built.query.map(([k, v]) => `${q(k).replace(/%24/g, '$')}=${q(v)}`).join('&')}`
    let retried = false
    for (;;) {
      const res = await attempt(url, tok.token, signal)
      if (typeof res === 'string') return { ok: false, error: res }
      const done = (res as unknown as { __done(): void }).__done
      let body: string
      try {
        body = await readCapped(res)
      } catch (e) {
        done()
        if (e instanceof Capped) return { ok: false, error: 'too_large' }
        return { ok: false, error: signal?.aborted ? 'aborted' : 'timeout' }
      }
      done()
      if (res.status === 429) {
        if (retried) return { ok: false, error: 'throttled' }
        retried = true
        await sleep(retryAfterMs(res))
        if (signal?.aborted) return { ok: false, error: 'aborted' }
        continue
      }
      if (res.status === 401) return { ok: false, error: 'expired' }
      if (res.status === 403) {
        let code = ''
        try {
          const c = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code
          if (typeof c === 'string') code = c
        } catch {
          /* not JSON */
        }
        return { ok: false, error: code === 'Authorization_RequestDenied' ? 'needs_admin_consent' : 'forbidden' }
      }
      if (res.status < 200 || res.status >= 300) return { ok: false, error: 'transient' }
      let items: unknown[]
      try {
        const v = (JSON.parse(body) as { value?: unknown }).value
        items = Array.isArray(v) ? v : []
      } catch {
        return { ok: false, error: 'transient' }
      }
      return render(def.name, built.select, items.slice(0, GRAPH_TOP_MAX), now())
    }
  }

  return { call }
}

function render(tool: GraphToolName, select: string[], items: unknown[], fetchedAt: number): GraphReadResult {
  const hosts: string[] = []
  const parts: string[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const h = host(o.webLink ?? o.webUrl)
    if (h && !hosts.includes(h)) hosts.push(h)
    const lines = select
      .filter((k) => k !== 'webLink' && k !== 'webUrl')
      .map((k) => [k, scalar(o[k])] as const)
      .filter(([, v]) => v !== null && v !== '')
      .map(([k, v]) => `${k}: ${v}`)
    if (lines.length) parts.push(`- ${lines.join('\n  ')}`)
  }
  const clean = sanitizeToolOutput(parts)
  if (!clean.text.trim()) return { ok: false, error: 'no_output' }
  const rendered = renderToolOutput({ serverId: 'm365', label: 'Microsoft 365', tool, text: clean.text, fetchedAt })
  return {
    ok: true,
    block: rendered.block,
    provenance: { source: 'm365', tool, webLinkHosts: hosts, fetchedAt },
    truncated: clean.truncated
  }
}

/** Production: the base URL is pinned; there is no way to override it. */
export function createGraphRead(deps: GraphReadDeps): GraphRead {
  return run({
    getToken: deps.getToken,
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    now: deps.now,
    baseUrl: GRAPH_BASE_URL,
    timeoutMs: GRAPH_TIMEOUT_MS
  })
}

/** Test-only: accepts a loopback http base URL (the fake Graph server) and nothing else. */
export function createGraphReadForTest(deps: GraphReadDeps & { baseUrl: string; timeoutMs?: number }): GraphRead {
  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) throw new Error('test-only factory')
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(deps.baseUrl)) throw new Error('test base URL must be loopback')
  return run({ ...deps, timeoutMs: deps.timeoutMs ?? GRAPH_TIMEOUT_MS })
}
