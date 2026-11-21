/**
 * One profile read on the existing User.Read token.
 * Host and path are fixed. Failures leave the title empty and do not fail sign-in.
 * The token and the response body are never logged.
 */
export const GRAPH_PROFILE_URL = 'https://graph.microsoft.com/v1.0/me?$select=jobTitle,displayName'
export const PROFILE_TEXT_MAX = 128
export const GRAPH_PROFILE_TIMEOUT_MS = 5_000

export function escapeProfileText(value: string, max = PROFILE_TEXT_MAX): string {
  let out = ''
  for (const ch of value) {
    const escaped = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch
    if (out.length + escaped.length > max) break
    out += escaped
  }
  return out
}

/** Stored text is raw. The cap counts code points and also keeps the escaped form within 128. */
export function plainProfileText(value: unknown, max = PROFILE_TEXT_MAX): string {
  if (typeof value !== 'string') return ''
  let raw = ''
  let escaped = 0
  let points = 0
  for (const ch of value.trim()) {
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

let rememberedAccount = ''

/** A different Microsoft account on this device must not inherit the previous title. */
export function rememberSignedInAccount(email: string | undefined): string {
  const next = (email || '').trim().toLowerCase()
  const previous = rememberedAccount
  if (next) rememberedAccount = next
  return previous
}

export function clearRememberedAccount(): void {
  rememberedAccount = ''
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
  }
): Promise<{ microsoftAuth: 'signedIn'; profile: ProfileFields }> {
  const timeoutMs = deps?.timeoutMs ?? GRAPH_PROFILE_TIMEOUT_MS
  const nextAccount = (deps?.accountEmail || '').trim().toLowerCase()
  const previous = (deps?.previousAccountEmail ?? rememberedAccount).trim().toLowerCase()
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
  if (nextAccount) rememberedAccount = nextAccount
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
