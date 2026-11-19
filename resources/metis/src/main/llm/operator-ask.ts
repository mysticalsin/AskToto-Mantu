import {
  BUNDLE_GOT_LOGIN_HTML,
  inspectBundleResponse,
  isHtmlContentType,
  looksLikeAccessRedirect
} from '@shared/bundle-response'
import { getDurableMachineId } from '../license'
import { hashOperatorId, operatorHmacHeaders } from '../operator-hmac-sign'
import { mainLog } from '../logger'
import { COMPANY_AI_OFFLINE, operatorAskFailureCopy } from '@shared/company-ai-copy'
import { operatorVisionModel, parseOperatorImage, type OperatorImage } from '@shared/operator-vision'
import { imageMime, userText, type StreamHandle, type StreamOptions } from './shared'

const OPERATOR_NATURAL_STOP_REASONS = new Set(['stop', 'end_turn', 'stop_sequence'])

/**
 * Seat-side Ask through Operator-hosted keys.
 * The Worker holds the raw LLM key. This process never persists it, never vaults it, never logs it.
 */
export function streamOperatorAsk(opts: StreamOptions): StreamHandle {
  const transport = opts.operatorTransport
  let aborted = false
  let settled = false
  const ac = new AbortController()

  const fail = (message: string): void => {
    if (settled || aborted) return
    settled = true
    opts.handlers.onError(message)
  }

  if (!transport?.url || !transport.secret) {
    queueMicrotask(() => fail('Operator is not reachable. Check Operator URL in Settings.'))
    return { abort: () => ac.abort() }
  }

  let image: OperatorImage | undefined
  let model = opts.model
  if (opts.req.image || opts.req.mode === 'vision') {
    if (opts.req.mode !== 'vision') {
      queueMicrotask(() => fail('A screenshot can only be sent from an explicit screen Ask.'))
      return { abort: () => ac.abort() }
    }
    const parsed = parseOperatorImage({ mimeType: imageMime(opts.req.image || ''), data: opts.req.image })
    if (!parsed.ok) {
      queueMicrotask(() => fail(parsed.error))
      return { abort: () => ac.abort() }
    }
    const visionModel = operatorVisionModel(opts.providerId, model)
    if (!visionModel) {
      queueMicrotask(() =>
        fail('This managed model cannot read screenshots. Choose a supported vision model in Settings.')
      )
      return { abort: () => ac.abort() }
    }
    image = parsed.image
    model = visionModel
  }

  // The Worker binds the licence to this ID. Never transmit conversation text or a screenshot
  // under an in-memory identity that will change on the next launch.
  const machineId = getDurableMachineId()
  if (!machineId) {
    queueMicrotask(() => fail('Métis could not save its device identity. Check the app data folder and retry.'))
    return { abort: () => ac.abort() }
  }

  const messages = [
    ...opts.req.history.map((t) => ({ role: t.role, content: t.content })),
    { role: 'user' as const, content: userText(opts.req) }
  ]
  // Enterprise-live F01: pass Portal tier so Worker does not hard-remap Pro→Flash.
  // The routed tier wins; the model heuristic only covers callers that pass none. The Worker accepts only
  // base or deep (think is served as base Flash), so think goes out as base. A screenshot is always base, and a
  // fleet policy that pins Pro keeps deep so the Worker does not remap the pinned model back to Flash.
  const wantsDeep =
    model.includes('deepseek-v4-pro') ||
    opts.tier === 'deep' ||
    (!opts.tier && (opts as { deep?: boolean }).deep === true)
  const askTier = !image && wantsDeep ? 'deep' : 'base'
  const body = JSON.stringify({
    provider: opts.providerId,
    model,
    system: opts.system,
    messages,
    mode: opts.req.mode,
    ...(image ? { image } : {}),
    tier: askTier,
    // Stable id for Operator metering — matches seat AskStart.id so D1 does not double-count.
    ...(typeof opts.req.id === 'string' && opts.req.id.trim() ? { clientAskId: opts.req.id.trim() } : {}),
    temperature: opts.temperature,
    maxTokens: opts.req.mode === 'recap' ? 8192 : 4096
  })

  const url = `${transport.url.replace(/\/$/, '')}/v1/ask`
  const headers = {
    'content-type': 'application/json',
    ...operatorHmacHeaders(transport.secret, hashOperatorId(machineId), body)
  }

  void (async () => {
    try {
      const res = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: ac.signal })
      if (aborted) return
      const ctype = res.headers.get('content-type') || ''
      const location = res.headers.get('location')
      if (isHtmlContentType(ctype) || looksLikeAccessRedirect(location)) {
        // An edge outage page (a 5xx that is not the Access login redirect) is the route being down, not a login.
        const edgeDown = res.status >= 500 && !looksLikeAccessRedirect(location)
        fail(edgeDown ? COMPANY_AI_OFFLINE : BUNDLE_GOT_LOGIN_HTML)
        return
      }
      if (res.ok) {
        const inspected = inspectBundleResponse({
          status: res.status,
          contentType: ctype,
          location,
          expected: 'binary'
        })
        if (!inspected.ok) {
          fail(inspected.message)
          return
        }
      }
      if (!res.ok || !ctype.includes('text/event-stream')) {
        let message = `Operator ask failed (${res.status})`
        let parsed: unknown
        try {
          parsed = await res.json()
          const error = (parsed as { error?: string } | null)?.error
          if (error) message = error
        } catch {
          /* keep status message */
        }
        fail(operatorAskFailureCopy({ status: res.status, body: parsed }) ?? message)
        return
      }
      if (!res.body) {
        fail('Operator ask returned an empty stream.')
        return
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (aborted) return
        buf += decoder.decode(value, { stream: true })
        const parts = buf.split('\n')
        buf = parts.pop() ?? ''
        for (const line of parts) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const payload = trimmed.slice(5).trim()
          if (!payload) continue
          let parsed: {
            t?: string
            text?: string
            message?: string
            finishReason?: string
            status?: string
            inputTokens?: number
            outputTokens?: number
          }
          try {
            parsed = JSON.parse(payload) as {
              t?: string
              text?: string
              message?: string
              finishReason?: string
              status?: string
              inputTokens?: number
              outputTokens?: number
            }
          } catch {
            continue
          }
          if (parsed.t === 'delta' && parsed.text) opts.handlers.onDelta(parsed.text)
          if (parsed.t === 'error') {
            fail(parsed.message || 'Operator ask failed.')
            return
          }
          if (parsed.t === 'done') {
            if (settled || aborted) return
            settled = true
            const suppliedReason = parsed.finishReason?.trim().toLowerCase()
            const suppliedStatus = parsed.status?.trim().toLowerCase()
            // The deployed legacy gateway sends a bare explicit `done`; keep that one shape working.
            // Once a gateway supplies metadata, fail closed: only a known natural text stop is complete.
            const legacyDone = !suppliedReason && !suppliedStatus
            const naturalStop = !!suppliedReason && OPERATOR_NATURAL_STOP_REASONS.has(suppliedReason)
            const completeStatus = !suppliedStatus || suppliedStatus === 'complete'
            const complete = completeStatus && (legacyDone || naturalStop)
            // Enterprise-live F10: carry SSE usage into onDone. Missing stays absent (never invent 0).
            const usage: { inputTokens?: number; outputTokens?: number; cacheStatus: 'not-reported' } = {
              cacheStatus: 'not-reported'
            }
            if (
              typeof parsed.inputTokens === 'number' &&
              Number.isFinite(parsed.inputTokens) &&
              parsed.inputTokens >= 0
            ) {
              usage.inputTokens = parsed.inputTokens
            }
            if (
              typeof parsed.outputTokens === 'number' &&
              Number.isFinite(parsed.outputTokens) &&
              parsed.outputTokens >= 0
            ) {
              usage.outputTokens = parsed.outputTokens
            }
            opts.handlers.onDone(usage, {
              status: complete ? 'complete' : 'incomplete',
              reason: suppliedReason || 'done'
            })
            return
          }
        }
      }
      if (!settled && !aborted) {
        fail('Operator ask stream ended before a done event.')
      }
    } catch (e) {
      if (aborted) return
      const message = e instanceof Error ? e.message : String(e)
      mainLog.warn('[operator-ask] failed:', message)
      fail(COMPANY_AI_OFFLINE)
    }
  })()

  return {
    abort: () => {
      aborted = true
      ac.abort()
    }
  }
}
