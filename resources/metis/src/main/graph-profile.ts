import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * One profile read on the existing User.Read token.
 * Host and path are fixed. Failures leave the title empty and do not fail sign-in.
 * The token and the response body are never logged.
 */
export const GRAPH_PROFILE_URL = 'https://graph.microsoft.com/v1.0/me?$select=jobTitle,displayName'
export const PROFILE_TEXT_MAX = 128
export const GRAPH_PROFILE_TIMEOUT_MS = 5_000

const ROLE_MARKER = /\b(?:system|assistant)\s*:/gi

/** One escape for profile text. Strips line breaks and role markers, then escapes < > & ". */
export function escapeProfileText(value: string, max = PROFILE_TEXT_MAX): string {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(ROLE_MARKER, ' ')
    .replace(/\n/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  let out = ''
  for (const ch of cleaned) {
    const escaped = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch
    if (out.length + escaped.length > max) break
    out += escaped
  }
  return out
}

/** Stored text is raw. The cap counts code points and also keeps the escaped form within 128. */
function decodeProfileEntities(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#39|apos);/g, (entity) => {
    if (entity === '&amp;') return '&'
    if (entity === '&lt;') return '<'
    if (entity === '&gt;') return '>'
    if (entity === '&quot;') return '"'
    return "'"
  })
}

export function plainProfileText(value: unknown, max = PROFILE_TEXT_MAX): string {
  if (typeof value !== 'string') return ''
  const decoded = decodeProfileEntities(value)
  let raw = ''
  let escaped = 0
  let points = 0
  for (const ch of decoded.trim()) {
    const next = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch
    if (points + 1 > max || escaped + next.length > max) break
    raw += ch
    escaped += next.length
    points += 1
  }
  return raw
}

export async function readGraphJobTitle(input: {
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ displayName: string; jobTitle: string }> {
  const empty = { displayName: '', jobTitle: '' }
  const fetchImpl = input.fetchImpl ?? fetch
  const timeoutMs = input.timeoutMs ?? GRAPH_PROFILE_TIMEOUT_MS
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetchImpl(GRAPH_PROFILE_URL, {
      method: 'GET',
      redirect: 'error',
      signal: ac.signal,
      headers: { authorization: `Bearer ${input.token}`, accept: 'application/json' }
    })
    if (!res.ok || res.redirected) return empty
    const body = await res.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return empty
    }
    const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    return {
      displayName: plainProfileText(record.displayName),
      jobTitle: plainProfileText(record.jobTitle)
    }
  } catch {
    return empty
  } finally {
    clearTimeout(timer)
  }
}

type ProfileFields = {
  name: string
  role: string
  company: string
  resume: string
  jobDescription: string
  notes: string
}

const ACCOUNT_FILE = 'signed-in-account.txt'
let rememberedAccount = ''

export function signedInAccountPath(dir: string): string {
  return join(dir, ACCOUNT_FILE)
}

export async function readSignedInAccount(dir: string): Promise<string> {
  try {
    return (await readFile(signedInAccountPath(dir), 'utf8')).trim().toLowerCase()
  } catch {
    return ''
  }
}

export async function writeSignedInAccount(dir: string, email: string): Promise<void> {
  const next = email.trim().toLowerCase()
  if (!next) return
  await mkdir(dir, { recursive: true })
  await writeFile(signedInAccountPath(dir), next, { encoding: 'utf8', mode: 0o600 })
  rememberedAccount = next
}

export async function clearRememberedAccount(dir?: string): Promise<void> {
  rememberedAccount = ''
  if (!dir) return
  await rm(signedInAccountPath(dir), { force: true })
}

/** Sign-in still completes when the Graph read fails. The same account keeps a typed title. */
export async function applySignedInProfile<T extends { profile: ProfileFields }>(
  current: T,
  sessionName: string | undefined,
  deps?: {
    getToken?: () => Promise<string | null>
    fetchImpl?: typeof fetch
    timeoutMs?: number
    accountEmail?: string
    previousAccountEmail?: string
    accountDir?: string
  }
): Promise<{ microsoftAuth: 'signedIn'; profile: ProfileFields }> {
  const timeoutMs = deps?.timeoutMs ?? GRAPH_PROFILE_TIMEOUT_MS
  const nextAccount = (deps?.accountEmail || '').trim().toLowerCase()
  const stored = deps?.accountDir ? await readSignedInAccount(deps.accountDir) : ''
  const previous = (deps?.previousAccountEmail ?? (stored || rememberedAccount)).trim().toLowerCase()
  const switched = Boolean(previous && nextAccount && previous !== nextAccount)
  let role = switched ? '' : current.profile.role
  if (!role.trim()) {
    try {
      const readTitle = deps?.getToken ?? (() => defaultToken(timeoutMs))
      const token = await withTimeout(readTitle(), timeoutMs, null)
      if (token) {
        const read = await readGraphJobTitle({ token, fetchImpl: deps?.fetchImpl, timeoutMs })
        if (read.jobTitle) role = read.jobTitle
      }
    } catch {
      role = switched ? '' : current.profile.role
    }
  }
  if (nextAccount && deps?.accountDir) await writeSignedInAccount(deps.accountDir, nextAccount)
  else if (nextAccount) rememberedAccount = nextAccount
  return {
    microsoftAuth: 'signedIn',
    profile: {
      ...current.profile,
      name: plainProfileText(sessionName || current.profile.name),
      role
    }
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work.finally(() => {
      if (timer) clearTimeout(timer)
    }),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms)
    })
  ])
}

async function defaultToken(timeoutMs: number): Promise<string | null> {
  try {
    const { getGraphToken } = await import('./auth')
    return await withTimeout(getGraphToken(['User.Read']), timeoutMs, null)
  } catch {
    return null
  }
}
