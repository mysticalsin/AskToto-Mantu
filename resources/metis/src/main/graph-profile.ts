/**
 * One profile read on the existing User.Read token.
 * Host and path are fixed. Failures leave the title empty and do not fail sign-in.
 * The token and the response body are never logged.
 */
export const GRAPH_PROFILE_URL = 'https://graph.microsoft.com/v1.0/me?$select=jobTitle,displayName'
export const PROFILE_TEXT_MAX = 128
export const GRAPH_PROFILE_TIMEOUT_MS = 5_000

export function plainProfileText(value: unknown, max = PROFILE_TEXT_MAX): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().slice(0, max)
  return trimmed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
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

/** Sign-in still completes when the Graph read fails. The title is empty in that case. */
export async function applySignedInProfile<T extends { profile: ProfileFields }>(
  current: T,
  sessionName: string | undefined,
  deps?: {
    getToken?: () => Promise<string | null>
    fetchImpl?: typeof fetch
    timeoutMs?: number
  }
): Promise<{ microsoftAuth: 'signedIn'; profile: ProfileFields }> {
  let jobTitle = ''
  try {
    const token = await (deps?.getToken ?? defaultToken)()
    if (token) {
      const read = await readGraphJobTitle({ token, fetchImpl: deps?.fetchImpl, timeoutMs: deps?.timeoutMs })
      jobTitle = read.jobTitle
    }
  } catch {
    jobTitle = ''
  }
  return {
    microsoftAuth: 'signedIn',
    profile: {
      ...current.profile,
      name: plainProfileText(sessionName || current.profile.name),
      role: jobTitle
    }
  }
}

async function defaultToken(): Promise<string | null> {
  try {
    const { getGraphToken } = await import('./auth')
    return await getGraphToken(['User.Read'])
  } catch {
    return null
  }
}
