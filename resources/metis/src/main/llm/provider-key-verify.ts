import {
  ORG_KEY_MESSAGE,
  REJECTED_KEY_MESSAGE,
  VERIFY_FAILED_MESSAGE,
  VERIFY_TIMEOUT_MESSAGE,
  classifyApiKey,
  connectedMessage,
  defaultModelFor,
  scrubKey,
  verifyRequest,
  type VerifyKeyResult
} from '@shared/provider-key-detect'

export interface VerifyProviderKeyDeps {
  fetchImpl: typeof fetch
  timeoutMs?: number
  allowed?: readonly string[] | null
}

/** One list-models call to the detected provider. The key is never written into the result text. */
export async function verifyProviderKey(key: string, deps: VerifyProviderKeyDeps): Promise<VerifyKeyResult> {
  const classified = classifyApiKey(key)
  if (classified.kind !== 'match') return { ok: false, message: classified.message }
  if (deps.allowed && !deps.allowed.includes(classified.providerId)) {
    return { ok: false, message: ORG_KEY_MESSAGE }
  }
  const request = verifyRequest(classified.providerId, key.trim())
  const timeoutMs = deps.timeoutMs ?? 8_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await deps.fetchImpl(request.url, {
      method: 'GET',
      headers: request.headers,
      redirect: request.redirect,
      signal: controller.signal
    })
    if (response.status === 401 || response.status === 403) return { ok: false, message: REJECTED_KEY_MESSAGE }
    if (!response.ok || !(await hasModelList(response))) return { ok: false, message: VERIFY_FAILED_MESSAGE }
    return {
      ok: true,
      providerId: classified.providerId,
      model: defaultModelFor(classified.providerId),
      message: connectedMessage(classified.providerId)
    }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    const message = aborted ? VERIFY_TIMEOUT_MESSAGE : VERIFY_FAILED_MESSAGE
    return { ok: false, message: scrubKey(message, key) || VERIFY_FAILED_MESSAGE }
  } finally {
    clearTimeout(timer)
  }
}

async function hasModelList(response: Response): Promise<boolean> {
  try {
    const body = (await response.json()) as { data?: unknown; models?: unknown }
    return Array.isArray(body?.data) || Array.isArray(body?.models)
  } catch {
    return false
  }
}
