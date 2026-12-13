import { MONID_API_BASE, MONID_API_HOST, MONID_REQUEST_TIMEOUT_MS } from '@shared/monid-prep'

export type MonidFetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface MonidClientDeps {
  apiKey: () => string
  fetchFn?: MonidFetchLike
  egressAllowed?: (host: string) => boolean
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Test-only loopback override (http://127.0.0.1:<port>). Ignored for any non-loopback origin. */
  baseUrl?: string
}

export interface MonidRunInput {
  queryParams?: Record<string, string | number | boolean>
  body?: Record<string, unknown>
  pathParams?: Record<string, string>
}

export interface MonidRunResult<T = unknown> {
  ok: boolean
  status: number
  output: T | null
  costUsd: number
  error?: string
}

export interface MonidWalletInfo {
  ok: boolean
  workspaceName: string | null
  balanceUsd: number | null
  heldUsd: number | null
  error?: string
}

const POLL_INTERVAL_MS = 1_200
const TRANSIENT_RETRY_MS = 700
const MAX_POLLS = 10

function microDollarsToUsd(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0
  const rec = raw as { reportedCost?: { value?: unknown; unit?: unknown } }
  const val = rec.reportedCost?.value
  const unit = rec.reportedCost?.unit
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return 0
  if (unit === 'MICRO_DOLLAR') return val / 1_000_000
  return val
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function errorLabel(status: number, parsed: unknown): string {
  if (status === 401 || status === 403) return 'Monid API key was rejected.'
  if (status === 402) return 'Monid wallet balance is too low for this lookup.'
  if (status === 404) return 'Not found.'
  if (status === 408) return 'Monid lookup timed out.'
  if (status === 429) return 'Monid rate limit reached. Try again shortly.'
  if (parsed && typeof parsed === 'object' && typeof (parsed as { message?: unknown }).message === 'string') {
    const msg = (parsed as { message: string }).message.replace(/\s+/g, ' ').trim()
    return msg.slice(0, 180)
  }
  return `Monid request failed (HTTP ${status}).`
}

/**
 * Thin HTTPS client for https://api.monid.ai/v1/*.
 * Enforces egress allowlist, per-request timeout, and async 202 run polling. Never logs keys.
 */
export function createMonidClient(deps: MonidClientDeps) {
  const fetchFn: MonidFetchLike = deps.fetchFn ?? ((url, init) => fetch(url, init))
  const timeoutMs = deps.timeoutMs ?? MONID_REQUEST_TIMEOUT_MS
  const isLoopbackBase = typeof deps.baseUrl === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(deps.baseUrl)
  const apiBase = isLoopbackBase ? deps.baseUrl! : MONID_API_BASE

  function assertAllowed(): { ok: true; key: string } | { ok: false; error: string } {
    if (!isLoopbackBase && deps.egressAllowed && !deps.egressAllowed(MONID_API_HOST)) {
      return { ok: false, error: 'Network egress policy blocks api.monid.ai.' }
    }
    const key = deps.apiKey().trim()
    if (!key) return { ok: false, error: 'Monid API key is not configured.' }
    return { ok: true, key }
  }

  async function requestJson(
    method: 'GET' | 'POST',
    path: string,
    key: string,
    payload?: unknown,
    parentSignal?: AbortSignal
  ): Promise<{ ok: boolean; status: number; data: unknown; error?: string }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onParentAbort = (): void => controller.abort()
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer)
        return { ok: false, status: 0, data: null, error: 'Lookup cancelled.' }
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    try {
      const res = await fetchFn(`${apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: controller.signal
      })
      const text = await res.text()
      const parsed = safeJson(text)
      if (!res.ok && res.status !== 202) {
        return { ok: false, status: res.status, data: parsed, error: errorLabel(res.status, parsed) }
      }
      return { ok: true, status: res.status, data: parsed }
    } catch (err) {
      const aborted = controller.signal.aborted
      return {
        ok: false,
        status: 0,
        data: null,
        error: aborted ? 'Monid lookup timed out.' : err instanceof Error ? err.message.slice(0, 140) : 'Network error.'
      }
    } finally {
      clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort)
    }
  }

  async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (deps.sleep) {
      await deps.sleep(ms)
      return
    }
    if (signal?.aborted) return
    await new Promise<void>((resolve) => {
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  async function checkWallet(signal?: AbortSignal, apiKeyOverride?: string): Promise<MonidWalletInfo> {
    const gate =
      apiKeyOverride !== undefined
        ? (() => {
            const key = apiKeyOverride.trim()
            if (!key) return { ok: false as const, error: 'Monid API key is not configured.' }
            if (!isLoopbackBase && deps.egressAllowed && !deps.egressAllowed(MONID_API_HOST)) {
              return { ok: false as const, error: 'Monid access is blocked by your organization egress policy.' }
            }
            return { ok: true as const, key }
          })()
        : assertAllowed()
    if (!gate.ok) {
      return { ok: false, workspaceName: null, balanceUsd: null, heldUsd: null, error: gate.error }
    }
    const [whoami, balance] = await Promise.all([
      requestJson('GET', '/v1/auth/whoami', gate.key, undefined, signal),
      requestJson('GET', '/v1/wallet/balance', gate.key, undefined, signal)
    ])
    if (whoami.status === 401 || whoami.status === 403 || balance.status === 401 || balance.status === 403) {
      return {
        ok: false,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: 'Monid API key was rejected.'
      }
    }
    if (!whoami.ok && !balance.ok) {
      return {
        ok: false,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: whoami.error ?? balance.error ?? 'Could not reach Monid.'
      }
    }
    const wData = whoami.data as { workspace?: { name?: unknown } } | null
    const bData = balance.data as { balance?: { value?: unknown }; held?: { value?: unknown } } | null
    const rawBal = bData?.balance?.value
    const rawHeld = bData?.held?.value
    return {
      ok: true,
      workspaceName: typeof wData?.workspace?.name === 'string' ? wData.workspace.name.slice(0, 120) : null,
      balanceUsd: typeof rawBal === 'number' && Number.isFinite(rawBal) && rawBal >= 0 ? rawBal : null,
      heldUsd: typeof rawHeld === 'number' && Number.isFinite(rawHeld) && rawHeld >= 0 ? rawHeld : null
    }
  }

  async function run<T = unknown>(
    provider: string,
    endpoint: string,
    input: MonidRunInput,
    signal?: AbortSignal
  ): Promise<MonidRunResult<T>> {
    const gate = assertAllowed()
    if (!gate.ok) return { ok: false, status: 0, output: null, costUsd: 0, error: gate.error }
    let initial = await requestJson('POST', '/v1/run', gate.key, { provider, endpoint, input }, signal)
    if (
      !initial.ok &&
      (initial.status === 502 || initial.status === 503 || initial.status === 504) &&
      microDollarsToUsd((initial.data as { billing?: unknown } | null)?.billing) === 0 &&
      !signal?.aborted
    ) {
      await sleepAbortable(TRANSIENT_RETRY_MS, signal)
      if (!signal?.aborted) {
        initial = await requestJson('POST', '/v1/run', gate.key, { provider, endpoint, input }, signal)
      }
    }
    if (!initial.ok) {
      return {
        ok: false,
        status: initial.status,
        output: null,
        costUsd: microDollarsToUsd((initial.data as { billing?: unknown } | null)?.billing),
        error: initial.error
      }
    }
    type MonidRunBody = {
      runId?: string
      status?: string
      output?: T
      billing?: unknown
      message?: string
    } | null
    let body: MonidRunBody = initial.data as MonidRunBody

    if (initial.status === 202) {
      if (typeof body?.runId !== 'string' || !body.runId.trim()) {
        return {
          ok: false,
          status: initial.status,
          output: null,
          costUsd: microDollarsToUsd(body?.billing),
          error: 'Monid accepted async lookup without a runId.'
        }
      }
      const runId = body.runId
      for (let i = 0; i < MAX_POLLS; i++) {
        if (signal?.aborted) {
          return { ok: false, status: 0, output: null, costUsd: 0, error: 'Lookup cancelled.' }
        }
        await sleepAbortable(POLL_INTERVAL_MS, signal)
        const polled = await requestJson('GET', `/v1/runs/${encodeURIComponent(runId)}`, gate.key, undefined, signal)
        if (!polled.ok) {
          return { ok: false, status: polled.status, output: null, costUsd: 0, error: polled.error }
        }
        const next: MonidRunBody = polled.data as MonidRunBody
        body = next
        const st = next?.status?.toUpperCase()
        if (st && st !== 'QUEUED' && st !== 'RUNNING' && st !== 'PENDING') break
      }
    }

    const finalStatus = body?.status?.toUpperCase()
    const costUsd = microDollarsToUsd(body?.billing)
    if (finalStatus && finalStatus !== 'COMPLETED' && finalStatus !== 'SUCCEEDED') {
      return {
        ok: false,
        status: initial.status,
        output: null,
        costUsd,
        error: typeof body?.message === 'string' ? body.message.slice(0, 180) : `Run finished with ${finalStatus}.`
      }
    }
    return {
      ok: true,
      status: initial.status,
      output: (body?.output ?? null) as T | null,
      costUsd
    }
  }

  return { checkWallet, run }
}

export type MonidClient = ReturnType<typeof createMonidClient>
